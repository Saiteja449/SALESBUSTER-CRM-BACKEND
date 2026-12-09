import { getMasterModels } from "../services/tenantManager.js";
import { getTelephonyProvider } from "../services/telephony/telephonyManager.js";
import {
  initiateClickToCall,
  handleInboundCallWebhook,
  handleStatusCallWebhook,
  syncTelephonyCalls,
} from "../services/telephony/telephonyService.js";
import { analyzeCallRecording } from "../services/telephony/callAiAnalysisService.js";

function maskSecret(val = "") {
  const s = String(val || "").trim();
  if (!s) return "";
  if (s.length <= 6) return "••••••";
  return `${s.slice(0, 3)}••••${s.slice(-3)}`;
}

export const clickToCall = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { leadId = null, customerPhone = "", customerName = "" } = req.body || {};

    const baseWebhookUrl = `${req.protocol}://${req.get("host")}`;
    const result = await initiateClickToCall({
      organizationId,
      tenantModels: req.tenantModels,
      user: req.user,
      leadId,
      customerPhone,
      customerName,
      baseWebhookUrl,
    });

    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Click-to-call failed" });
  }
};

export const getCallHistory = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    let syncInfo = null;
    if (String(req.query.sync || "") !== "0") {
      syncInfo = await syncTelephonyCalls({ organizationId, tenantModels: req.tenantModels }).catch((e) => ({
        synced: 0,
        error: e?.message,
      }));
    }
    const { CallRecord } = req.tenantModels;
    const {
      callType,
      callStatus,
      salespersonId,
      leadId,
      search,
      startDate,
      endDate,
      page = 1,
      limit = 25,
    } = req.query;

    const query = {};
    if (callType && callType !== "all") query.callType = callType;
    if (callStatus && callStatus !== "all") query.callStatus = callStatus;
    if (salespersonId && salespersonId !== "all") query.salespersonId = salespersonId;
    if (leadId) query.leadId = leadId;
    if (startDate || endDate) {
      query.calledAt = {};
      if (startDate) {
        const s = new Date(startDate);
        if (!Number.isNaN(s.getTime())) query.calledAt.$gte = s;
      }
      if (endDate) {
        const e = new Date(`${endDate}T23:59:59.999Z`);
        if (!Number.isNaN(e.getTime())) query.calledAt.$lte = e;
      }
      if (!Object.keys(query.calledAt).length) delete query.calledAt;
    }
    if (search && String(search).trim()) {
      const rx = new RegExp(String(search).trim(), "i");
      query.$or = [
        { customerName: rx },
        { customerPhone: rx },
        { salespersonName: rx },
      ];
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));

    const [items, total] = await Promise.all([
      CallRecord.find(query)
        .sort({ calledAt: -1 })
        .skip((pageNum - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      CallRecord.countDocuments(query),
    ]);

    return res.status(200).json({
      success: true,
      data: items,
      syncInfo,
      pagination: { page: pageNum, limit: pageSize, total, pages: Math.ceil(total / pageSize) },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch call history" });
  }
};

function isSuperAdminUser(req) {
  return (
    req.user?.role === "super_admin" ||
    req.user?.role === "Super Admin" ||
    req.authType === "super_admin"
  );
}

export const getTelephonyConfig = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const config = await TelephonyConfig.findOne({ organizationId }).lean();
    const hasMasterEnv = Boolean(process.env.CALLERDESK_AUTHCODE);

    if (!config) {
      return res.status(200).json({
        success: true,
        data: {
          provider: "callerdesk",
          mode: "reseller",
          enabled: true,
          virtualNumber: "",
          existingBusinessNumber: "",
          callerdeskBaseUrl: "https://app.callerdesk.io/api",
          callerdeskAuthcode: "",
          callerdeskApiKey: "",
          recordingEnabled: true,
          missedCallAutoFollowup: true,
          fallbackExecutiveId: null,
          hasCredentials: hasMasterEnv,
          isSuperAdmin: isSuperAdminUser(req),
        },
      });
    }

    const showCreds = isSuperAdminUser(req) || config.mode === "byo";
    return res.status(200).json({
      success: true,
      data: {
        ...config,
        provider: "callerdesk",
        mode: config.mode || "reseller",
        existingBusinessNumber: config.existingBusinessNumber || "",
        callerdeskBaseUrl: config.callerdeskBaseUrl || "https://app.callerdesk.io/api",
        callerdeskAuthcode: showCreds ? maskSecret(config.callerdeskAuthcode) : "",
        callerdeskApiKey: showCreds ? maskSecret(config.callerdeskApiKey) : "",
        hasCredentials: Boolean(config.callerdeskAuthcode || hasMasterEnv),
        isSuperAdmin: isSuperAdminUser(req),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load telephony config" });
  }
};

export const upsertTelephonyConfig = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const tenantDbName = req.organization?.tenantDbName || req.tenantDbName;
    const { TelephonyConfig } = getMasterModels();

    const {
      provider = "callerdesk",
      mode = "reseller",
      virtualNumber = "",
      existingBusinessNumber = "",
      callerdeskBaseUrl = "https://app.callerdesk.io/api",
      callerdeskAuthcode = "",
      callerdeskApiKey = "",
      recordingEnabled = true,
      missedCallAutoFollowup = true,
      fallbackExecutiveId = null,
    } = req.body || {};

    const existing = await TelephonyConfig.findOne({ organizationId });
    const effectiveMode = mode === "byo" ? "byo" : "reseller";
    const resolvedVirtual =
      effectiveMode === "reseller" && existing?.virtualNumber && !isSuperAdminUser(req)
        ? existing.virtualNumber
        : String(virtualNumber || existing?.virtualNumber || "").trim();

    if (!resolvedVirtual) {
      return res.status(400).json({
        success: false,
        message: "Virtual number is not assigned yet. Contact your Super Admin or switch to BYO CallerDesk mode.",
      });
    }

    const virtualDigits = resolvedVirtual.replace(/\D/g, "");
    const virtualNumberNormalized = virtualDigits.length >= 10 ? virtualDigits.slice(-10) : virtualDigits;

    if (virtualNumberNormalized) {
      const duplicateOrg = await TelephonyConfig.findOne({
        virtualNumberNormalized,
        organizationId: { $ne: organizationId },
      }).lean();
      if (duplicateOrg) {
        return res.status(409).json({
          success: false,
          message: "This virtual number is already assigned to another organization.",
        });
      }
    }

    const updatePayload = {
      organizationId,
      tenantDbName,
      provider: provider === "callerdesk" ? "callerdesk" : "callerdesk",
      mode: effectiveMode,
      enabled: true,
      virtualNumber: resolvedVirtual,
      virtualNumberNormalized,
      existingBusinessNumber: String(existingBusinessNumber || "").trim(),
      recordingEnabled: Boolean(recordingEnabled),
      missedCallAutoFollowup: Boolean(missedCallAutoFollowup),
      fallbackExecutiveId: fallbackExecutiveId || null,
    };

    if (effectiveMode === "byo" || isSuperAdminUser(req)) {
      updatePayload.callerdeskBaseUrl = String(
        callerdeskBaseUrl || existing?.callerdeskBaseUrl || "https://app.callerdesk.io/api"
      ).trim();

      if (callerdeskAuthcode && !String(callerdeskAuthcode).includes("••••")) {
        updatePayload.callerdeskAuthcode = String(callerdeskAuthcode).trim();
      } else if (existing?.callerdeskAuthcode) {
        updatePayload.callerdeskAuthcode = existing.callerdeskAuthcode;
      }

      if (callerdeskApiKey && !String(callerdeskApiKey).includes("••••")) {
        updatePayload.callerdeskApiKey = String(callerdeskApiKey).trim();
      } else if (existing?.callerdeskApiKey) {
        updatePayload.callerdeskApiKey = existing.callerdeskApiKey;
      }
    }

    const saved = await TelephonyConfig.findOneAndUpdate(
      { organizationId },
      { $set: updatePayload },
      { upsert: true, returnDocument: "after" }
    ).lean();

    return res.status(200).json({
      success: true,
      data: {
        ...saved,
        callerdeskAuthcode: maskSecret(saved.callerdeskAuthcode),
        callerdeskApiKey: maskSecret(saved.callerdeskApiKey),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to save telephony config" });
  }
};

export const getTelephonyMembers = async (req, res) => {
  try {
    const { User } = req.tenantModels;
    const members = await User.find({ status: "active" })
      .select("name email phone department callAvailability role")
      .sort({ name: 1 })
      .lean();
    return res.status(200).json({ success: true, data: members });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load members" });
  }
};

export const addTelephonyMember = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { User } = req.tenantModels;
    const { TelephonyConfig } = getMasterModels();
    const { name = "", phone = "", email = "", department = "" } = req.body || {};

    const cleanName = String(name || "").trim();
    const digits = String(phone || "").replace(/\D/g, "");
    const last10 = digits.length >= 10 ? digits.slice(-10) : "";

    if (!cleanName || last10.length < 10) {
      return res.status(400).json({
        success: false,
        message: "Member name and a valid 10-digit phone number are required.",
      });
    }

    const cleanEmail = String(email || "").trim().toLowerCase();
    const filter = cleanEmail
      ? { $or: [{ email: cleanEmail }, { phone: { $regex: `${last10}$` } }] }
      : { phone: { $regex: `${last10}$` } };

    let user = await User.findOne(filter);
    if (user) {
      user.name = cleanName || user.name;
      user.phone = last10;
      if (department) user.department = String(department).trim();
      if (cleanEmail && !user.email) user.email = cleanEmail;
      user.status = "active";
      user.callAvailability = user.callAvailability || "available";
      await user.save();
    } else {
      user = await User.create({
        name: cleanName,
        email: cleanEmail || undefined,
        phone: last10,
        department: String(department || "").trim(),
        role: "sales person",
        organizationId,
        status: "active",
        callAvailability: "available",
      });
    }

    // Best-effort sync to CallerDesk directory
    let providerSync = null;
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    if (typeof provider.addMember === "function") {
      providerSync = await provider
        .addMember({ name: cleanName, phone: last10, email: cleanEmail })
        .catch((e) => ({ success: false, warning: e?.message }));
    }

    return res.status(201).json({
      success: true,
      data: {
        _id: user._id,
        name: user.name,
        email: user.email || "",
        phone: user.phone,
        department: user.department || "",
        callAvailability: user.callAvailability || "available",
      },
      providerSync,
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to add member" });
  }
};

export const getTeams = async (req, res) => {
  try {
    const { Team } = req.tenantModels;
    const teams = await Team.find({}).populate("memberIds", "name email phone department callAvailability").lean();
    return res.status(200).json({ success: true, data: teams });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load teams" });
  }
};

export const createTeam = async (req, res) => {
  try {
    const { Team } = req.tenantModels;
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { name, department = "", memberIds = [], leadUserId = null } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: "Team name is required." });
    }

    const team = await Team.create({
      organizationId,
      name: String(name).trim(),
      department: String(department || "").trim(),
      memberIds: Array.isArray(memberIds) ? memberIds : [],
      leadUserId: leadUserId || null,
    });

    return res.status(201).json({ success: true, data: team });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to create team" });
  }
};

export const updateTeam = async (req, res) => {
  try {
    const { Team } = req.tenantModels;
    const { name, department, memberIds, leadUserId } = req.body || {};
    const update = {};
    if (name !== undefined && String(name).trim()) update.name = String(name).trim();
    if (department !== undefined) update.department = String(department || "").trim();
    if (Array.isArray(memberIds)) update.memberIds = memberIds;
    if (leadUserId !== undefined) update.leadUserId = leadUserId || null;

    const updated = await Team.findByIdAndUpdate(
      req.params.id,
      { $set: update },
      { returnDocument: "after" }
    ).populate("memberIds", "name email phone department callAvailability");

    if (!updated) {
      return res.status(404).json({ success: false, message: "Team not found." });
    }
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to update team" });
  }
};

export const deleteTeam = async (req, res) => {
  try {
    const { Team } = req.tenantModels;
    await Team.findByIdAndDelete(req.params.id);
    return res.status(200).json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to delete team" });
  }
};

export const updateMyAvailability = async (req, res) => {
  try {
    const { User } = req.tenantModels;
    const { callAvailability, department } = req.body || {};
    const update = {};
    if (["available", "busy", "offline"].includes(callAvailability)) {
      update.callAvailability = callAvailability;
    }
    if (department !== undefined) {
      update.department = String(department).trim();
    }
    const updated = await User.findByIdAndUpdate(
      req.user?._id || req.user?.id,
      { $set: update },
      { returnDocument: "after" }
    ).select("name email phone department callAvailability");

    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to update availability" });
  }
};

export const inboundWebhook = async (req, res) => {
  try {
    const providerName = req.params.provider || "callerdesk";
    const result = await handleInboundCallWebhook({
      providerName,
      payload: req.body || {},
      query: req.query || {},
      headers: req.headers || {},
    });
    if (String(req.query?.format || "").toLowerCase() === "text") {
      const rawList = Array.isArray(result.destination_numbers)
        ? result.destination_numbers.filter(Boolean)
        : result.destination
        ? [result.destination]
        : [];
      const numbers = rawList
        .map((n) => {
          const digits = String(n).replace(/\D/g, "");
          if (digits.length === 10) return `0${digits}`;
          if (digits.length === 12 && digits.startsWith("91")) return `0${digits.slice(2)}`;
          return String(n).trim();
        })
        .join(",");
      console.log(
        `[CallerDeskInbound] from=${req.query?.SourceNumber || req.query?.CallFrom || req.body?.SourceNumber || req.body?.CallFrom || ""} to=${req.query?.DestinationNumber || req.query?.CallTo || req.body?.DestinationNumber || req.body?.CallTo || ""} -> ${numbers || "NONE"}`
      );
      return res.status(numbers ? 200 : 404).type("text/plain").send(numbers);
    }
    return res.status(result.status || 200).json(result);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const adminListTelephonyOrgs = async (req, res) => {
  try {
    if (!isSuperAdminUser(req)) {
      return res.status(403).json({ success: false, message: "Super Admin access required." });
    }
    const { Organization, TelephonyConfig } = getMasterModels();
    const [orgs, configs] = await Promise.all([
      Organization.find({}).select("name tenantDbName status addons").sort({ createdAt: -1 }).lean(),
      TelephonyConfig.find({}).lean(),
    ]);

    const configByOrg = new Map(configs.map((c) => [String(c.organizationId), c]));
    const rows = orgs.map((o) => {
      const cfg = configByOrg.get(String(o._id));
      return {
        organizationId: o._id,
        name: o.name,
        status: o.status,
        cloudTelephony: Boolean(o.addons?.cloudTelephony),
        ivrSystem: Boolean(o.addons?.ivrSystem),
        virtualNumber: cfg?.virtualNumber || "",
        existingBusinessNumber: cfg?.existingBusinessNumber || "",
        mode: cfg?.mode || "reseller",
      };
    });

    return res.status(200).json({ success: true, data: rows });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to list organizations" });
  }
};

export const adminAssignVirtualNumber = async (req, res) => {
  try {
    if (!isSuperAdminUser(req)) {
      return res.status(403).json({ success: false, message: "Super Admin access required." });
    }
    const { orgId } = req.params;
    const { virtualNumber = "", cloudTelephony, ivrSystem } = req.body || {};
    const { Organization, TelephonyConfig } = getMasterModels();

    const org = await Organization.findById(orgId);
    if (!org) {
      return res.status(404).json({ success: false, message: "Organization not found." });
    }

    if (cloudTelephony !== undefined || ivrSystem !== undefined) {
      org.addons = org.addons || {};
      if (cloudTelephony !== undefined) org.addons.cloudTelephony = Boolean(cloudTelephony);
      if (ivrSystem !== undefined) org.addons.ivrSystem = Boolean(ivrSystem);
      org.markModified("addons");
      await org.save();
    }

    const cleanVirtual = String(virtualNumber || "").trim();
    if (cleanVirtual) {
      const digits = cleanVirtual.replace(/\D/g, "");
      const virtualNumberNormalized = digits.length >= 10 ? digits.slice(-10) : digits;
      if (virtualNumberNormalized) {
        const duplicateOrg = await TelephonyConfig.findOne({
          virtualNumberNormalized,
          organizationId: { $ne: org._id },
        }).lean();
        if (duplicateOrg) {
          return res.status(409).json({
            success: false,
            message: "This virtual number is already assigned to another organization.",
          });
        }
      }
      await TelephonyConfig.findOneAndUpdate(
        { organizationId: org._id },
        {
          $set: {
            organizationId: org._id,
            tenantDbName: org.tenantDbName,
            provider: "callerdesk",
            mode: "reseller",
            enabled: true,
            virtualNumber: cleanVirtual,
            virtualNumberNormalized,
          },
        },
        { upsert: true }
      );
    }

    return res.status(200).json({ success: true, message: "Organization telephony updated." });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to assign virtual number" });
  }
};

export const streamCallRecording = async (req, res) => {
  try {
    const { CallRecord } = req.tenantModels;

    const callRecord = await CallRecord.findById(req.params.id).lean();
    if (!callRecord?.recordingUrl) {
      return res.status(404).json({ success: false, message: "Recording not found." });
    }

    const upstream = await fetch(callRecord.recordingUrl, {
      headers: { Accept: "audio/*,*/*" },
    });
    if (!upstream.ok) {
      return res.status(502).json({ success: false, message: `Upstream recording error (${upstream.status})` });
    }

    const contentType = upstream.headers.get("content-type") || "audio/mpeg";
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", buf.length);
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load recording" });
  }
};

export const analyzeCallRecord = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { CallRecord } = req.tenantModels;
    const { TelephonyConfig } = getMasterModels();

    const callRecord = await CallRecord.findById(req.params.id).lean();
    if (!callRecord) {
      return res.status(404).json({ success: false, message: "Call record not found." });
    }
    if (!callRecord.recordingUrl) {
      return res.status(400).json({ success: false, message: "This call has no recording URL to analyze." });
    }

    const telephonyConfig = await TelephonyConfig.findOne({ organizationId }).lean();
    const aiAnalysis = await analyzeCallRecording({
      callRecord,
      organization: req.organization,
      telephonyConfig,
      CallRecordModel: CallRecord,
    });

    return res.status(200).json({ success: true, data: aiAnalysis });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "AI call analysis failed" });
  }
};

