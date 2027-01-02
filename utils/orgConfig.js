export const DEFAULT_LEAD_TABS = [
  { key: "OldLeads", label: "Uploaded Data", placement: "primary", order: 0, icon: "clock", color: "#64748B", system: true },
  { key: "New", label: "New Leads", placement: "primary", order: 1, icon: "user-plus", color: "#2563EB", system: true },
  { key: "MissedCalls", label: "Missed Calls", placement: "primary", order: 2, icon: "phone-missed", color: "#3B82F6", system: true },
  { key: "NotAttended", label: "Not Attended", placement: "primary", order: 3, icon: "ban", color: "#EF4444", system: true },
  { key: "TodayFollowup", label: "Today Followups", placement: "primary", order: 4, icon: "calendar", color: "#7C3AED", system: true },
  { key: "UpcomingFollowup", label: "Upcoming Followups", placement: "primary", order: 5, icon: "calendar-clock", color: "#2563EB", system: true },
  { key: "NotResponding", label: "Not Responding", placement: "primary", order: 6, icon: "alert-circle", color: "#64748B", system: true },
  { key: "Converted", label: "Converted", placement: "others", order: 7, icon: "check-circle", color: "#0F9D78", system: true },
  { key: "PriceIssue", label: "Price Issue", placement: "others", order: 8, icon: "badge-indian-rupee", color: "#D97706", system: true },
  { key: "NotInterested", label: "Not Interested", placement: "others", order: 9, icon: "thumbs-down", color: "#DC2626", system: true },
  { key: "FutureLeads", label: "Future Leads", placement: "others", order: 10, icon: "clock", color: "#0EA5E9", system: true },
  { key: "DND", label: "DND", placement: "others", order: 11, icon: "shield-off", color: "#475569", system: true },
];

export const DEFAULT_LEAD_STATUSES = [
  { key: "New", label: "New", color: "#2563EB", category: "open", order: 0, archived: false, system: true, protected: true },
  { key: "Missed Call", label: "Missed Call", color: "#3B82F6", category: "open", order: 1, archived: false, system: true },
  { key: "Follow Up", label: "Follow Up", color: "#7C3AED", category: "open", order: 2, archived: false, system: true },
  { key: "Not Attended", label: "Not Attended", color: "#EF4444", category: "open", order: 3, archived: false, system: true },
  { key: "Not Responding", label: "Not Responding", color: "#64748B", category: "open", order: 4, archived: false, system: true },
  { key: "Price Issue", label: "Price Issue", color: "#D97706", category: "open", order: 5, archived: false, system: true },
  { key: "Future Leads", label: "Future Leads", color: "#0EA5E9", category: "open", order: 6, archived: false, system: true },
  { key: "Not Interested", label: "Not Interested", color: "#DC2626", category: "lost", order: 7, archived: false, system: true },
  { key: "DND", label: "DND", color: "#475569", category: "lost", order: 8, archived: false, system: true },
  { key: "Converted", label: "Converted", color: "#0F9D78", category: "converted", order: 9, archived: false, system: true, protected: true },
];

export const DEFAULT_LEAD_SOURCES = [
  { key: "Email", label: "Email", archived: false, system: true },
  { key: "WhatsApp", label: "WhatsApp", archived: false, system: true },
  { key: "Instagram", label: "Instagram", archived: false, system: true },
  { key: "Meta Ads", label: "Meta Ads", archived: false, system: true },
  { key: "Google Ads", label: "Google Ads", archived: false, system: true },
  { key: "YouTube", label: "YouTube", archived: false, system: true },
  { key: "Justdial", label: "Justdial", archived: false, system: true },
  { key: "LinkedIn Ads", label: "LinkedIn Ads", archived: false, system: true },
  { key: "Website Form", label: "Website Form", archived: false, system: true },
  { key: "Website Chat", label: "Website Chat", archived: false, system: true },
  { key: "Call", label: "Call", archived: false, system: true },
  { key: "Manual Entry", label: "Manual Entry", archived: false, system: true },
  { key: "Mobile App", label: "Mobile App", archived: false, system: true },
  { key: "Excel Import", label: "Excel Import", archived: false, system: true },
];

