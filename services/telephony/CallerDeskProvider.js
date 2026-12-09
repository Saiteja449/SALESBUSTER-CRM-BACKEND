import BaseTelephonyProvider from "./BaseTelephonyProvider.js";

function normalizeCallerDeskPhone(phone = "") {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length > 10 && digits.startsWith("91")) return digits.slice(-10);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function parseCallerDeskDate(raw) {
  if (!raw) return new Date();
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? new Date() : raw;
  }
  const s = String(raw).trim();
  if (!s || s === "0000-00-00 00:00:00") return new Date();
  const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s)
    ? `${s.replace(/\s+/, "T")}+05:30`
    : s;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function mapCallerDeskStatus(rawStatus = "") {
  const s = String(rawStatus || "").toLowerCase().trim();
  if (["answer", "answered", "completed", "connected", "success"].includes(s)) {
    return "connected";
  }
  if (
    ["busy", "no answer", "no-answer", "noanswer", "missed", "unanswered", "not connected"].includes(s)
  ) {
    return "missed";
  }
  if (["failed", "cancel", "canceled", "cancelled", "cancel-agent", "rejected"].includes(s)) {
    return "not-connected";
  }
  return "missed";
}

export class CallerDeskProvider extends BaseTelephonyProvider {
  constructor(config = {}) {
    super("callerdesk");
    this.baseUrl = (
      config.callerdeskBaseUrl ||
      process.env.CALLERDESK_BASE_URL ||
      "https://app.callerdesk.io/api"
    )
      .trim()
      .replace(/\/$/, "");
    this.authcode = (
      config.callerdeskAuthcode ||
      process.env.CALLERDESK_AUTHCODE ||
      ""
    ).trim();
    this.apiKey = (
      config.callerdeskApiKey ||
      process.env.CALLERDESK_API_KEY ||
      ""
    ).trim();
  }

  isConfigured() {
    return Boolean(this.authcode);
  }

  /**
   * Two-legged Click-to-Call via CallerDesk API (click_to_call_v2):
   * Dials calling_party_a (Executive) first, then bridges calling_party_b (Customer)
   * using deskphone (Organization's CallerDesk virtual number) as Caller ID.
   */
  async initiateClickToCall({
    fromExecutivePhone,
    toCustomerPhone,
    virtualNumber,
    customField = "",
  }) {
    if (!this.isConfigured()) {
      throw new Error("CallerDesk Authcode is not configured.");
    }

    const partyA = normalizeCallerDeskPhone(fromExecutivePhone);
    const partyB = normalizeCallerDeskPhone(toCustomerPhone);
    const deskphone = String(virtualNumber || "").trim();

    if (!partyA || !partyB || !deskphone) {
      throw new Error("Executive phone, customer phone, and CallerDesk virtual number are required.");
    }

    const params = new URLSearchParams({
      calling_party_a: partyA,
      calling_party_b: partyB,
      deskphone,
      call_from_did: "1",
      authcode: this.authcode,
    });

    if (customField) {
      params.set("custom_field", String(customField).slice(0, 250));
    }

    const endpoint = `${this.baseUrl}/click_to_call_v2?${params.toString()}`;
    const res = await fetch(endpoint, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    const rawText = await res.text().catch(() => "");
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = { rawText };
    }

    console.log(
      `[CallerDeskProvider] click_to_call_v2 partyA=${partyA} partyB=${partyB} deskphone=${deskphone} http=${res.status}`,
      data
    );

    const apiType = String(data?.type || data?.status || "").toLowerCase();
    if (
      !res.ok ||
      apiType === "error" ||
      apiType === "fail" ||
      apiType === "failed" ||
      data?.status === false ||
      data?.status === 0
    ) {
      throw new Error(
        data?.message ||
          data?.error ||
          (typeof data?.rawText === "string" && data.rawText.slice(0, 160)) ||
          `CallerDesk API error (${res.status})`
      );
    }

    const providerCallId = String(
      data?.CallSid ||
        data?.call_id ||
        data?.uniqueid ||
        data?.campid ||
        data?.id ||
        `cd_${Date.now()}`
    ).trim();

    return {
      provider: "callerdesk",
      providerCallId,
      status: String(data?.message || data?.status || "queued"),
      raw: data,
    };
  }

