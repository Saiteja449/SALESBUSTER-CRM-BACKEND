import BaseTelephonyProvider from "./BaseTelephonyProvider.js";

function normalizeIndianPhone(phone = "") {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.length === 10) return `0${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `0${digits.slice(2)}`;
  return String(phone).trim();
}

function mapExotelStatus(rawStatus = "") {
  const s = String(rawStatus || "").toLowerCase().trim();
  if (s === "completed" || s === "answered") return "connected";
  if (s === "busy" || s === "no-answer" || s === "noanswer") return "missed";
  if (s === "failed" || s === "canceled" || s === "cancelled") return "not-connected";
  return "missed";
}

export class ExotelProvider extends BaseTelephonyProvider {
  constructor(config = {}) {
    super("exotel");
    this.subdomain = (config.exotelSubdomain || process.env.EXOTEL_SUBDOMAIN || "api.exotel.com").trim();
    this.accountSid = (config.exotelAccountSid || process.env.EXOTEL_ACCOUNT_SID || "").trim();
    this.apiKey = (config.exotelApiKey || process.env.EXOTEL_API_KEY || "").trim();
    this.apiToken = (config.exotelApiToken || process.env.EXOTEL_API_TOKEN || "").trim();
  }

  isConfigured() {
    return Boolean(this.accountSid && this.apiKey && this.apiToken);
  }

  getAuthHeader() {
    const token = Buffer.from(`${this.apiKey}:${this.apiToken}`).toString("base64");
    return `Basic ${token}`;
  }

  /**
   * Two-legged Click-to-Call with number masking:
   * Exotel dials From (Executive) first, then bridges To (Customer),
   * displaying CallerId (Organization's Exophone virtual number) to both parties.
   */
  async initiateClickToCall({
    fromExecutivePhone,
    toCustomerPhone,
    virtualNumber,
    statusCallbackUrl,
    customField = "",
    record = true,
  }) {
    if (!this.isConfigured()) {
      throw new Error("Exotel credentials (Account SID, API Key, API Token) are not configured.");
    }

    const from = normalizeIndianPhone(fromExecutivePhone);
    const to = normalizeIndianPhone(toCustomerPhone);
    const callerId = String(virtualNumber || "").trim();

    if (!from || !to || !callerId) {
      throw new Error("Executive phone, customer phone, and virtual number are required for Click-to-Call.");
    }

    const body = new URLSearchParams({
      From: from,
      To: to,
      CallerId: callerId,
      CallType: "trans",
      Record: record ? "true" : "false",
    });

    if (statusCallbackUrl) {
      body.set("StatusCallback", statusCallbackUrl);
    }
    if (customField) {
      body.set("CustomField", String(customField).slice(0, 250));
    }

    const hosts = [this.subdomain];
    if (this.subdomain === "api.exotel.com") hosts.push("api.in.exotel.com");
    else if (this.subdomain === "api.in.exotel.com") hosts.push("api.exotel.com");

    let lastError = "Exotel API error";
    for (const host of hosts) {
      const endpoint = `https://${host}/v1/Accounts/${encodeURIComponent(this.accountSid)}/Calls/connect.json`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: this.getAuthHeader(),
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: body.toString(),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const call = data?.Call || data;
        return {
          provider: "exotel",
          providerCallId: call?.Sid || call?.CallSid || "",
          status: call?.Status || "queued",
          raw: data,
        };
      }

      lastError = data?.RestException?.Message || data?.message || `Exotel API error (${res.status})`;
      console.warn(`[ExotelProvider] initiateClickToCall failed on ${host}:`, lastError);
      if (res.status !== 401 && res.status !== 404) {
        break;
      }
    }

    throw new Error(lastError);
  }

  /**
   * Fetches recent call logs (CDRs) directly from Exotel REST API
   */
  async fetchRecentCalls({ pageSize = 25 } = {}) {
    if (!this.isConfigured()) return [];
    const candidates = [this.subdomain];
    if (this.subdomain === "api.exotel.com") candidates.push("api.in.exotel.com");
    else if (this.subdomain === "api.in.exotel.com") candidates.push("api.exotel.com");

    for (const host of candidates) {
      try {
        const endpoint = `https://${host}/v1/Accounts/${encodeURIComponent(this.accountSid)}/Calls.json?PageSize=${pageSize}`;
        const res = await fetch(endpoint, {
          headers: {
            Authorization: this.getAuthHeader(),
            Accept: "application/json",
          },
        });
        if (!res.ok) {
          console.warn(`[ExotelProvider] fetchRecentCalls HTTP ${res.status} from ${host}`);
          continue;
        }
        const data = await res.json().catch(() => ({}));
        const calls = Array.isArray(data?.Calls) ? data.Calls : [];
        return calls.map((item) => {
          const c = item?.Call || item;
          const virtualNum = c.PhoneNumber || c.PhoneNumberSid || c.CallerId || "";
          const toNum = c.To || c.CallTo || "";
          const dialWhom = toNum && virtualNum && toNum !== virtualNum ? toNum : "";
          return {
            ...this.parseStatusWebhook({
              CallSid: c.Sid || c.CallSid,
              CallFrom: c.From || c.CallFrom,
              CallTo: virtualNum || toNum,
              DialWhomNumber: dialWhom,
              CallerId: virtualNum,
              Direction: c.Direction,
              Status: c.Status,
              ConversationDuration: c.Duration ?? c.ConversationDuration,
              RecordingUrl: c.RecordingUrl || (Array.isArray(c.Recordings) ? c.Recordings[0]?.Url : "") || "",
              StartTime: c.StartTime || c.DateCreated,
            }),
            rawExotel: c,
          };
        });
      } catch (err) {
        console.warn(`[ExotelProvider] fetchRecentCalls error on ${host}:`, err?.message);
      }
    }
    return [];
  }

  /**
   * Parses Exotel Passthru / Inbound call webhook (GET query or POST body)
   */
  parseInboundWebhook(payload = {}, query = {}) {
    const src = { ...query, ...payload };
    return {
      provider: "exotel",
      providerCallId: String(src.CallSid || src.CallUUID || "").trim(),
      fromNumber: String(src.CallFrom || src.From || "").trim(),
      virtualNumber: String(src.CallTo || src.To || "").trim(),
      digits: String(src.digits || src.Digits || "").replace(/["']/g, "").trim(),
      direction: String(src.Direction || "incoming").toLowerCase(),
      customField: String(src.CustomField || "").trim(),
      raw: src,
    };
  }

  /**
   * Parses Exotel StatusCallback / CDR webhook
   */
  parseStatusWebhook(payload = {}, query = {}) {
    const src = { ...query, ...payload };
    const directionRaw = String(src.Direction || src.CallType || "incoming").toLowerCase();
    const mappedStatus = mapExotelStatus(src.Status || src.CallStatus);
    const callType =
      mappedStatus === "missed" && !directionRaw.includes("out")
        ? "missed"
        : directionRaw.includes("out")
        ? "outgoing"
        : "incoming";

    return {
      provider: "exotel",
      providerCallId: String(src.CallSid || src.CallUUID || "").trim(),
      fromNumber: String(src.CallFrom || src.From || "").trim(),
      toNumber: String(src.CallTo || src.To || "").trim(),
      dialWhomNumber: String(src.DialWhomNumber || "").trim(),
      virtualNumber: String(src.CallTo || src.CallerId || "").trim(),
      callType,
      callStatus: mappedStatus,
      duration: parseInt(src.ConversationDuration || src.DialCallDuration || src.Duration || "0", 10) || 0,
      recordingUrl: (src.RecordingUrl || src.PreSignedRecordingUrl)
        ? String(src.RecordingUrl || src.PreSignedRecordingUrl).trim()
        : null,
      digits: String(src.digits || src.Digits || "").replace(/["']/g, "").trim(),
      customField: String(src.CustomField || "").trim(),
      calledAt: src.StartTime ? new Date(src.StartTime) : new Date(),
      raw: src,
    };
  }

  /**
   * Formats Exotel-compatible JSON routing response for Passthru / Connect applets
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
      provider: "exotel",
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

export default ExotelProvider;