export const DEFAULT_LEAD_PRIORITIES = [
  { key: "High", label: "High", color: "#DC2626", order: 0, archived: false, system: true },
  { key: "Medium", label: "Medium", color: "#D97706", order: 1, archived: false, system: true },
  { key: "Low", label: "Low", color: "#0F9D78", order: 2, archived: false, system: true },
];

export const DEFAULT_FOLLOWUP_TYPES = [
  { key: "Call", label: "Call", archived: false, system: true },
  { key: "WhatsApp", label: "WhatsApp", archived: false, system: true },
  { key: "Email", label: "Email", archived: false, system: true },
  { key: "Meeting", label: "Meeting", archived: false, system: true },
];

export const DEFAULT_ORG_CONFIG = {
  branding: {
    primaryColor: "#2563EB",
    logoUrl: "",
    faviconUrl: "",
    displayName: "",
  },
  locale: {
    currency: "INR",
    currencySymbol: "₹",
    numberLocale: "en-IN",
    dateFormat: "DD/MM/YYYY",
    timezone: "Asia/Kolkata",
    businessHours: {
      enabled: false,
      start: "09:30",
      end: "18:30",
      workingDays: [1, 2, 3, 4, 5, 6],
    },
  },
  terminology: {
    lead: "Lead",
    leads: "Leads",
    service: "Service",
    services: "Services",
    converted: "Converted",
  },
  crm: {
    autoExpiryEnabled: true,
    autoExpiryHours: 24,
    autoExpiryTargetStatus: "Not Attended",
    defaultLandingTab: "New",
    leadTabs: DEFAULT_LEAD_TABS,
    leadStatuses: DEFAULT_LEAD_STATUSES,
    leadSources: DEFAULT_LEAD_SOURCES,
    leadPriorities: DEFAULT_LEAD_PRIORITIES,
    assignment: {
      strategy: "round_robin", // "round_robin" | "unassigned"
      rules: [],
    },
  },
  followups: {
    types: DEFAULT_FOLLOWUP_TYPES,
    defaultReminderMins: 15,
  },
  ai: {
    language: "auto",
    pauseDurationHours: 24,
    activeHoursEnabled: false,
    activeHoursStart: "09:00",
    activeHoursEnd: "21:00",
    handoffKeywords: ["human", "agent", "manager", "call me"],
  },
  comms: {
    optOutKeywords: ["STOP", "UNSUBSCRIBE"],
    quietHoursEnabled: false,
    quietHoursStart: "21:00",
    quietHoursEnd: "09:00",
    quickReplies: [],
  },
  calls: {
    minAnalysisSeconds: 0,
    autoCreateLeadFromUnknown: true,
    excludedNumbers: [],
  },
  salesCoach: {
    passingScore: 70,
    autoInsightEnabled: true,
    insightCadenceDays: 5,
  },
  notifications: {
    walletAlertEnabled: false,
    walletAlertThresholdInr: 500,
  },
};

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const VALID_PLACEMENTS = new Set(["primary", "others", "hidden"]);
const VALID_CATEGORIES = new Set(["open", "converted", "lost"]);
const VALID_ASSIGN_FIELDS = new Set(["service", "source", "city"]);
const VALID_ASSIGN_OPS = new Set(["equals", "contains"]);
const KNOWN_TAB_KEYS = new Set(DEFAULT_LEAD_TABS.map((t) => t.key));

const CURRENCY_SYMBOLS = {
  INR: "₹",
  USD: "$",
  EUR: "€",
  GBP: "£",
  AED: "AED ",
  SGD: "S$",
  AUD: "A$",
  CAD: "C$",
};

const clampNumber = (val, min, max, fallback) => {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

const cleanStringList = (list, fallback, { upper = false, lower = false, max = 50 } = {}) => {
  if (!Array.isArray(list)) return fallback;
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    let s = String(raw || "").trim();
    if (!s) continue;
    if (upper) s = s.toUpperCase();
    if (lower) s = s.toLowerCase();
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
    if (out.length >= max) break;
  }
  return out;
};

