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

const normalizeLeadTabs = (tabs, fallbackTabs = DEFAULT_LEAD_TABS) => {
  if (!Array.isArray(tabs) || tabs.length === 0) {
    return fallbackTabs.map((t) => ({ ...t }));
  }

  const byKey = new Map();
  for (const t of DEFAULT_LEAD_TABS) {
    byKey.set(t.key, { ...t });
  }

  const result = [];
  const used = new Set();
  tabs.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") return;
    const key = String(raw.key || "").trim();
    if (!key || !KNOWN_TAB_KEYS.has(key) || used.has(key)) return;
    const def = byKey.get(key);
    used.add(key);
    const placement = VALID_PLACEMENTS.has(raw.placement) ? raw.placement : def.placement;
    const color = HEX_COLOR_RE.test(String(raw.color || "")) ? String(raw.color) : def.color;
    result.push({
      key,
      label: String(raw.label || "").trim().slice(0, 40) || def.label,
      placement,
      order: Number.isFinite(Number(raw.order)) ? Number(raw.order) : idx,
      icon: String(raw.icon || def.icon).trim().slice(0, 40),
      color,
      system: true,
    });
  });

  // Always retain missing system tabs so upgrades never drop tabs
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
  const hasVisible = result.some((t) => t.placement !== "hidden");
  if (!hasVisible) {
    const newTab = result.find((t) => t.key === "New") || result[0];
    if (newTab) newTab.placement = "primary";
  }

  return result;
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
  const ai = raw.ai || {};
  const comms = raw.comms || {};
  const calls = raw.calls || {};
  const coach = raw.salesCoach || {};
  const notif = raw.notifications || {};

  const currency = String(l.currency || DEFAULT_ORG_CONFIG.locale.currency).toUpperCase();
  const leadTabs = normalizeLeadTabs(crm.leadTabs, DEFAULT_LEAD_TABS);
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
    crm: { ...current.crm, ...(patch.crm || {}) },
    ai: { ...current.ai, ...(patch.ai || {}) },
    comms: { ...current.comms, ...(patch.comms || {}) },
    calls: { ...current.calls, ...(patch.calls || {}) },
    salesCoach: { ...current.salesCoach, ...(patch.salesCoach || {}) },
    notifications: { ...current.notifications, ...(patch.notifications || {}) },
  };

  return resolveOrgConfig(merged);
};
