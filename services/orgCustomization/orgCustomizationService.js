export const LEGACY_STATUS_SEEDS = [
  { key: "new", label: "New", color: "#3b82f6", category: "new", mapToLegacyStatus: "New", order: 1 },
  { key: "missed_call", label: "Missed Call", color: "#f97316", category: "followup", mapToLegacyStatus: "Missed Call", order: 2 },
  { key: "follow_up", label: "Follow Up", color: "#6366f1", category: "followup", mapToLegacyStatus: "Follow Up", order: 3 },
  { key: "not_attended", label: "Not Attended", color: "#f59e0b", category: "followup", mapToLegacyStatus: "Not Attended", order: 4 },
  { key: "not_responding", label: "Not Responding", color: "#64748b", category: "followup", mapToLegacyStatus: "Not Responding", order: 5 },
  { key: "price_issue", label: "Price Issue", color: "#ec4899", category: "active", mapToLegacyStatus: "Price Issue", order: 6 },
  { key: "future_leads", label: "Future Leads", color: "#0ea5e9", category: "active", mapToLegacyStatus: "Future Leads", order: 7 },
  { key: "not_interested", label: "Not Interested", color: "#ef4444", category: "lost", mapToLegacyStatus: "Not Interested", order: 8 },
  { key: "dnd", label: "DND", color: "#334155", category: "dnd", mapToLegacyStatus: "DND", order: 9 },
  { key: "converted", label: "Converted", color: "#10b981", category: "won", mapToLegacyStatus: "Converted", order: 10 },
];

export const DEFAULT_PIPELINE_STAGES = [
  { key: "new_enquiry", label: "New Enquiry", color: "#3b82f6", order: 1, type: "open", probability: 10, slaHours: 2 },
  { key: "contacted", label: "Contacted", color: "#6366f1", order: 2, type: "open", probability: 25, slaHours: 24 },
  { key: "qualified", label: "Qualified", color: "#8b5cf6", order: 3, type: "open", probability: 50, slaHours: 48 },
  { key: "proposal", label: "Proposal / Demo", color: "#f59e0b", order: 4, type: "open", probability: 75, slaHours: 72 },
  { key: "won", label: "Won", color: "#10b981", order: 5, type: "won", probability: 100, slaHours: 0 },
  { key: "lost", label: "Lost", color: "#ef4444", order: 6, type: "lost", probability: 0, slaHours: 0 },
];