const normalizeLeadStatuses = (statuses) => {
  if (!Array.isArray(statuses) || statuses.length === 0) {
    return DEFAULT_LEAD_STATUSES.map((s) => ({ ...s }));
  }

  const defaultsByKey = new Map(DEFAULT_LEAD_STATUSES.map((s) => [s.key, { ...s }]));
  const result = [];
  const used = new Set();

  statuses.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") return;
    const key = String(raw.key || "").trim().slice(0, 48);
    if (!key || used.has(key.toLowerCase())) return;
    used.add(key.toLowerCase());
    const def = defaultsByKey.get(key);
    const category = VALID_CATEGORIES.has(raw.category)
      ? raw.category
      : def?.category || "open";
    const color = HEX_COLOR_RE.test(String(raw.color || ""))
      ? String(raw.color)
      : def?.color || "#2563EB";
    const isProtected = Boolean(def?.protected);
    result.push({
      key,
      label: String(raw.label || "").trim().slice(0, 40) || def?.label || key,
      color,
      category: isProtected ? def.category : category,
      order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : idx,
      archived: isProtected ? false : Boolean(raw.archived),
      system: Boolean(def?.system),
      ...(isProtected ? { protected: true } : {}),
    });
  });

  // Always retain protected system statuses ("New", "Converted")
  for (const def of DEFAULT_LEAD_STATUSES) {
    if (def.protected && !used.has(def.key.toLowerCase())) {
      result.push({ ...def, order: result.length });
    }
  }

  result.sort((a, b) => a.order - b.order);
  result.forEach((s, i) => {
    s.order = i;
  });
  return result;
};

const normalizeSimpleItems = (items, defaults, { hasColor = false, minActive = 1, max = 50 } = {}) => {
  if (!Array.isArray(items) || items.length === 0) {
    return defaults.map((d) => ({ ...d }));
  }
  const defByKey = new Map(defaults.map((d) => [d.key.toLowerCase(), { ...d }]));
  const result = [];
  const used = new Set();

  items.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") return;
    const key = String(raw.key || "").trim().slice(0, 48);
    if (!key || used.has(key.toLowerCase())) return;
    used.add(key.toLowerCase());
    const def = defByKey.get(key.toLowerCase());
    const entry = {
      key,
      label: String(raw.label || "").trim().slice(0, 40) || def?.label || key,
      archived: Boolean(raw.archived),
      system: Boolean(def?.system),
    };
    if (hasColor) {
      entry.color = HEX_COLOR_RE.test(String(raw.color || ""))
        ? String(raw.color)
        : def?.color || "#64748B";
      entry.order = Number.isFinite(Number(raw.order)) ? Number(raw.order) : idx;
    }
    result.push(entry);
    if (result.length >= max) return;
  });

  if (result.filter((i) => !i.archived).length < minActive) {
    return defaults.map((d) => ({ ...d }));
  }
  if (hasColor) {
    result.sort((a, b) => a.order - b.order);
    result.forEach((r, i) => {
      r.order = i;
    });
  }
  return result;
};

const normalizeLeadTabs = (tabs, leadStatuses = DEFAULT_LEAD_STATUSES) => {
  if (!Array.isArray(tabs) || tabs.length === 0) {
    return DEFAULT_LEAD_TABS.map((t) => ({ ...t }));
  }

  const byKey = new Map(DEFAULT_LEAD_TABS.map((t) => [t.key, { ...t }]));
  const customStatusByKey = new Map(
    leadStatuses
      .filter((s) => !s.system && !s.archived)
      .map((s) => [s.key, s])
  );

  const result = [];
  const used = new Set();
  tabs.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") return;
    const key = String(raw.key || "").trim();
    if (!key || used.has(key)) return;

    const isSystem = KNOWN_TAB_KEYS.has(key);
    const customStatus = customStatusByKey.get(key);
    if (!isSystem && !customStatus) return;

    const def = byKey.get(key);
    used.add(key);
    const placement = VALID_PLACEMENTS.has(raw.placement)
      ? raw.placement
      : def?.placement || "others";
    const color = HEX_COLOR_RE.test(String(raw.color || ""))
      ? String(raw.color)
      : def?.color || customStatus?.color || "#2563EB";
    result.push({
      key,
      label:
        String(raw.label || "").trim().slice(0, 40) ||
        def?.label ||
        customStatus?.label ||
        key,
      placement,
      order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : idx,
      icon: String(raw.icon || def?.icon || "tag").trim().slice(0, 40),
      color,
      system: isSystem,
      ...(isSystem ? {} : { statusKey: customStatus.key }),
    });
  });

  // Retain missing system tabs so upgrades never drop tabs
  for (const def of DEFAULT_LEAD_TABS) {
    if (!used.has(def.key)) {
      result.push({ ...def, order: result.length });
    }
  }

  result.sort((a, b) => a.order - b.order);
  result.forEach((t, i) => {
    t.order = i;
  });

  // Safeguard: ensure at least 1 visible tab exists
  if (!result.some((t) => t.placement !== "hidden")) {
    const newTab = result.find((t) => t.key === "New") || result[0];
    if (newTab) newTab.placement = "primary";
  }

  return result;
};

