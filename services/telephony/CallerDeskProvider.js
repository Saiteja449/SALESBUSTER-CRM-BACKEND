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
   * Fetches recent call logs (CDRs) from CallerDesk call_list_v2 API (POST primary, GET fallback)
   */
  async fetchRecentCalls({ pageSize = 25 } = {}) {
    if (!this.isConfigured()) return [];

    try {
      const { ok, data } = await this.postForm("call_list_v2");
      const rows = ok && Array.isArray(data?.result) ? data.result : [];
      if (rows.length) {
        return rows.slice(0, pageSize).map((c) => ({
          ...this.parseStatusWebhook(c),
          rawCallerDesk: c,
        }));
      }
    } catch (err) {
      console.warn("[CallerDeskProvider] POST call_list_v2 error:", err?.message);
    }

    const endpoints = [
      `${this.baseUrl}/call_list_v2?authcode=${encodeURIComponent(this.authcode)}`,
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
   * Internal helper for CallerDesk POST FormData endpoints
   */
  async postForm(path, fields = {}) {
    const form = new FormData();
    form.append("authcode", this.authcode);
    for (const [k, v] of Object.entries(fields)) {
      if (v !== undefined && v !== null && String(v) !== "") {
        form.append(k, String(v));
      }
    }
    const res = await fetch(`${this.baseUrl}/${path.replace(/^\//, "")}`, {
      method: "POST",
      headers: { Accept: "application/json" },
      body: form,
    });
    const rawText = await res.text().catch(() => "");
    let data = {};
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      data = { rawText };
    }
    const apiType = String(data?.type || data?.status || "").toLowerCase();
    const ok =
      res.ok &&
      apiType !== "error" &&
      apiType !== "fail" &&
      data?.status !== false &&
      data?.status !== 0;
    return { ok, status: res.status, data };
  }

  /**
   * Fetches CallerDesk virtual numbers (did_id / deskphone_id) via POST /getdeskphone_v2
   */
  async fetchDeskphones() {
    if (!this.isConfigured()) return [];
    try {
      const { ok, data } = await this.postForm("getdeskphone_v2");
      if (!ok) return [];
      const rows = Array.isArray(data?.getdeskphone)
        ? data.getdeskphone
        : Array.isArray(data?.result)
        ? data.result
        : Array.isArray(data?.data)
        ? data.data
        : [];
      return rows.map((d) => ({
        didId: String(d.did_id || d.deskphone_id || d.id || "").trim(),
        number: String(d.did_num || d.deskphone || d.number || "").trim(),
        raw: d,
      }));
    } catch (err) {
      console.warn("[CallerDeskProvider] fetchDeskphones error:", err?.message);
      return [];
    }
  }

  /**
   * Fetches CallerDesk members/agents list via POST /getmemberlist_V2
   */
  async fetchMembers() {
    if (!this.isConfigured()) return [];
    try {
      const { ok, data } = await this.postForm("getmemberlist_V2");
      if (!ok) return [];
      const rows = Array.isArray(data?.getmember)
        ? data.getmember
        : Array.isArray(data?.result)
        ? data.result
        : Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.members)
        ? data.members
        : [];
      return rows.map((m) => ({
        id: String(m.member_id || m.id || "").trim(),
        name: String(m.member_name || m.name || "").trim(),
        phone: String(m.member_num || m.mobile || m.phone || "").trim(),
        email: String(m.member_email || m.email || "").trim(),
        status: String(m.status || m.active || "active").trim(),
      }));
    } catch (err) {
      console.warn("[CallerDeskProvider] fetchMembers error:", err?.message);
      return [];
    }
  }

  /**
   * Fetches CallerDesk call groups via POST /getgrouplist_v2
   */
  async fetchCallGroups() {
    if (!this.isConfigured()) return [];
    try {
      const { ok, data } = await this.postForm("getgrouplist_v2");
      if (!ok) return [];
      const rows = Array.isArray(data?.grouplist)
        ? data.grouplist
        : Array.isArray(data?.result)
        ? data.result
        : Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.groups)
        ? data.groups
        : [];
      return rows.map((g) => ({
        id: String(g.group_id || g.id || "").trim(),
        name: String(g.group_name || g.name || "").trim(),
        memberCount: Number(g.groupmember_count ?? 0),
        deskphoneId: String(g.deskphone_id || "").trim(),
        members: Array.isArray(g.members) ? g.members : [],
      }));
    } catch (err) {
      console.warn("[CallerDeskProvider] fetchCallGroups error:", err?.message);
      return [];
    }
  }

  /**
   * Fetches member details for a specific CallerDesk Call Group via POST /getgroupbyid_v2
   */
  async fetchCallGroupById(groupId) {
    if (!this.isConfigured() || !groupId) return [];
    try {
      const { ok, data } = await this.postForm("getgroupbyid_v2", { group_id: String(groupId).trim() });
      if (!ok) return [];
      const rows = Array.isArray(data?.result)
        ? data.result
        : Array.isArray(data?.group_member)
        ? data.group_member
        : Array.isArray(data?.members)
        ? data.members
        : Array.isArray(data?.data)
        ? data.data
        : [];
      return rows;
    } catch {
      return [];
    }
  }

  /**
   * Adds a member/agent to CallerDesk via POST /addmember_v2
   */
  async addMember({ name, phone, email = "" }) {
    if (!this.isConfigured()) return { skipped: true, reason: "CallerDesk Authcode not configured" };
    const cleanPhone = normalizeCallerDeskPhone(phone);
    if (!name || !cleanPhone) {
      throw new Error("Member name and 10-digit phone number are required.");
    }

    try {
      const { ok, status, data } = await this.postForm("addmember_v2", {
        member_name: String(name).trim(),
        member_num: cleanPhone,
        access: "2",
        active: "1",
        ...(email ? { member_email: String(email).trim() } : {}),
      });
      console.log(`[CallerDeskProvider] addmember_v2 phone=${cleanPhone} http=${status}`, data);
      if (ok) {
        return { success: true, memberId: String(data?.member_id || data?.id || ""), raw: data };
      }
      return {
        success: false,
        warning: data?.message || data?.error || `CallerDesk error (${status})`,
      };
    } catch (err) {
      return { success: false, warning: err?.message || "Failed to add member in CallerDesk" };
    }
  }

  async resolveCallerDeskMemberIds(memberPhones = []) {
    const wanted10 = new Set(
      (memberPhones || []).map((p) => normalizeCallerDeskPhone(p)).filter((p) => p.length === 10)
    );
    if (!wanted10.size) return [];
    const cdMembers = await this.fetchMembers();
    const ids = [];
    for (const m of cdMembers) {
      const m10 = normalizeCallerDeskPhone(m.phone);
      if (m10 && wanted10.has(m10) && m.id) ids.push(m.id);
    }
    return ids;
  }

  /**
   * Creates a Call Group in CallerDesk via POST /createcallgroup
   */
  async createCallGroup({ groupName, virtualNumber = "", memberPhones = [], ownerName = "" }) {
    if (!this.isConfigured()) return { skipped: true, reason: "CallerDesk Authcode not configured" };
    try {
      const deskphones = await this.fetchDeskphones();
      const v10 = normalizeCallerDeskPhone(virtualNumber);
      const matchedDid =
        deskphones.find((d) => normalizeCallerDeskPhone(d.number) === v10) || deskphones[0];
      if (!matchedDid?.didId) {
        return { success: false, warning: "No matching CallerDesk deskphone_id found via getdeskphone_v2" };
      }

      const memberIds = await this.resolveCallerDeskMemberIds(memberPhones);
      const { ok, status, data } = await this.postForm("createcallgroup", {
        group_name: String(groupName).trim(),
        deskphone_id: matchedDid.didId,
        ...(memberIds.length ? { member_id: memberIds.join(",") } : {}),
        ...(ownerName ? { group_owner_name: String(ownerName).trim() } : {}),
      });
      console.log(`[CallerDeskProvider] createcallgroup name=${groupName} http=${status}`, data);
      if (ok) {
        return {
          success: true,
          groupId: String(data?.group_id || data?.id || data?.result?.group_id || ""),
          raw: data,
        };
      }
      return {
        success: false,
        warning: data?.message || data?.error || `CallerDesk createcallgroup error (${status})`,
      };
    } catch (err) {
      return { success: false, warning: err?.message || "Failed to create Call Group in CallerDesk" };
    }
  }

  /**
   * Updates a Call Group in CallerDesk via POST /updategroup_v2
   */
  async updateCallGroup({ groupId, groupName, memberPhones = [] }) {
    if (!this.isConfigured() || !groupId) {
      return { skipped: true, reason: "CallerDesk group_id or Authcode missing" };
    }
    try {
      const memberIds = await this.resolveCallerDeskMemberIds(memberPhones);
      const { ok, status, data } = await this.postForm("updategroup_v2", {
        group_id: String(groupId).trim(),
        group_name: String(groupName).trim(),
        ...(memberIds.length ? { member_id: memberIds.join(",") } : {}),
      });
      console.log(`[CallerDeskProvider] updategroup_v2 id=${groupId} http=${status}`, data);
      if (ok) return { success: true, raw: data };
      return {
        success: false,
        warning: data?.message || data?.error || `CallerDesk updategroup_v2 error (${status})`,
      };
    } catch (err) {
      return { success: false, warning: err?.message || "Failed to update Call Group in CallerDesk" };
    }
  }

  /**
   * Fetches member break/working status via POST /member_analysis_v2
   */
  async fetchMemberBreakStatus() {
    if (!this.isConfigured()) return [];
    try {
      const { ok, data } = await this.postForm("member_analysis_v2");
      if (!ok) return [];
      const rows = Array.isArray(data?.result)
        ? data.result
        : Array.isArray(data?.data)
        ? data.data
        : Array.isArray(data?.member_analysis)
        ? data.member_analysis
        : [];
      return rows;
    } catch {
      return [];
    }
  }

  /**
   * Updates member working status in CallerDesk via GET /update-working-status-v2
   */
  async updateMemberStatus({ name, phone, availability = "available", workingStatus = "" }) {
    if (!this.isConfigured()) return { skipped: true };
    const cleanPhone = normalizeCallerDeskPhone(phone);
    if (!cleanPhone) return { skipped: true };
    const resolvedStatus =
      workingStatus ||
      (availability === "available" ? "Working" : availability === "busy" ? "Wrap Time" : "Break Time");
    const params = new URLSearchParams({
      authcode: this.authcode,
      member_name: String(name || cleanPhone).trim(),
      member_num: cleanPhone,
      direction: "IVR",
      working_status: resolvedStatus,
    });
    try {
      const res = await fetch(`${this.baseUrl}/update-working-status-v2?${params.toString()}`, {
        headers: { Accept: "application/json" },
      });
      const data = await res.json().catch(() => ({}));
      return { success: res.ok, workingStatus: resolvedStatus, data };
    } catch (err) {
      return { success: false, warning: err?.message };
    }
  }

  /**
   * Updates a member in CallerDesk via POST /updatemember_v2
   */
  async updateMember({ memberId, name, phone, email = "", access = "2", status = "1" }) {
    if (!this.isConfigured() || !memberId) return { skipped: true };
    const cleanPhone = normalizeCallerDeskPhone(phone);
    try {
      const { ok, status: httpStatus, data } = await this.postForm("updatemember_v2", {
        member_id: String(memberId).trim(),
        member_name: String(name || "").trim(),
        member_num: cleanPhone,
        member_email: String(email || "").trim(),
        access,
        status,
      });
      return { success: ok, raw: data, warning: ok ? undefined : data?.message || `HTTP ${httpStatus}` };
    } catch (err) {
      return { success: false, warning: err?.message };
    }
  }

  /**
   * Deletes a member in CallerDesk via POST /deletemember_v2
   */
  async deleteMember({ memberId }) {
    if (!this.isConfigured() || !memberId) return { skipped: true };
    try {
      const { ok, status: httpStatus, data } = await this.postForm("deletemember_v2", {
        member_id: String(memberId).trim(),
      });
      return { success: ok, raw: data, warning: ok ? undefined : data?.message || `HTTP ${httpStatus}` };
    } catch (err) {
      return { success: false, warning: err?.message };
    }
  }

  /**
   * Blocks or unblocks a caller number in CallerDesk (POST /block_number & /unblock_number)
   */
  async blockNumber(callerNumber) {
    if (!this.isConfigured()) return { skipped: true };
    const clean = normalizeCallerDeskPhone(callerNumber);
    if (!clean) throw new Error("Valid 10-digit caller number is required.");
    const { ok, status, data } = await this.postForm("block_number", { caller_number: clean });
    if (!ok) throw new Error(data?.message || `CallerDesk block_number error (${status})`);
    return { success: true, raw: data };
  }

  async unblockNumber(callerNumber) {
    if (!this.isConfigured()) return { skipped: true };
    const clean = normalizeCallerDeskPhone(callerNumber);
    if (!clean) throw new Error("Valid 10-digit caller number is required.");
    const { ok, status, data } = await this.postForm("unblock_number", { caller_number: clean });
    if (!ok) throw new Error(data?.message || `CallerDesk unblock_number error (${status})`);
    return { success: true, raw: data };
  }

  /**
   * Fetches currently active live calls via GET /live_call_v2
   */
  async fetchLiveCalls() {
    if (!this.isConfigured()) return [];
    try {
      const res = await fetch(`${this.baseUrl}/live_call_v2?authcode=${encodeURIComponent(this.authcode)}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return [];
      const data = await res.json().catch(() => ({}));
      return Array.isArray(data?.result) ? data.result : Array.isArray(data?.data) ? data.data : [];
    } catch {
      return [];
    }
  }

  /**
   * Fetches master CallerDesk profile & balance via POST /profile_billing_v2
   */
  async fetchProfileAndBalance() {
    if (!this.isConfigured()) return null;
    try {
      const { ok, data } = await this.postForm("profile_billing_v2");
      if (!ok) return null;
      const acct = data?.login_account || data?.result || data?.data || data;
      return {
        ...acct,
        balance: acct?.avail_call_coins ?? acct?.call_coins ?? acct?.balance ?? 0,
      };
    } catch {
      return null;
    }
  }

  /**
   * Fetches CallerDesk routing details via POST /getroutingdetail_V2
   */
  async fetchRoutingDetails() {
    if (!this.isConfigured()) return [];
    try {
      const { ok, data } = await this.postForm("getroutingdetail_V2");
      if (!ok) return [];
      if (Array.isArray(data?.routing_detail)) return data.routing_detail;
      if (Array.isArray(data?.result)) return data.result;
      return data?.routing_detail ? [data.routing_detail] : [];
    } catch {
      return [];
    }
  }

  /**
   * Fetches & uploads voice prompts (POST /getprompt & /upload-voice-template)
   */
  async fetchPrompts() {
    if (!this.isConfigured()) return [];
    try {
      const { ok, data } = await this.postForm("getprompt");
      return ok && Array.isArray(data?.result) ? data.result : [];
    } catch {
      return [];
    }
  }

  async uploadVoicePrompt({ voiceClipType = "1", voiceClipUrl }) {
    if (!this.isConfigured()) return { skipped: true };
    const { ok, status, data } = await this.postForm("upload-voice-template", {
      voice_clip_type: String(voiceClipType),
      voice_clip_url: String(voiceClipUrl || "").trim(),
    });
    if (!ok) throw new Error(data?.message || `CallerDesk upload-voice-template error (${status})`);
    return { success: true, raw: data };
  }

  /**
   * Deletes a Call Group in CallerDesk via POST /deletegroup
   */
  async deleteCallGroup({ groupId }) {
    if (!this.isConfigured() || !groupId) return { skipped: true };
    try {
      const { ok, status, data } = await this.postForm("deletegroup", {
        group_id: String(groupId).trim(),
      });
      console.log(`[CallerDeskProvider] deletegroup id=${groupId} http=${status}`, data);
      return { success: ok, raw: data };
    } catch (err) {
      return { success: false, warning: err?.message };
    }
  }

  /**
   * Call Group Time Schedule & Member Removal (POST /getgroupschedule, /delete_user_call_group)
   */
  async fetchGroupSchedule(groupId) {
    if (!this.isConfigured() || !groupId) return null;
    const { ok, data } = await this.postForm("getgroupschedule", { group_id: String(groupId).trim() });
    return ok ? data : null;
  }

  async removeMemberFromGroup(mappingId) {
    if (!this.isConfigured() || !mappingId) return { skipped: true };
    const { ok, data } = await this.postForm("delete_user_call_group", { id: String(mappingId).trim() });
    return { success: ok, raw: data };
  }

  /**
   * CallerDesk Contact Sync APIs (savecontact_v2, editContact_v2, deleteContact, contact_list_v2, contact_list_do_v2)
   */
  async addContact({ phone, name = "", email = "", address = "" }) {
    if (!this.isConfigured()) return { skipped: true };
    const clean = normalizeCallerDeskPhone(phone);
    if (!clean) throw new Error("Valid 10-digit contact number is required.");
    const { ok, status, data } = await this.postForm("savecontact_v2", {
      contact_num: clean,
      contact_name: String(name || clean).trim(),
      contact_email: String(email || "").trim(),
      contact_address: String(address || "").trim(),
    });
    if (!ok) throw new Error(data?.message || `CallerDesk savecontact_v2 error (${status})`);
    return { success: true, raw: data };
  }

  async updateContact({ contactId, name = "", email = "" }) {
    if (!this.isConfigured() || !contactId) return { skipped: true };
    const { ok, status, data } = await this.postForm("editContact_v2", {
      contact_id: String(contactId).trim(),
      contact_name: String(name || "").trim(),
      contact_email: String(email || "").trim(),
    });
    if (!ok) throw new Error(data?.message || `CallerDesk editContact_v2 error (${status})`);
    return { success: true, raw: data };
  }

  async deleteContact(phone) {
    if (!this.isConfigured()) return { skipped: true };
    const clean = normalizeCallerDeskPhone(phone);
    const { ok, status, data } = await this.postForm("deleteContact", { contact_num: clean });
    if (!ok) throw new Error(data?.message || `CallerDesk deleteContact error (${status})`);
    return { success: true, raw: data };
  }

  async fetchContacts() {
    if (!this.isConfigured()) return [];
    const { ok, data } = await this.postForm("contact_list_v2");
    if (!ok) return [];
    return Array.isArray(data?.result) ? data.result : Array.isArray(data?.data) ? data.data : [];
  }

  async fetchDoWiseContacts() {
    if (!this.isConfigured()) return [];
    try {
      const res = await fetch(
        `${this.baseUrl}/contact_list_do_v2?authcode=${encodeURIComponent(this.authcode)}`,
        { headers: { Accept: "application/json" } }
      );
      const data = await res.json().catch(() => ({}));
      return Array.isArray(data?.result) ? data.result : Array.isArray(data?.data) ? data.data : [];
    } catch {
      return [];
    }
  }

  /**
   * Additional Click-to-Call variants (v2 w/ CallGroup, v3 Reverse C2C, v4 Member ID, Single-Leg Mobile)
   */
  async initiateClickToCallViaMemberId({ memberId, toCustomerPhone, virtualNumber }) {
    if (!this.isConfigured()) throw new Error("CallerDesk Authcode is not configured.");
    const params = new URLSearchParams({
      calling_party_b: normalizeCallerDeskPhone(toCustomerPhone),
      deskphone: String(virtualNumber || "").trim(),
      call_from_did: "1",
      authcode: this.authcode,
      member_id: String(memberId).trim(),
    });
    const res = await fetch(`${this.baseUrl}/click_to_call_v4?${params.toString()}`, {
      headers: { Accept: "application/json" },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || String(data?.type || "").toLowerCase() === "error") {
      throw new Error(data?.message || `CallerDesk click_to_call_v4 error (${res.status})`);
    }
    return { provider: "callerdesk", providerCallId: String(data?.CallSid || data?.campid || `cd_${Date.now()}`), raw: data };
  }

  async initiateClickToCallWithGroup({ fromExecutivePhone, toCustomerPhone, virtualNumber, groupName }) {
    if (!this.isConfigured()) throw new Error("CallerDesk Authcode is not configured.");
    const params = new URLSearchParams({
      calling_party_a: normalizeCallerDeskPhone(fromExecutivePhone),
      calling_party_b: normalizeCallerDeskPhone(toCustomerPhone),
      deskphone: String(virtualNumber || "").trim(),
      group_name: String(groupName || "").trim(),
      call_from_did: "1",
      authcode: this.authcode,
    });
    const res = await fetch(`${this.baseUrl}/click_to_call_v2?${params.toString()}`, {
      headers: { Accept: "application/json" },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || String(data?.type || "").toLowerCase() === "error") {
      throw new Error(data?.message || `CallerDesk click_to_call_v2 group error (${res.status})`);
    }
    return { provider: "callerdesk", providerCallId: String(data?.CallSid || data?.campid || `cd_${Date.now()}`), raw: data };
  }

  async initiateReverseClickToCall({ fromCustomerPhone, toAgentOrGroup, virtualNumber, isGroup = false }) {
    if (!this.isConfigured()) throw new Error("CallerDesk Authcode is not configured.");
    const params = new URLSearchParams({
      calling_party_a: normalizeCallerDeskPhone(fromCustomerPhone),
      deskphone: String(virtualNumber || "").trim(),
      call_from_did: "1",
      authcode: this.authcode,
    });
    if (isGroup) params.set("group_name", String(toAgentOrGroup).trim());
    else params.set("calling_party_b", normalizeCallerDeskPhone(toAgentOrGroup));

    const res = await fetch(`${this.baseUrl}/click_to_call_v3?${params.toString()}`, {
      headers: { Accept: "application/json" },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || String(data?.type || "").toLowerCase() === "error") {
      throw new Error(data?.message || `CallerDesk click_to_call_v3 error (${res.status})`);
    }
    return { provider: "callerdesk", providerCallId: String(data?.CallSid || data?.campid || `cd_${Date.now()}`), raw: data };
  }

  async initiateSingleLegCall({ agentPhone, customerPhone, virtualNumber }) {
    if (!this.isConfigured()) throw new Error("CallerDesk Authcode is not configured.");
    const agent = normalizeCallerDeskPhone(agentPhone);
    const customer = normalizeCallerDeskPhone(customerPhone);
    const callerid = normalizeCallerDeskPhone(virtualNumber) || String(virtualNumber || "").trim();
    if (!agent || !customer || !callerid) {
      throw new Error("Executive phone, customer phone, and CallerDesk virtual number are required.");
    }
    const { ok, status, data } = await this.postForm("singleleg-clicktocall", {
      agent_number: agent,
      customer_number: customer,
      callerid,
    });
    console.log(
      `[CallerDeskProvider] singleleg-clicktocall agent=${agent} customer=${customer} callerid=${callerid} http=${status}`,
      data
    );
    if (!ok) throw new Error(data?.message || data?.error || `CallerDesk singleleg-clicktocall error (${status})`);
    return { provider: "callerdesk", raw: data };
  }

  async fetchSingleLegCallReport() {
    if (!this.isConfigured()) return [];
    const { ok, data } = await this.postForm("app_call_list_v2");
    return ok && Array.isArray(data?.result) ? data.result : [];
  }

  /**
   * Dashboard, Security Trail, Member Analysis & Notification Settings
   */
  async fetchDashboardSummary() {
    if (!this.isConfigured()) return null;
    const { ok, data } = await this.postForm("dashboard_v2");
    return ok ? data : null;
  }

  async fetchActivityTrail() {
    if (!this.isConfigured()) return [];
    const { ok, data } = await this.postForm("security-activity");
    return ok && Array.isArray(data?.result) ? data.result : [];
  }

  async fetchMemberAnalysisReport() {
    if (!this.isConfigured()) return [];
    const { ok, data } = await this.postForm("get-count-v2");
    return ok && Array.isArray(data?.result) ? data.result : [];
  }

  async fetchNotificationSettings() {
    if (!this.isConfigured()) return null;
    const { ok, data } = await this.postForm("get_notification_setting_v2");
    return ok ? data : null;
  }

  async updateNotificationSettings(fields = {}) {
    if (!this.isConfigured()) return { skipped: true };
    const { ok, status, data } = await this.postForm("save_notification_setting", fields);
    if (!ok) throw new Error(data?.message || `CallerDesk save_notification_setting error (${status})`);
    return { success: true, raw: data };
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

    const totalDurationRaw =
      src.total_duration ??
      src.CallDuration ??
      src.Duration ??
      durationRaw;

    const coinsRaw = src.coin_deducted ?? src.coins ?? "0";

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
      totalDuration: parseInt(totalDurationRaw, 10) || 0,
      coinDeducted: parseFloat(coinsRaw) || 0,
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
