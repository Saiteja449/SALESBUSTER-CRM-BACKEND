import { getMasterModels } from "../services/tenantManager.js";
import {
  seedOrgCustomizationDefaults,
  slugifyKey,
  validateStageTransition,
  mergeLeadTimelineEvents,
  computeSalesInsights,
} from "../services/orgCustomization/orgCustomizationService.js";
import { recordLeadPayment } from "../services/orgCustomization/paymentCollectionService.js";
import { getCustomFieldValuesMap } from "../services/customFields/customFieldValueService.js";

function canManage(user = {}) {
  return (
    user.role === "super_admin" ||
    user.role === "sales manager" ||
    Boolean(user.isOrgOwner)
  );
}

function ctx(req) {
  return {
    organizationId: req.organization?._id || req.user?.organizationId,
    organization: req.organization,
    tenantModels: req.tenantModels,
    user: req.user,
  };
}

export const seedDefaults = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organization, organizationId } = ctx(req);
    const { Organization } = getMasterModels();
    const fullOrg = organization || (await Organization.findById(organizationId).lean());
    const data = await seedOrgCustomizationDefaults(tenantModels, fullOrg);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// --- Pipelines ---
export const listPipelines = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const data = await tenantModels.CrmPipeline.find({ organizationId, isActive: true })
      .sort({ isDefault: -1, name: 1 })
      .lean();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const createPipeline = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = ctx(req);
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ success: false, message: "Pipeline name is required." });
    const key = slugifyKey(req.body?.key || name);
    const isDefault = Boolean(req.body?.isDefault);
    if (isDefault) {
      await tenantModels.CrmPipeline.updateMany({ organizationId }, { $set: { isDefault: false } });
    }
    const stages = Array.isArray(req.body?.stages)
      ? req.body.stages.map((s, idx) => ({
          key: slugifyKey(s.key || s.label),
          label: String(s.label || s.key).trim(),
          color: s.color || "#6366f1",
          order: idx + 1,
          type: s.type || "open",
          probability: Number(s.probability) || 0,
          slaHours: Number(s.slaHours) || 0,
          requiredFields: Array.isArray(s.requiredFields) ? s.requiredFields : [],
          allowedNextStages: Array.isArray(s.allowedNextStages) ? s.allowedNextStages : [],
          isActive: s.isActive !== false,
        }))
      : [];
    const created = await tenantModels.CrmPipeline.create({
      organizationId,
      name,
      key,
      description: String(req.body?.description || ""),
      serviceKeys: Array.isArray(req.body?.serviceKeys) ? req.body.serviceKeys : [],
      isDefault,
      stages,
      createdBy: user?._id || null,
    });
    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

export const updatePipeline = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = ctx(req);
    const updates = { updatedBy: user?._id || null };
    if (req.body?.name !== undefined) updates.name = String(req.body.name).trim();
    if (req.body?.description !== undefined) updates.description = String(req.body.description);
    if (req.body?.serviceKeys !== undefined) updates.serviceKeys = req.body.serviceKeys;
    if (req.body?.isDefault === true) {
      await tenantModels.CrmPipeline.updateMany({ organizationId }, { $set: { isDefault: false } });
      updates.isDefault = true;
    }
    if (Array.isArray(req.body?.stages)) {
      updates.stages = req.body.stages.map((s, idx) => ({
        key: slugifyKey(s.key || s.label),
        label: String(s.label || s.key).trim(),
        color: s.color || "#6366f1",
        order: idx + 1,
        type: s.type || "open",
        probability: Number(s.probability) || 0,
        slaHours: Number(s.slaHours) || 0,
        requiredFields: Array.isArray(s.requiredFields) ? s.requiredFields : [],
        allowedNextStages: Array.isArray(s.allowedNextStages) ? s.allowedNextStages : [],
        isActive: s.isActive !== false,
      }));
    }
    const updated = await tenantModels.CrmPipeline.findOneAndUpdate(
      { _id: req.params.id, organizationId },
      { $set: updates },
      { returnDocument: "after" }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, message: "Pipeline not found." });
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