const normalizeAssignment = (raw = {}) => {
  const strategy = raw.strategy === "unassigned" ? "unassigned" : "round_robin";
  const rules = Array.isArray(raw.rules)
    ? raw.rules
        .map((r, idx) => {
          if (!r || typeof r !== "object") return null;
          const field = VALID_ASSIGN_FIELDS.has(r.field) ? r.field : "service";
          const operator = VALID_ASSIGN_OPS.has(r.operator) ? r.operator : "equals";
          const value = String(r.value || "").trim().slice(0, 80);
          const assignToUserId = String(r.assignToUserId || "").trim().slice(0, 64);
          if (!value || !assignToUserId) return null;
          return {
            id: String(r.id || `rule_${idx}_${value.toLowerCase().replace(/[^a-z0-9]/g, "")}`),
            field,
            operator,
            value,
            assignToUserId,
            enabled: r.enabled !== false,
            order: Number.isFinite(Number(r.order)) ? Number(r.order) : idx,
          };
        })
        .filter(Boolean)
        .slice(0, 50)
    : [];
  rules.sort((a, b) => a.order - b.order);
  rules.forEach((r, i) => {
    r.order = i;
  });
  return { strategy, rules };
};

const normalizeQuickReplies = (list) => {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length && out.length < 50; i += 1) {
    const r = list[i];
    if (!r || typeof r !== "object") continue;
    const shortcut = String(r.shortcut || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 24);
    const body = String(r.body || "").trim().slice(0, 1000);
    if (!shortcut || !body || seen.has(shortcut)) continue;
    seen.add(shortcut);
    out.push({
      id: String(r.id || `qr_${shortcut}`),
      shortcut,
      title: String(r.title || shortcut).trim().slice(0, 50),
      body,
    });
  }
  return out;
};

/**
 * Returns a complete, safe orgConfig merged with SalesBuster defaults.
 */
