import { slugifyKey } from "./orgCustomizationService.js";
import { logLeadActivitySafe, resolveLeadStatus } from "./leadConfigResolver.js";
import { resolveTemplateVariables } from "../customFields/templateAndExportService.js";
import { getCustomFieldValuesMap } from "../customFields/customFieldValueService.js";

function isWithinQuietHours(now = new Date(), startStr = "21:00", endStr = "09:00", timezone = "Asia/Kolkata") {
  if (!startStr || !endStr) return false;
  try {
    const timeStr = now.toLocaleTimeString("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const toMins = (hhmm) => {
      const [h, m] = String(hhmm).split(":").map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    const curr = toMins(timeStr);
    const start = toMins(startStr);
    const end = toMins(endStr);
    if (start === end) return false;
    // Overnight window (e.g., 21:00 -> 09:00)
    if (start > end) return curr >= start || curr < end;
    return curr >= start && curr < end;
  } catch {
    return false;
  }
}

function ruleMatchesContext(rule, lead = {}, eventType = "") {
  if (!rule || rule.isActive === false) return false;
  if (rule.trigger !== eventType) return false;

  if (Array.isArray(rule.serviceKeys) && rule.serviceKeys.length > 0) {
    const leadSvcKey = slugifyKey(lead.service || "");
    if (!leadSvcKey || !rule.serviceKeys.map(slugifyKey).includes(leadSvcKey)) {
      return false;
    }
  }

  if (rule.pipelineId && lead.pipelineId) {
    if (String(rule.pipelineId) !== String(lead.pipelineId)) return false;
  }

  if (Array.isArray(rule.stageKeys) && rule.stageKeys.length > 0) {
    const leadStageKey = slugifyKey(lead.stageKey || "");
    if (!leadStageKey || !rule.stageKeys.map(slugifyKey).includes(leadStageKey)) {
      return false;
    }
  }

  return true;
}

/**
 * Evaluates and executes matching CrmAutomationRule actions for a lead lifecycle event.
 * Safe and non-blocking: errors in individual rules never break the primary lead request.
 */
export async function dispatchAutomationEvent({
  eventType,
  lead,
  previousLead = null,
  tenantModels = {},
  organization = null,
  metadata = {},
}) {
  const orgId = organization?._id || organization;
  const RuleModel = tenantModels?.CrmAutomationRule;
  if (!RuleModel || !orgId || !lead || !eventType) {
    return { matched: 0, executed: 0, skipped: 0 };
  }

  let rules = [];
  try {
    rules = await RuleModel.find({
      organizationId: orgId,
      trigger: eventType,
      isActive: true,
    }).lean();
  } catch (err) {
    console.warn("[automationEngine] Failed to load rules:", err.message);
    return { matched: 0, executed: 0, skipped: 0 };
  }

  const matching = rules.filter((r) => ruleMatchesContext(r, lead, eventType));
  if (matching.length === 0) return { matched: 0, executed: 0, skipped: 0 };

  let customFields = {};
  if (tenantModels.CrmFieldValue) {
    try {
      const cfMap = await getCustomFieldValuesMap(tenantModels, orgId, "leads", [lead._id]);
      customFields = cfMap.get(String(lead._id)) || {};
    } catch {
      customFields = {};
    }
  }

  const timezone = organization?.timezone || "Asia/Kolkata";
  const now = new Date();
  let executed = 0;
  let skipped = 0;

  for (const rule of matching) {
    try {
      // Respect opt-out and DND status for outbound communication rules
      if (
        rule.actionType === "send_whatsapp_template" &&
        rule.respectOptOut !== false &&
        (lead.isOptedOut === true ||
          lead.hasWhatsAppConsent === false ||
          String(lead.statusCategory || "").toLowerCase() === "dnd" ||
          String(lead.status || "").toLowerCase() === "dnd")
      ) {
        skipped++;
        continue;
      }

      if (
        rule.actionType === "send_whatsapp_template" &&
        isWithinQuietHours(now, rule.quietHoursStart, rule.quietHoursEnd, timezone)
      ) {
        skipped++;
        continue;
      }

      const payload = rule.actionPayload || {};
      const templateContext = {
        lead: {
          ...(typeof lead.toObject === "function" ? lead.toObject() : lead),
          custom_fields: customFields,
        },
        org: { name: organization?.name || "" },
      };

      if (rule.actionType === "create_followup" && tenantModels.Followup) {
        const noteRes = resolveTemplateVariables(
          payload.notes || `Automated follow-up triggered by rule "${rule.name}".`,
          templateContext
        );
        const noteText = typeof noteRes === "string" ? noteRes : noteRes.rendered;
        const targetDate = new Date(now.getTime() + (Number(rule.delayMinutes) || 0) * 60000);
        await tenantModels.Followup.create({
          leadId: lead._id,
          leadName: lead.name || lead.phone || "Lead",
          type: payload.type || "Call",
          date: targetDate.toLocaleDateString("en-CA", { timeZone: timezone }),
          time: targetDate.toLocaleTimeString("en-US", {
            hour: "2-digit",
            minute: "2-digit",
            timeZone: timezone,
          }),
          priority: payload.priority || "Medium",
          notes: noteText,
          author: "Automation Engine",
          done: false,
        });
        executed++;
      } else if (rule.actionType === "update_status" && tenantModels.Lead && payload.status) {
        const resolved = await resolveLeadStatus(tenantModels, organization, payload.status);
        if (resolved.matched) {
          await tenantModels.Lead.findByIdAndUpdate(lead._id, {
            $set: {
              status: resolved.status,
              statusKey: resolved.statusKey,
              statusCategory: resolved.statusCategory,
            },
          });
          executed++;
        } else {
          skipped++;
        }
      } else if (rule.actionType === "notify_manager" && tenantModels.Notification) {
        const msgRes = resolveTemplateVariables(
          payload.message || `Automation "${rule.name}" fired for lead {{lead.name}}.`,
          templateContext
        );
        const msg = typeof msgRes === "string" ? msgRes : msgRes.rendered;
        await tenantModels.Notification.create({
          title: payload.title || `Automation: ${rule.name}`,
          message: msg,
          type: "lead_update",
          targetRoles: ["sales manager"],
        });
        executed++;
      } else if (rule.actionType === "send_whatsapp_template") {
        // Log intent to activity; actual Cloud API template dispatch plugs in via configured handler
        await logLeadActivitySafe({
          tenantModels,
          organizationId: orgId,
          leadId: lead._id,
          eventType: "automation_triggered",
          title: `WhatsApp Automation Queued: ${rule.name}`,
          summary: rule.templateName
            ? `Template "${rule.templateName}" triggered by ${eventType}.`
            : `Rule "${rule.name}" matched ${eventType} (no template configured).`,
          source: "automation",
          metadata: {
            ruleId: String(rule._id),
            templateName: rule.templateName || "",
            previousStatus: previousLead?.status || null,
            ...metadata,
          },
        });
        executed++;
        continue;
      } else {
        skipped++;
        continue;
      }

      await logLeadActivitySafe({
        tenantModels,
        organizationId: orgId,
        leadId: lead._id,
        eventType: "automation_triggered",
        title: `Automation Executed: ${rule.name}`,
        summary: `Action "${rule.actionType}" executed on trigger "${eventType}".`,
        source: "automation",
        metadata: { ruleId: String(rule._id), actionType: rule.actionType, ...metadata },
      });
    } catch (err) {
      skipped++;
      console.warn(`[automationEngine] Rule "${rule.name}" failed:`, err.message);
    }
  }

  return { matched: matching.length, executed, skipped };
}
