import BaseTelephonyProvider from "./BaseTelephonyProvider.js";

function normalizeCallerDeskPhone(phone = "") {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length > 10 && digits.startsWith("91")) return digits.slice(-10);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function mapCallerDeskStatus(rawStatus = "") {
  const s = String(rawStatus || "").toLowerCase().trim();
  if (["answer", "answered", "completed", "connected", "success"].includes(s)) {
    return "connected";
  }
  if (["busy", "no answer", "no-answer", "noanswer", "missed", "unanswered"].includes(s)) {
    return "missed";
  }
  if (["failed", "cancel", "canceled", "cancelled", "rejected"].includes(s)) {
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

    const data = await res.json().catch(() => ({}));
    const apiType = String(data?.type || data?.status || "").toLowerCase();
    if (!res.ok || apiType === "error" || data?.status === false) {
      throw new Error(data?.message || data?.error || `CallerDesk API error (${res.status})`);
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
   * Fetches recent call logs (CDRs) from CallerDesk API when supported by the account
   */
  async fetchRecentCalls({ pageSize = 25 } = {}) {
    if (!this.isConfigured()) return [];

    const endpoints = [
      `${this.baseUrl}/call_report?authcode=${encodeURIComponent(this.authcode)}&limit=${pageSize}`,
      `${this.baseUrl}/getcallreport_v2?authcode=${encodeURIComponent(this.authcode)}&limit=${pageSize}`,
    ];

    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, { headers: { Accept: "application/json" } });
        if (!res.ok) continue;
        const data = await res.json().catch(() => ({}));
        const rows = Array.isArray(data?.data)
          ? data.data
          : Array.isArray(data?.calls)
          ? data.calls
          : Array.isArray(data?.result)
          ? data.result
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
   * Parses CallerDesk Call Report webhook (JSON POST or query params)
   */
  parseStatusWebhook(payload = {}, query = {}) {
    const src = { ...query, ...payload };
    const directionRaw = String(src.Direction || src.direction || src.CallType || "IVR").toLowerCase();
    const mappedStatus = mapCallerDeskStatus(src.Status || src.status || src.CallStatus);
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

    const durationRaw =
      src.TalkDuration ??
      src.CallDuration ??
      src.ConversationDuration ??
      src.Duration ??
      "0";

    const recUrl =
      src.CallRecordingUrl ||
      src.RecordingUrl ||
      src.recording_url ||
      src.recording ||
      "";

    return {
      provider: "callerdesk",
      providerCallId: String(src.CallSid || src.call_id || src.uniqueid || "").trim(),
      fromNumber: String(src.SourceNumber || src.CallFrom || src.From || "").trim(),
      toNumber: String(src.DestinationNumber || src.CallTo || src.To || "").trim(),
      dialWhomNumber: String(src.DialWhomNumber || src.agent_number || "").trim(),
      virtualNumber: String(
        src.DestinationNumber || src.deskphone || src.CallTo || src.CallerId || ""
      ).trim(),
      callType,
      callStatus: mappedStatus,
      duration: parseInt(durationRaw, 10) || 0,
      recordingUrl: recUrl ? String(recUrl).trim() : null,
      digits: String(src.digits || src.Digits || src.dtmf || "").replace(/["']/g, "").trim(),
      customField: String(src.CustomField || src.custom_field || "").trim(),
      calledAt: src.StartTime ? new Date(src.StartTime) : new Date(),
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