export const resolveOrgConfig = (orgOrRaw) => {
  const raw =
    orgOrRaw && typeof orgOrRaw === "object" && "orgConfig" in orgOrRaw
      ? orgOrRaw.orgConfig || {}
      : orgOrRaw || {};

  const b = raw.branding || {};
  const l = raw.locale || {};
  const bh = l.businessHours || {};
  const term = raw.terminology || {};
  const crm = raw.crm || {};
  const fu = raw.followups || {};
  const ai = raw.ai || {};
  const comms = raw.comms || {};
  const calls = raw.calls || {};
  const coach = raw.salesCoach || {};
  const notif = raw.notifications || {};

  const currency = String(l.currency || DEFAULT_ORG_CONFIG.locale.currency).toUpperCase();
  const leadStatuses = normalizeLeadStatuses(crm.leadStatuses);
  const leadSources = normalizeSimpleItems(crm.leadSources, DEFAULT_LEAD_SOURCES, {
    hasColor: false,
    minActive: 1,
    max: 60,
  });
  const leadPriorities = normalizeSimpleItems(crm.leadPriorities, DEFAULT_LEAD_PRIORITIES, {
    hasColor: true,
    minActive: 1,
    max: 20,
  });
  const leadTabs = normalizeLeadTabs(crm.leadTabs, leadStatuses);
  const visibleTabKeys = leadTabs.filter((t) => t.placement !== "hidden").map((t) => t.key);
  const defaultLandingTab = visibleTabKeys.includes(crm.defaultLandingTab)
    ? crm.defaultLandingTab
    : visibleTabKeys.includes("New")
      ? "New"
      : visibleTabKeys[0] || "New";

  return {
    branding: {
      primaryColor: HEX_COLOR_RE.test(String(b.primaryColor || ""))
        ? String(b.primaryColor)
        : DEFAULT_ORG_CONFIG.branding.primaryColor,
      logoUrl: String(b.logoUrl || "").trim().slice(0, 500),
      faviconUrl: String(b.faviconUrl || "").trim().slice(0, 500),
      displayName: String(b.displayName || "").trim().slice(0, 80),
    },
    locale: {
      currency,
      currencySymbol:
        String(l.currencySymbol || "").trim() ||
        CURRENCY_SYMBOLS[currency] ||
        DEFAULT_ORG_CONFIG.locale.currencySymbol,
      numberLocale: String(l.numberLocale || DEFAULT_ORG_CONFIG.locale.numberLocale).trim(),
      dateFormat: ["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"].includes(l.dateFormat)
        ? l.dateFormat
        : DEFAULT_ORG_CONFIG.locale.dateFormat,
      timezone: String(l.timezone || DEFAULT_ORG_CONFIG.locale.timezone).trim(),
      businessHours: {
        enabled: Boolean(bh.enabled),
        start: TIME_RE.test(String(bh.start || "")) ? String(bh.start) : DEFAULT_ORG_CONFIG.locale.businessHours.start,
        end: TIME_RE.test(String(bh.end || "")) ? String(bh.end) : DEFAULT_ORG_CONFIG.locale.businessHours.end,
        workingDays: Array.isArray(bh.workingDays)
          ? [...new Set(bh.workingDays.map(Number).filter((d) => d >= 0 && d <= 6))].sort()
          : [...DEFAULT_ORG_CONFIG.locale.businessHours.workingDays],
      },
    },
    terminology: {
      lead: String(term.lead || "").trim().slice(0, 24) || DEFAULT_ORG_CONFIG.terminology.lead,
      leads: String(term.leads || "").trim().slice(0, 24) || DEFAULT_ORG_CONFIG.terminology.leads,
      service: String(term.service || "").trim().slice(0, 24) || DEFAULT_ORG_CONFIG.terminology.service,
      services: String(term.services || "").trim().slice(0, 24) || DEFAULT_ORG_CONFIG.terminology.services,
      converted: String(term.converted || "").trim().slice(0, 24) || DEFAULT_ORG_CONFIG.terminology.converted,
    },
    crm: {
      autoExpiryEnabled:
        typeof crm.autoExpiryEnabled === "boolean"
          ? crm.autoExpiryEnabled
          : DEFAULT_ORG_CONFIG.crm.autoExpiryEnabled,
      autoExpiryHours: clampNumber(crm.autoExpiryHours, 1, 720, DEFAULT_ORG_CONFIG.crm.autoExpiryHours),
      autoExpiryTargetStatus:
        String(crm.autoExpiryTargetStatus || "").trim() || DEFAULT_ORG_CONFIG.crm.autoExpiryTargetStatus,
      defaultLandingTab,
      leadTabs,
      leadStatuses,
      leadSources,
      leadPriorities,
      assignment: normalizeAssignment(crm.assignment),
    },
    followups: {
      types: normalizeSimpleItems(fu.types, DEFAULT_FOLLOWUP_TYPES, {
        hasColor: false,
        minActive: 1,
        max: 30,
      }),
      defaultReminderMins: clampNumber(
        fu.defaultReminderMins,
        0,
        1440,
        DEFAULT_ORG_CONFIG.followups.defaultReminderMins
      ),
    },
    ai: {
      language: String(ai.language || DEFAULT_ORG_CONFIG.ai.language).trim().slice(0, 32),
      pauseDurationHours: clampNumber(ai.pauseDurationHours, 0, 168, DEFAULT_ORG_CONFIG.ai.pauseDurationHours),
      activeHoursEnabled: Boolean(ai.activeHoursEnabled),
      activeHoursStart: TIME_RE.test(String(ai.activeHoursStart || ""))
        ? String(ai.activeHoursStart)
        : DEFAULT_ORG_CONFIG.ai.activeHoursStart,
      activeHoursEnd: TIME_RE.test(String(ai.activeHoursEnd || ""))
        ? String(ai.activeHoursEnd)
        : DEFAULT_ORG_CONFIG.ai.activeHoursEnd,
      handoffKeywords: cleanStringList(ai.handoffKeywords, DEFAULT_ORG_CONFIG.ai.handoffKeywords, {
        lower: true,
        max: 30,
      }),
    },
    comms: {
      optOutKeywords: cleanStringList(comms.optOutKeywords, DEFAULT_ORG_CONFIG.comms.optOutKeywords, {
        upper: true,
        max: 25,
      }),
      quietHoursEnabled: Boolean(comms.quietHoursEnabled),
      quietHoursStart: TIME_RE.test(String(comms.quietHoursStart || ""))
        ? String(comms.quietHoursStart)
        : DEFAULT_ORG_CONFIG.comms.quietHoursStart,
      quietHoursEnd: TIME_RE.test(String(comms.quietHoursEnd || ""))
        ? String(comms.quietHoursEnd)
        : DEFAULT_ORG_CONFIG.comms.quietHoursEnd,
      quickReplies: normalizeQuickReplies(comms.quickReplies),
    },
    calls: {
      minAnalysisSeconds: clampNumber(calls.minAnalysisSeconds, 0, 600, DEFAULT_ORG_CONFIG.calls.minAnalysisSeconds),
      autoCreateLeadFromUnknown:
        typeof calls.autoCreateLeadFromUnknown === "boolean"
          ? calls.autoCreateLeadFromUnknown
          : DEFAULT_ORG_CONFIG.calls.autoCreateLeadFromUnknown,
      excludedNumbers: cleanStringList(calls.excludedNumbers, DEFAULT_ORG_CONFIG.calls.excludedNumbers, {
        max: 100,
      }),
    },
    salesCoach: {
      passingScore: clampNumber(coach.passingScore, 1, 100, DEFAULT_ORG_CONFIG.salesCoach.passingScore),
      autoInsightEnabled:
        typeof coach.autoInsightEnabled === "boolean"
          ? coach.autoInsightEnabled
          : DEFAULT_ORG_CONFIG.salesCoach.autoInsightEnabled,
      insightCadenceDays: clampNumber(coach.insightCadenceDays, 1, 60, DEFAULT_ORG_CONFIG.salesCoach.insightCadenceDays),
    },
    notifications: {
      walletAlertEnabled: Boolean(notif.walletAlertEnabled),
      walletAlertThresholdInr: clampNumber(
        notif.walletAlertThresholdInr,
        0,
        100000,
        DEFAULT_ORG_CONFIG.notifications.walletAlertThresholdInr
      ),
    },
  };
};