export const moveLeadStage = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const { leadId, pipelineId, stageKey } = req.body || {};
    const pipeline = await tenantModels.CrmPipeline.findOne({ _id: pipelineId, organizationId }).lean();
    if (!pipeline) return res.status(404).json({ success: false, message: "Pipeline not found." });
    const lead = await tenantModels.Lead.findById(leadId).lean();
    if (!lead) return res.status(404).json({ success: false, message: "Lead not found." });

    const check = validateStageTransition(pipeline, stageKey, { ...lead, ...(req.body?.leadData || {}) });
    if (!check.valid) {
      return res.status(400).json({ success: false, message: check.message, missingFields: check.missingFields });
    }
    const updated = await tenantModels.Lead.findByIdAndUpdate(
      leadId,
      { $set: { pipelineId: pipeline._id, stageKey, stageEnteredAt: new Date() } },
      { returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// --- Lead Statuses ---
export const listStatuses = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const filter = { organizationId };
    if (req.query.includeArchived !== "true") filter.isActive = true;
    const data = await tenantModels.CrmLeadStatus.find(filter).sort({ order: 1, label: 1 }).lean();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const createStatus = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId } = ctx(req);
    const label = String(req.body?.label || "").trim();
    if (!label) return res.status(400).json({ success: false, message: "Status label is required." });
    const key = slugifyKey(req.body?.key || label);
    const count = await tenantModels.CrmLeadStatus.countDocuments({ organizationId });
    const created = await tenantModels.CrmLeadStatus.create({
      organizationId,
      key,
      label,
      color: req.body?.color || "#6366f1",
      category: req.body?.category || "active",
      mapToLegacyStatus: req.body?.mapToLegacyStatus || "Follow Up",
      order: count + 1,
      isSystem: false,
      isActive: true,
    });
    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

export const updateStatus = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId } = ctx(req);
    const updates = {};
    for (const k of ["label", "color", "icon", "category", "order", "isActive", "mapToLegacyStatus"]) {
      if (req.body?.[k] !== undefined) updates[k] = req.body[k];
    }
    if (updates.isActive === false) updates.archivedAt = new Date();
    const updated = await tenantModels.CrmLeadStatus.findOneAndUpdate(
      { _id: req.params.id, organizationId },
      { $set: updates },
      { returnDocument: "after" }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, message: "Status not found." });
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// --- Services Customization ---
export const listServices = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const data = await tenantModels.CrmServiceConfig.find({ organizationId })
      .sort({ order: 1, name: 1 })
      .lean();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const upsertService = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId } = ctx(req);
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ success: false, message: "Service name is required." });
    const key = slugifyKey(req.body?.key || name);
    const doc = await tenantModels.CrmServiceConfig.findOneAndUpdate(
      { organizationId, key },
      {
        $set: {
          name,
          category: String(req.body?.category || "General"),
          description: String(req.body?.description || ""),
          keywords: Array.isArray(req.body?.keywords) ? req.body.keywords : [],
          defaultPipelineId: req.body?.defaultPipelineId || null,
          defaultStageKey: String(req.body?.defaultStageKey || ""),
          assignedFieldKeys: Array.isArray(req.body?.assignedFieldKeys) ? req.body.assignedFieldKeys : [],
          requiredFieldKeys: Array.isArray(req.body?.requiredFieldKeys) ? req.body.requiredFieldKeys : [],
          assignmentRule: req.body?.assignmentRule || "default",
          welcomeTemplateName: String(req.body?.welcomeTemplateName || ""),
          followupEnabled: req.body?.followupEnabled !== false,
          isActive: req.body?.isActive !== false,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: doc });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// --- Wave B: Unified End-to-End Lead Timeline ---
export const getLeadTimeline = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const { leadId } = req.params;
    const types = req.query.types
      ? String(req.query.types)
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];

    const [lead, activities, followups, fieldHistory] = await Promise.all([
      tenantModels.Lead.findById(leadId).lean(),
      tenantModels.CrmLeadActivity
        ? tenantModels.CrmLeadActivity.find({ organizationId, leadId }).sort({ occurredAt: -1 }).limit(100).lean()
        : [],
      tenantModels.Followup
        ? tenantModels.Followup.find({ leadId }).sort({ createdAt: -1 }).limit(50).lean()
        : [],
      tenantModels.CrmFieldHistory
        ? tenantModels.CrmFieldHistory.find({ organizationId, objectKey: "leads", recordId: leadId }).sort({ createdAt: -1 }).limit(50).lean()
        : [],
    ]);

    if (!lead) return res.status(404).json({ success: false, message: "Lead not found." });

    const timeline = mergeLeadTimelineEvents({ lead, activities, followups, fieldHistory, types });
    return res.status(200).json({ success: true, data: timeline });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const addLeadTimelineEvent = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = ctx(req);
    const { leadId } = req.params;
    const doc = await tenantModels.CrmLeadActivity.create({
      organizationId,
      leadId,
      eventType: req.body?.eventType || "note_added",
      title: String(req.body?.title || "Note Added").trim(),
      summary: String(req.body?.summary || ""),
      source: req.body?.source || "manual",
      actorId: user?._id || null,
      actorName: user?.name || "User",
      occurredAt: new Date(),
    });
    return res.status(201).json({ success: true, data: doc });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// --- Wave B: WhatsApp & Stage Automation Rules ---