export function slugifyKey(raw = "") {
  return String(raw || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}

export async function seedOrgCustomizationDefaults(tenantModels, organization) {
  const organizationId = organization?._id || organization;
  const { CrmLeadStatus, CrmPipeline, CrmServiceConfig } = tenantModels;

  for (const st of LEGACY_STATUS_SEEDS) {
    await CrmLeadStatus.findOneAndUpdate(
      { organizationId, key: st.key },
      {
        $setOnInsert: {
          ...st,
          organizationId,
          isSystem: true,
          isActive: true,
        },
      },
      { upsert: true }
    );
  }

  await CrmPipeline.findOneAndUpdate(
    { organizationId, key: "sales_pipeline" },
    {
      $setOnInsert: {
        organizationId,
        name: "Sales Pipeline",
        key: "sales_pipeline",
        description: "Default organization sales pipeline.",
        isDefault: true,
        isActive: true,
        stages: DEFAULT_PIPELINE_STAGES,
      },
    },
    { upsert: true }
  );

  // Mirror existing Organization.aiSettings.services non-destructively
  const existingServices = organization?.aiSettings?.services || [];
  let order = 1;
  for (const svc of existingServices) {
    const key = slugifyKey(svc.name);
    if (!key) continue;
    await CrmServiceConfig.findOneAndUpdate(
      { organizationId, key },
      {
        $setOnInsert: {
          organizationId,
          key,
          name: svc.name,
          category: svc.category || "General",
          description: svc.description || "",
          keywords: svc.keywords || [],
          isActive: svc.isActive !== false,
          order: order++,
        },
      },
      { upsert: true }
    );
  }

  return { seeded: true };
}

export function validateStageTransition(pipeline, nextStageKey, leadData = {}) {
  if (!pipeline || !Array.isArray(pipeline.stages)) {
    return { valid: true };
  }
  const stage = pipeline.stages.find((s) => s.key === nextStageKey && s.isActive !== false);
  if (!stage) {
    return { valid: false, message: `Stage "${nextStageKey}" does not exist in pipeline "${pipeline.name}".` };
  }

  const missing = [];
  for (const fieldKey of stage.requiredFields || []) {
    const val = leadData[fieldKey] ?? leadData.custom_fields?.[fieldKey];
    if (val === undefined || val === null || val === "") {
      missing.push(fieldKey);
    }
  }
  if (missing.length > 0) {
    return {
      valid: false,
      missingFields: missing,
      message: `Stage "${stage.label}" requires field(s): ${missing.join(", ")}`,
    };
  }
  return { valid: true, stage };
}

export function mergeLeadTimelineEvents({
  lead = null,
  activities = [],
  followups = [],
  fieldHistory = [],
  types = [],
} = {}) {
  const events = [];

  if (lead?.createdAt) {
    events.push({
      id: `lead_created_${lead._id || lead.id}`,
      eventType: "lead_created",
      title: "Lead Created",
      summary: `Source: ${lead.source || "Unknown"} · Service: ${lead.service || "General"}`,
      actorName: "System",
      occurredAt: new Date(lead.createdAt),
    });
  }

  for (const a of activities || []) {
    events.push({
      id: String(a._id || a.id),
      eventType: a.eventType,
      title: a.title,
      summary: a.summary || "",
      actorName: a.actorName || a.source || "System",
      occurredAt: new Date(a.occurredAt || a.createdAt || Date.now()),
    });
  }

  for (const c of lead?.callHistory || []) {
    events.push({
      id: `call_${c.callEventId || c._id || Math.random()}`,
      eventType: "call_logged",
      title: `${c.callType === "incoming" ? "Incoming" : "Outgoing"} Call (${c.status || "logged"})`,
      summary: `Duration: ${Math.round(Number(c.duration || 0))}s`,
      actorName: c.salespersonName || "Sales Rep",
      occurredAt: new Date(c.calledAt || Date.now()),
    });
  }

  for (const f of followups || []) {
    events.push({
      id: `fu_${f._id || f.id}`,
      eventType: f.done ? "followup_completed" : "followup_scheduled",
      title: `${f.type || "Follow-up"} ${f.done ? "Completed" : "Scheduled"}`,
      summary: `${f.date || ""} ${f.time || ""}${f.notes ? ` — ${f.notes}` : ""}`.trim(),
      actorName: f.author || "Team",
      occurredAt: new Date(f.updatedAt || f.createdAt || Date.now()),
    });
  }

  for (const h of fieldHistory || []) {
    events.push({
      id: `fh_${h._id || h.id}`,
      eventType: "field_updated",
      title: `Field Updated: ${h.internalName}`,
      summary: `${String(h.previousValue ?? "empty")} → ${String(h.newValue ?? "empty")}`,
      actorName: h.changedByName || h.source || "System",
      occurredAt: new Date(h.createdAt || Date.now()),
    });
  }

  const filtered =
    Array.isArray(types) && types.length > 0
      ? events.filter((e) => types.includes(e.eventType))
      : events;

  return filtered.sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt));
}

export function computeSalesInsights({ leads = [], followups = [], todayStr = "" } = {}) {
  const today = todayStr || new Date().toISOString().slice(0, 10);
  const totalLeads = leads.length;
  let convertedLeads = 0;
  let frtSumMin = 0;
  let frtCount = 0;
  const stageCounts = {};
  const statusCounts = {};

  for (const l of leads) {
    const status = String(l.status || "New");
    const statusCategory = String(l.statusCategory || "").toLowerCase();
    statusCounts[status] = (statusCounts[status] || 0) + 1;
    if (statusCategory === "won" || status.toLowerCase() === "converted") {
      convertedLeads++;
    }

    const stageKey = String(l.stageKey || status.toLowerCase().replace(/\s+/g, "_"));
    stageCounts[stageKey] = (stageCounts[stageKey] || 0) + 1;

    const firstCallAt = Array.isArray(l.callHistory) && l.callHistory.length > 0
      ? l.callHistory
          .map((c) => new Date(c.calledAt).getTime())
          .filter((t) => !Number.isNaN(t))
          .sort((a, b) => a - b)[0]
      : null;
    const createdAt = l.createdAt ? new Date(l.createdAt).getTime() : NaN;
    if (firstCallAt && !Number.isNaN(createdAt) && firstCallAt >= createdAt) {
      frtSumMin += (firstCallAt - createdAt) / 60000;
      frtCount++;
    }
  }

  let completedFollowups = 0;
  let overdueFollowups = 0;
  for (const f of followups) {
    if (f.done) completedFollowups++;
    else if (f.date && f.date < today) overdueFollowups++;
  }

  return {
    totalLeads,
    convertedLeads,
    conversionRate: totalLeads > 0 ? Number(((convertedLeads / totalLeads) * 100).toFixed(1)) : 0,
    avgFirstResponseMinutes: frtCount > 0 ? Math.round(frtSumMin / frtCount) : null,
    followups: {
      total: followups.length,
      completed: completedFollowups,
      overdue: overdueFollowups,
      completionRate: followups.length > 0 ? Math.round((completedFollowups / followups.length) * 100) : 0,
    },
    stageCounts,
    statusCounts,
  };
}