  /**
   * Fetches recent call logs (CDRs) from CallerDesk call_list_v2 API
   */
  async fetchRecentCalls({ pageSize = 25 } = {}) {
    if (!this.isConfigured()) return [];

    const endpoints = [
      `${this.baseUrl}/call_list_v2?authcode=${encodeURIComponent(this.authcode)}`,
      `${this.baseUrl}/call_report?authcode=${encodeURIComponent(this.authcode)}&limit=${pageSize}`,
      `${this.baseUrl}/getcallreport_v2?authcode=${encodeURIComponent(this.authcode)}&limit=${pageSize}`,
    ];

    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, { headers: { Accept: "application/json" } });
        if (!res.ok) continue;
        const data = await res.json().catch(() => ({}));
        const rows = Array.isArray(data?.result)
          ? data.result
          : Array.isArray(data?.data)
          ? data.data
          : Array.isArray(data?.calls)
          ? data.calls
          : [];
        if (!rows.length) continue;

        return rows.slice(0, pageSize).map((c) => ({
          ...this.parseStatusWebhook(c),
          rawCallerDesk: c,
        }));
      } catch (err) {
        console.warn("[CallerDeskProvider] fetchRecentCalls error:", err?.message);
      }
    }

    return [];
  }

  /**
   * Fetches CallerDesk members/agents list
   */
  async fetchMembers() {
    if (!this.isConfigured()) return [];
    const endpoints = [
      `${this.baseUrl}/getmemberlist_v2?authcode=${encodeURIComponent(this.authcode)}`,
      `${this.baseUrl}/get_member_list?authcode=${encodeURIComponent(this.authcode)}`,
      `${this.baseUrl}/member_list?authcode=${encodeURIComponent(this.authcode)}`,
    ];

    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, { headers: { Accept: "application/json" } });
        if (!res.ok) continue;
        const data = await res.json().catch(() => ({}));
        const rows = Array.isArray(data?.result)
          ? data.result
          : Array.isArray(data?.data)
          ? data.data
          : Array.isArray(data?.members)
          ? data.members
          : [];
        if (!rows.length) continue;

        return rows.map((m) => ({
          id: String(m.member_id || m.id || "").trim(),
          name: String(m.member_name || m.name || "").trim(),
          phone: String(m.member_num || m.mobile || m.phone || "").trim(),
          email: String(m.member_email || m.email || "").trim(),
          status: String(m.status || "active").trim(),
        }));
      } catch (err) {
        console.warn("[CallerDeskProvider] fetchMembers error:", err?.message);
      }
    }
    return [];
  }

  /**
   * Fetches CallerDesk call groups (used in IVR Journey routing)
   */
  async fetchCallGroups() {
    if (!this.isConfigured()) return [];
    const endpoints = [
      `${this.baseUrl}/getcallgroup_v2?authcode=${encodeURIComponent(this.authcode)}`,
      `${this.baseUrl}/getgroup_v2?authcode=${encodeURIComponent(this.authcode)}`,
      `${this.baseUrl}/callgroup_list?authcode=${encodeURIComponent(this.authcode)}`,
      `${this.baseUrl}/get_callgroup_list?authcode=${encodeURIComponent(this.authcode)}`,
    ];

    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, { headers: { Accept: "application/json" } });
        if (!res.ok) continue;
        const data = await res.json().catch(() => ({}));
        const rows = Array.isArray(data?.result)
          ? data.result
          : Array.isArray(data?.data)
          ? data.data
          : Array.isArray(data?.groups)
          ? data.groups
          : [];
        if (!rows.length) continue;

        return rows.map((g) => ({
          id: String(g.group_id || g.id || "").trim(),
          name: String(g.group_name || g.name || "").trim(),
          members: Array.isArray(g.members) ? g.members : [],
        }));
      } catch (err) {
        console.warn("[CallerDeskProvider] fetchCallGroups error:", err?.message);
      }
    }
    return [];
  }

  /**
   * Adds a member/agent to CallerDesk (addmember_v2)
   */
  async addMember({ name, phone, email = "" }) {
    if (!this.isConfigured()) return { skipped: true, reason: "CallerDesk Authcode not configured" };
    const cleanPhone = normalizeCallerDeskPhone(phone);
    if (!name || !cleanPhone) {
      throw new Error("Member name and 10-digit phone number are required.");
    }

    const params = new URLSearchParams({
      authcode: this.authcode,
      member_name: String(name).trim(),
      member_num: `0${cleanPhone}`,
    });
    if (email) params.set("member_email", String(email).trim());

    const endpoints = [
      `${this.baseUrl}/addmember_v2?${params.toString()}`,
      `${this.baseUrl}/add_member?${params.toString()}`,
    ];

    let lastError = "Failed to add member in CallerDesk";
    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, { headers: { Accept: "application/json" } });
        const data = await res.json().catch(() => ({}));
        const apiType = String(data?.type || data?.status || "").toLowerCase();
        if (res.ok && apiType !== "error" && data?.status !== false) {
          return { success: true, raw: data };
        }
        lastError = data?.message || data?.error || `CallerDesk error (${res.status})`;
      } catch (err) {
        lastError = err?.message || lastError;
      }
    }

    return { success: false, warning: lastError };
  }

  /**
   * Parses CallerDesk Live Call / Inbound IVR webhook
   */
  parseInboundWebhook(payload = {}, query = {}) {
    const src = { ...query, ...payload };
    return {
      provider: "callerdesk",
      providerCallId: String(src.CallSid || src.call_id || src.uniqueid || "").trim(),
      fromNumber: String(src.SourceNumber || src.CallFrom || src.From || src.caller || "").trim(),
      virtualNumber: String(
        src.DestinationNumber || src.deskphone || src.CallTo || src.To || ""
      ).trim(),
      digits: String(src.digits || src.Digits || src.dtmf || "").replace(/["']/g, "").trim(),
      direction: String(src.Direction || src.direction || "incoming").toLowerCase(),
      customField: String(src.CustomField || src.custom_field || "").trim(),
      raw: src,
    };
  }

  /**
   * Parses CallerDesk Call Report webhook or call_list_v2 item
   */
  parseStatusWebhook(payload = {}, query = {}) {
    const src = { ...query, ...payload };
    const directionRaw = String(
      src.Flow_type || src.Direction || src.direction || src.CallType || "IVR"
    ).toLowerCase();
    const mappedStatus = mapCallerDeskStatus(
      src.callstatus || src.Status || src.status || src.CallStatus
    );
    const isOutbound =
      directionRaw.includes("obd") ||
      directionRaw.includes("out") ||
      directionRaw.includes("click");

    const callType =
      mappedStatus === "missed" && !isOutbound
        ? "missed"
        : isOutbound
        ? "outgoing"
        : "incoming";

    const cleanMemberNum =
      src.member_num && String(src.member_num).trim() !== "0"
        ? String(src.member_num).trim()
        : "";
    const cleanCallerNum = src.caller_num ? String(src.caller_num).trim() : "";

    // In call_list_v2, caller_num is always the customer and member_num is the agent
    const fromNumber = cleanCallerNum
      ? isOutbound
        ? cleanMemberNum
        : cleanCallerNum
      : String(src.SourceNumber || src.CallFrom || src.From || "").trim();

    const toNumber = cleanCallerNum
      ? isOutbound
        ? cleanCallerNum
        : String(src.deskphone || "").trim()
      : String(src.DestinationNumber || src.CallTo || src.To || "").trim();

    const dialWhomNumber = cleanMemberNum || String(src.DialWhomNumber || src.agent_number || "").trim();

    const durationRaw =
      src.talk_duration ??
      src.TalkDuration ??
      src.CallDuration ??
      src.total_duration ??
      src.ConversationDuration ??
      src.Duration ??
      "0";

    const recUrl =
      src.file ||
      src.CallRecordingUrl ||
      src.RecordingUrl ||
      src.recording_url ||
      src.recording ||
      "";

    const rawDigits = String(
      src.key_pressed || src.digits || src.Digits || src.dtmf || ""
    )
      .replace(/["']/g, "")
      .trim();

    const rawStartTime = src.startdatetime || src.StartTime || src.call_date;

    return {
      provider: "callerdesk",
      providerCallId: String(
        src.sid_id || src.CallSid || src.call_id || src.uniqueid || src.id || ""
      ).trim(),
      fromNumber,
      toNumber,
      dialWhomNumber,
      virtualNumber: String(
        src.deskphone || src.DestinationNumber || src.CallTo || src.CallerId || ""
      ).trim(),
      callType,
      callStatus: mappedStatus,
      duration: parseInt(durationRaw, 10) || 0,
      recordingUrl: recUrl ? String(recUrl).trim() : null,
      digits: rawDigits === "--" ? "" : rawDigits,
      customField: String(src.CustomField || src.custom_field || "").trim(),
      calledAt: parseCallerDeskDate(rawStartTime),
      raw: src,
    };
  }

  /**
   * Formats CallerDesk-compatible routing JSON response
   */
  buildPassthruResponse({
    action = "connect",
    targetPhones = [],
    greetingText = "",
    digitsSelected = "",
    routedToBackup = false,
    meta = {},
  }) {
    return {
      status: action === "reject" ? 404 : 200,
      provider: "callerdesk",
      action,
      destination: targetPhones[0] || "",
      destination_numbers: targetPhones,
      greeting: greetingText || undefined,
      digits: digitsSelected || undefined,
      routedToBackup,
      ...meta,
    };
  }
}

export default CallerDeskProvider;