export const getExecutiveCallPerformance = async (req, res) => {
  try {
    const { CallRecord } = req.tenantModels;
    const rows = await CallRecord.aggregate([
      { $match: { "aiAnalysis.analyzedAt": { $ne: null } } },
      {
        $group: {
          _id: { salespersonId: "$salespersonId", salespersonName: "$salespersonName" },
          analyzedCalls: { $sum: 1 },
          avgScore: { $avg: "$aiAnalysis.performanceScore" },
          positiveCount: {
            $sum: { $cond: [{ $eq: ["$aiAnalysis.sentiment", "positive"] }, 1, 0] },
          },
          neutralCount: {
            $sum: { $cond: [{ $eq: ["$aiAnalysis.sentiment", "neutral"] }, 1, 0] },
          },
          negativeCount: {
            $sum: { $cond: [{ $eq: ["$aiAnalysis.sentiment", "negative"] }, 1, 0] },
          },
          allObjections: { $push: "$aiAnalysis.objections" },
        },
      },
      { $sort: { avgScore: -1 } },
    ]);

    const data = rows.map((r) => {
      const flatObj = (r.allObjections || []).flat().filter(Boolean);
      const counts = new Map();
      for (const o of flatObj) counts.set(o, (counts.get(o) || 0) + 1);
      const topObjections = [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([text]) => text);

      return {
        salespersonId: r._id.salespersonId,
        salespersonName: r._id.salespersonName || "Unassigned",
        analyzedCalls: r.analyzedCalls,
        avgScore: Math.round(r.avgScore || 0),
        positiveCount: r.positiveCount,
        neutralCount: r.neutralCount,
        negativeCount: r.negativeCount,
        topObjections,
      };
    });

    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load executive call performance" });
  }
};