/**
 * Merges a partial patch onto existing orgConfig and returns a sanitized full object.
 */
export const mergeOrgConfigPatch = (existingRaw = {}, patch = {}) => {
  const current = resolveOrgConfig(existingRaw);
  if (!patch || typeof patch !== "object") return current;

  const merged = {
    branding: { ...current.branding, ...(patch.branding || {}) },
    locale: {
      ...current.locale,
      ...(patch.locale || {}),
      businessHours: {
        ...current.locale.businessHours,
        ...(patch.locale?.businessHours || {}),
      },
    },
    terminology: { ...current.terminology, ...(patch.terminology || {}) },
    crm: {
      ...current.crm,
      ...(patch.crm || {}),
      assignment: {
        ...current.crm.assignment,
        ...(patch.crm?.assignment || {}),
      },
    },
    followups: { ...current.followups, ...(patch.followups || {}) },
    ai: { ...current.ai, ...(patch.ai || {}) },
    comms: { ...current.comms, ...(patch.comms || {}) },
    calls: { ...current.calls, ...(patch.calls || {}) },
    salesCoach: { ...current.salesCoach, ...(patch.salesCoach || {}) },
    notifications: { ...current.notifications, ...(patch.notifications || {}) },
  };

  return resolveOrgConfig(merged);
};