export const listAutomations = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const data = await tenantModels.CrmAutomationRule.find({ organizationId })
      .sort({ createdAt: -1 })
      .lean();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const createAutomation = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = ctx(req);
    const name = String(req.body?.name || "").trim();
    if (!name) return res.status(400).json({ success: false, message: "Rule name is required." });
    const created = await tenantModels.CrmAutomationRule.create({
      organizationId,
      name,
      trigger: req.body?.trigger || "lead_created",
      serviceKeys: Array.isArray(req.body?.serviceKeys) ? req.body.serviceKeys : [],
      pipelineId: req.body?.pipelineId || null,
      stageKeys: Array.isArray(req.body?.stageKeys) ? req.body.stageKeys : [],
      delayMinutes: Number(req.body?.delayMinutes) || 0,
      actionType: req.body?.actionType || "send_whatsapp_template",
      templateName: String(req.body?.templateName || ""),
      respectOptOut: req.body?.respectOptOut !== false,
      isActive: req.body?.isActive !== false,
      createdBy: user?._id || null,
    });
    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

export const updateAutomation = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId } = ctx(req);
    const allowed = ["name", "trigger", "serviceKeys", "stageKeys", "delayMinutes", "actionType", "templateName", "respectOptOut", "isActive"];
    const updates = {};
    for (const k of allowed) {
      if (req.body?.[k] !== undefined) updates[k] = req.body[k];
    }
    const updated = await tenantModels.CrmAutomationRule.findOneAndUpdate(
      { _id: req.params.id, organizationId },
      { $set: updates },
      { returnDocument: "after" }
    ).lean();
    if (!updated) return res.status(404).json({ success: false, message: "Automation rule not found." });
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// --- Wave C: AI Sales Coach & Call Intelligence Settings ---
export const getCoachAndCallConfig = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const doc = await tenantModels.CrmCoachAndCallConfig.findOneAndUpdate(
      { organizationId },
      { $setOnInsert: { organizationId } },
      { upsert: true, returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: doc });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const updateCoachConfig = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = ctx(req);
    const updates = { updatedBy: user?._id || null };
    if (Array.isArray(req.body?.coachRubric)) updates.coachRubric = req.body.coachRubric;
    if (Array.isArray(req.body?.coachScenarios)) updates.coachScenarios = req.body.coachScenarios;
    if (req.body?.coachRecommendationTemplate !== undefined) {
      updates.coachRecommendationTemplate = String(req.body.coachRecommendationTemplate);
    }
    const updated = await tenantModels.CrmCoachAndCallConfig.findOneAndUpdate(
      { organizationId },
      { $set: updates },
      { upsert: true, returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

export const updateCallIntelligenceConfig = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = ctx(req);
    const ci = req.body?.callIntelligence || req.body || {};
    const updates = { updatedBy: user?._id || null };
    for (const k of [
      "autoRecord",
      "autoTranscribe",
      "preferredLanguages",
      "analysisPrompt",
      "summaryFormat",
      "retentionDays",
      "requireApprovalForFieldUpdates",
    ]) {
      if (ci[k] !== undefined) updates[`callIntelligence.${k}`] = ci[k];
    }
    const updated = await tenantModels.CrmCoachAndCallConfig.findOneAndUpdate(
      { organizationId },
      { $set: updates },
      { upsert: true, returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

// --- Wave D: Role-Based Configurable Dashboards & Sales Insights ---
export const getDashboardLayout = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const role = String(req.params.role || req.user?.role || "sales manager").toLowerCase();
    const doc = await tenantModels.CrmDashboardLayout.findOneAndUpdate(
      { organizationId, role },
      { $setOnInsert: { organizationId, role } },
      { upsert: true, returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: doc });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const updateDashboardLayout = async (req, res) => {
  try {
    if (!canManage(req.user)) return res.status(403).json({ success: false, message: "Insufficient permissions." });
    const { tenantModels, organizationId, user } = ctx(req);
    const role = String(req.params.role || "sales manager").toLowerCase();
    const widgets = Array.isArray(req.body?.widgets) ? req.body.widgets : [];
    const updated = await tenantModels.CrmDashboardLayout.findOneAndUpdate(
      { organizationId, role },
      { $set: { widgets, updatedBy: user?._id || null } },
      { upsert: true, returnDocument: "after" }
    ).lean();
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};

export const getSalesInsights = async (req, res) => {
  try {
    const { tenantModels } = ctx(req);
    const [leads, followups] = await Promise.all([
      tenantModels.Lead.find({}).select("status stageKey createdAt callHistory").lean(),
      tenantModels.Followup ? tenantModels.Followup.find({}).select("done date").lean() : [],
    ]);
    return res.status(200).json({
      success: true,
      data: computeSalesInsights({ leads, followups }),
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// --- Collections Payment Ledger & Daily/Monthly Remarks ---
export const listLeadPayments = async (req, res) => {
  try {
    const { tenantModels, organizationId } = ctx(req);
    const { leadId } = req.params;
    const [lead, activityRows, cfMap] = await Promise.all([
      tenantModels.Lead.findById(leadId).select("name phone dealValue status").lean(),
      tenantModels.CrmLeadActivity
        ? tenantModels.CrmLeadActivity.find({
            organizationId,
            leadId,
            eventType: "payment_collected",
          })
            .sort({ occurredAt: -1, createdAt: -1 })
            .lean()
        : [],
      tenantModels.CrmFieldValue
        ? getCustomFieldValuesMap(tenantModels, organizationId, "leads", [leadId])
        : new Map(),
    ]);
    if (!lead) return res.status(404).json({ success: false, message: "Lead not found." });

    const payments = (activityRows || []).map((a) => ({
      id: String(a._id),
      amount: Number(a.metadata?.amount || 0),
      type: a.metadata?.type || "payment",
      mode: a.metadata?.mode || "upi",
      reference: a.metadata?.reference || "",
      collectedAt: a.metadata?.collectedAt || a.occurredAt || a.createdAt,
      targetBucket: a.metadata?.targetBucket || "fifo",
      bucketDeductions: a.metadata?.bucketDeductions || [],
      previousBalance: Number(a.metadata?.previousBalance || 0),
      newBalance: Number(a.metadata?.newBalance || 0),
      remarks: a.metadata?.remarks || a.summary || "",
      recordedByName: a.actorName || "User",
    }));

    const cf = cfMap.get(String(leadId)) || {};
    const remainingBalance = Number(cf.final_outstanding ?? lead.dealValue ?? 0);
    const totalCollected = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const totalTarget = Math.max(remainingBalance + totalCollected, Number(cf.final_outstanding ?? lead.dealValue ?? 0));

    return res.status(200).json({
      success: true,
      data: {
        payments,
        summary: {
          totalTarget,
          totalCollected,
          remainingBalance,
          status: lead.status,
          buckets: {
            ageing_0_30: Number(cf.ageing_0_30 || 0),
            ageing_30_60: Number(cf.ageing_30_60 || 0),
            ageing_60_90: Number(cf.ageing_60_90 || 0),
            ageing_90_120: Number(cf.ageing_90_120 || 0),
            ageing_120_150: Number(cf.ageing_120_150 || 0),
            ageing_150_180: Number(cf.ageing_150_180 || 0),
            ageing_over_180: Number(cf.ageing_over_180 || 0),
            on_account: Number(cf.on_account || 0),
          },
        },
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const recordLeadPaymentHandler = async (req, res) => {
  try {
    const { tenantModels, organization, organizationId, user } = ctx(req);
    const { leadId } = req.params;
    const result = await recordLeadPayment({
      tenantModels,
      organization: organization || organizationId,
      leadId,
      payload: req.body || {},
      user,
    });
    return res.status(201).json({ success: true, data: result });
  } catch (err) {
    return res.status(Number(err?.statusCode) || 400).json({
      success: false,
      message: err.message,
    });
  }
};

export const addLeadRemarkHandler = async (req, res) => {
  try {
    const { tenantModels, organizationId, user } = ctx(req);
    const { leadId } = req.params;
    const text = String(req.body?.text || req.body?.summary || "").trim();
    if (!text) return res.status(400).json({ success: false, message: "Remark text is required." });

    const period = req.body?.period === "monthly" ? "monthly" : "daily";
    const remarkDate = req.body?.date || new Date().toISOString().slice(0, 10);
    const eventType = period === "monthly" ? "monthly_remark" : "daily_remark";
    const title = period === "monthly" ? `Monthly Remark (${remarkDate})` : `Daily Remark (${remarkDate})`;

    const doc = await tenantModels.CrmLeadActivity.create({
      organizationId,
      leadId,
      eventType,
      title,
      summary: text,
      source: "manual",
      actorId: user?._id || user?.id || null,
      actorName: user?.name || "User",
      occurredAt: new Date(),
      metadata: { period, remarkDate },
    });

    if (req.body?.nextFollowUpDate && tenantModels.Followup) {
      const lead = await tenantModels.Lead.findById(leadId).select("name phone").lean();
      await tenantModels.Followup.create({
        leadId,
        leadName: lead?.name || lead?.phone || "Lead",
        type: req.body?.followUpType || "Call",
        date: String(req.body.nextFollowUpDate).trim(),
        time: req.body?.nextFollowUpTime || "11:00 AM",
        priority: req.body?.priority || "Medium",
        notes: text,
        author: user?.name || "User",
        done: false,
      }).catch(() => {});
      await tenantModels.Lead.findByIdAndUpdate(leadId, {
        $set: { nextFollowUp: String(req.body.nextFollowUpDate).trim(), lastActivity: new Date() },
      }).catch(() => {});
    } else {
      await tenantModels.Lead.findByIdAndUpdate(leadId, {
        $set: { lastActivity: new Date() },
      }).catch(() => {});
    }

    return res.status(201).json({ success: true, data: doc });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
};