export const syncCallerDeskDirectory = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const { Team, User } = req.tenantModels;
    const config = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(config || { provider: "callerdesk" });

    if (typeof provider.isConfigured === "function" && !provider.isConfigured()) {
      return res.status(400).json({
        success: false,
        message: "CallerDesk Authcode is not configured.",
      });
    }

    const [members, callGroups] = await Promise.all([
      typeof provider.fetchMembers === "function" ? provider.fetchMembers().catch(() => []) : [],
      typeof provider.fetchCallGroups === "function" ? provider.fetchCallGroups().catch(() => []) : [],
    ]);

    const shouldSyncTeams = req.method === "POST" || String(req.query.syncTeams || "") === "1";
    let syncedTeams = 0;

    if (shouldSyncTeams && callGroups.length > 0 && Team) {
      const users = User ? await User.find({ status: "active" }).select("_id phone").lean() : [];
      const userByLast10 = new Map();
      for (const u of users) {
        const d = String(u.phone || "").replace(/\D/g, "");
        if (d.length >= 10) userByLast10.set(d.slice(-10), u._id);
      }

      for (const grp of callGroups) {
        if (!grp.name) continue;
        const memberIds = [];
        for (const m of grp.members || []) {
          const phone = String(m?.member_num || m?.phone || m || "").replace(/\D/g, "");
          if (phone.length >= 10 && userByLast10.has(phone.slice(-10))) {
            memberIds.push(userByLast10.get(phone.slice(-10)));
          }
        }
        await Team.findOneAndUpdate(
          { organizationId, name: grp.name },
          {
            $set: {
              organizationId,
              name: grp.name,
              ...(memberIds.length ? { memberIds } : {}),
            },
            $setOnInsert: { department: grp.name },
          },
          { upsert: true }
        );
        syncedTeams++;
      }
    }

    return res.status(200).json({
      success: true,
      data: { members, callGroups, syncedTeams },
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message || "Failed to sync CallerDesk directory",
    });
  }
};

export const statusWebhook = async (req, res) => {
  try {
    const providerName = req.params.provider || "callerdesk";
    const payload = req.body || {};
    const query = req.query || {};
    const src = { ...query, ...payload };

    // CallerDesk only allows a single webhook URL; if both Live Call and Call Report
    // are enabled on it, detect Live Call events so they don't create false missed calls.
    const rawStatus = String(src.Status || src.status || src.CallStatus || "").toLowerCase().trim();
    const hasEndSignals = Boolean(
      src.EndTime ||
        src.end_time ||
        src.CallRecordingUrl ||
        src.RecordingUrl ||
        src.recording_url ||
        (rawStatus && !["live", "ringing", "initiated", "in-progress", "queued"].includes(rawStatus))
    );

    if (!hasEndSignals) {
      const liveResult = await handleInboundCallWebhook({
        providerName,
        payload,
        query,
        headers: req.headers || {},
      });
      return res.status(liveResult?.status || 200).json({ success: liveResult?.status !== 401, event: "live_call", data: liveResult });
    }

    const result = await handleStatusCallWebhook({
      providerName,
      payload,
      query,
      headers: req.headers || {},
    });
    return res.status(result?.status || 200).json({ success: result?.status !== 401, event: "call_report", data: result });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
