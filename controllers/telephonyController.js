import { getMasterModels } from "../services/tenantManager.js";
import { getTelephonyProvider } from "../services/telephony/telephonyManager.js";
import {
  initiateClickToCall,
  resolveExecutivePhone,
  handleInboundCallWebhook,
  handleStatusCallWebhook,
  syncTelephonyCalls,
} from "../services/telephony/telephonyService.js";
import { analyzeCallRecording } from "../services/telephony/callAiAnalysisService.js";
import {
  fetchSarvamDeployments,
  createSarvamDeployment,
  triggerSarvamOutboundCall,
  handleSarvamWebhook,
  syncSarvamInteractions,
  fetchSarvamRecording,
  fetchSarvamTranscript,
} from "../services/telephony/sarvamVoiceAgentService.js";
import {
  SARVAM_AGENT_CONFIG,
  SARVAM_SYSTEM_PROMPT,
  SARVAM_POST_CALL_PROMPT,
  SARVAM_POST_CALL_SCHEMA,
  SARVAM_CUSTOM_TOOLS,
} from "../configs/sarvamVoiceAgentSpec.js";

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

export const updateTelephonyMember = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { User } = req.tenantModels;
    const { TelephonyConfig } = getMasterModels();
    const { name, phone, email, department, callAvailability } = req.body || {};

    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: "Member not found." });

    const oldPhone = user.phone;
    if (name !== undefined && String(name).trim()) user.name = String(name).trim();
    if (phone !== undefined) {
      const digits = String(phone).replace(/\D/g, "");
      if (digits.length >= 10) user.phone = digits.slice(-10);
    }
    if (email !== undefined) user.email = String(email).trim().toLowerCase();
    if (department !== undefined) user.department = String(department).trim();
    if (["available", "busy", "offline"].includes(callAvailability)) {
      user.callAvailability = callAvailability;
    }
    await user.save();

    let providerSync = null;
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    if (typeof provider.fetchMembers === "function" && typeof provider.updateMember === "function") {
      const cdMembers = await provider.fetchMembers().catch(() => []);
      const target10 = String(oldPhone || user.phone || "").replace(/\D/g, "").slice(-10);
      const match = cdMembers.find((m) => String(m.phone || "").replace(/\D/g, "").slice(-10) === target10);
      if (match?.id) {
        providerSync = await provider
          .updateMember({
            memberId: match.id,
            name: user.name,
            phone: user.phone,
            email: user.email,
          })
          .catch(() => null);
      }
    }

    return res.status(200).json({ success: true, data: user, providerSync });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to update member" });
  }
};

export const deleteTelephonyMember = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { User } = req.tenantModels;
    const { TelephonyConfig } = getMasterModels();
    const user = await User.findById(req.params.id);
    if (!user) return res.status(404).json({ success: false, message: "Member not found." });

    const oldPhone = user.phone;
    user.phone = "";
    user.callAvailability = "offline";
    await user.save();

    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    if (typeof provider.fetchMembers === "function" && typeof provider.deleteMember === "function" && oldPhone) {
      const cdMembers = await provider.fetchMembers().catch(() => []);
      const target10 = String(oldPhone).replace(/\D/g, "").slice(-10);
      const match = cdMembers.find((m) => String(m.phone || "").replace(/\D/g, "").slice(-10) === target10);
      if (match?.id) {
        await provider.deleteMember({ memberId: match.id }).catch(() => null);
      }
    }

    return res.status(200).json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to remove member" });
  }
};

export const blockCallerNumber = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const { phone = "" } = req.body || {};
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const result = await provider.blockNumber(phone);
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to block number" });
  }
};

export const unblockCallerNumber = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const { phone = "" } = req.body || {};
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const result = await provider.unblockNumber(phone);
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to unblock number" });
  }
};

export const getLiveCalls = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const allLive = typeof provider.fetchLiveCalls === "function" ? await provider.fetchLiveCalls() : [];
    const v10 = cfg?.virtualNumberNormalized || "";
    const filtered = v10
      ? allLive.filter((c) => {
          const d = String(c.deskphone || c.DestinationNumber || "").replace(/\D/g, "").slice(-10);
          return !d || d === v10;
        })
      : allLive;
    return res.status(200).json({ success: true, data: filtered });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load live calls" });
  }
};

export const adminGetProviderOverview = async (req, res) => {
  try {
    if (!isSuperAdminUser(req)) {
      return res.status(403).json({ success: false, message: "Super Admin access required." });
    }
    const provider = getTelephonyProvider({ provider: "callerdesk" });
    const [profile, deskphones] = await Promise.all([
      typeof provider.fetchProfileAndBalance === "function" ? provider.fetchProfileAndBalance() : null,
      typeof provider.fetchDeskphones === "function" ? provider.fetchDeskphones() : [],
    ]);
    return res.status(200).json({
      success: true,
      data: { profile, deskphones },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load provider overview" });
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
    const { Team, User } = req.tenantModels;
    const { TelephonyConfig } = getMasterModels();
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { name, department = "", memberIds = [], leadUserId = null } = req.body || {};

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: "Team name is required." });
    }

    const cleanName = String(name).trim();
    const cleanMembers = Array.isArray(memberIds) ? memberIds : [];

    const team = await Team.create({
      organizationId,
      name: cleanName,
      department: String(department || "").trim(),
      memberIds: cleanMembers,
      leadUserId: leadUserId || null,
    });

    // Best-effort sync to CallerDesk Call Group (POST /createcallgroup)
    let providerSync = null;
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    if (typeof provider.createCallGroup === "function") {
      const users =
        cleanMembers.length > 0 && User
          ? await User.find({ _id: { $in: cleanMembers } }).select("phone").lean()
          : [];
      providerSync = await provider
        .createCallGroup({
          groupName: cleanName,
          virtualNumber: cfg?.virtualNumber || "",
          memberPhones: users.map((u) => u.phone).filter(Boolean),
          ownerName: req.user?.name || "",
        })
        .catch((e) => ({ success: false, warning: e?.message }));

      if (providerSync?.success && providerSync.groupId) {
        await Team.updateOne({ _id: team._id }, { $set: { callerdeskGroupId: providerSync.groupId } });
        team.callerdeskGroupId = providerSync.groupId;
      }
    }

    return res.status(201).json({ success: true, data: team, providerSync });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to create team" });
  }
};

export const updateTeam = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { Team, User } = req.tenantModels;
    const { TelephonyConfig } = getMasterModels();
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

    let providerSync = null;
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    if (typeof provider.updateCallGroup === "function") {
      const phones = (updated.memberIds || []).map((m) => m?.phone).filter(Boolean);
      let groupId = updated.callerdeskGroupId;
      if (!groupId && typeof provider.fetchCallGroups === "function") {
        const cdGroups = await provider.fetchCallGroups().catch(() => []);
        const found = cdGroups.find(
          (g) => g.name.toLowerCase() === String(updated.name || "").toLowerCase()
        );
        if (found?.id) {
          groupId = found.id;
          await Team.updateOne({ _id: updated._id }, { $set: { callerdeskGroupId: groupId } });
        }
      }

      if (groupId) {
        providerSync = await provider
          .updateCallGroup({
            groupId,
            groupName: updated.name,
            memberPhones: phones,
          })
          .catch((e) => ({ success: false, warning: e?.message }));
      } else if (typeof provider.createCallGroup === "function") {
        providerSync = await provider
          .createCallGroup({
            groupName: updated.name,
            virtualNumber: cfg?.virtualNumber || "",
            memberPhones: phones,
            ownerName: req.user?.name || "",
          })
          .catch((e) => ({ success: false, warning: e?.message }));
        if (providerSync?.success && providerSync.groupId) {
          await Team.updateOne({ _id: updated._id }, { $set: { callerdeskGroupId: providerSync.groupId } });
        }
      }
    }

    return res.status(200).json({ success: true, data: updated, providerSync });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to update team" });
  }
};

export const deleteTeam = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { Team } = req.tenantModels;
    const { TelephonyConfig } = getMasterModels();
    const existing = await Team.findByIdAndDelete(req.params.id).lean();
    if (existing?.callerdeskGroupId) {
      const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
      const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
      if (typeof provider.deleteCallGroup === "function") {
        await provider.deleteCallGroup({ groupId: existing.callerdeskGroupId }).catch(() => null);
      }
    }
    return res.status(200).json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to delete team" });
  }
};

export const updateMyAvailability = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { User } = req.tenantModels;
    const { TelephonyConfig } = getMasterModels();
    const { callAvailability, department, workingStatus = "" } = req.body || {};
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

    if ((callAvailability || workingStatus) && updated?.phone) {
      const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
      const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
      if (typeof provider.updateMemberStatus === "function") {
        await provider
          .updateMemberStatus({
            name: updated.name || updated.email,
            phone: updated.phone,
            availability: callAvailability || updated.callAvailability || "available",
            workingStatus,
          })
          .catch(() => null);
      }
    }

    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to update availability" });
  }
};

export const getMemberBreakStatus = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const rows =
      typeof provider.fetchMemberBreakStatus === "function"
        ? await provider.fetchMemberBreakStatus()
        : [];
    return res.status(200).json({ success: true, data: rows });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load member break status" });
  }
};

export const getVoicePrompts = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const prompts =
      typeof provider.fetchPrompts === "function" ? await provider.fetchPrompts() : [];
    return res.status(200).json({ success: true, data: prompts });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load voice prompts" });
  }
};

export const uploadVoicePrompt = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const { voiceClipType = "1", voiceClipUrl = "" } = req.body || {};
    if (!String(voiceClipUrl || "").trim()) {
      return res.status(400).json({ success: false, message: "Voice clip URL is required." });
    }
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const result = await provider.uploadVoicePrompt({ voiceClipType, voiceClipUrl });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to upload voice prompt" });
  }
};

export const getCallerDeskInsights = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const [dashboard, memberAnalysis, activityTrail, routingDetails] = await Promise.all([
      typeof provider.fetchDashboardSummary === "function" ? provider.fetchDashboardSummary().catch(() => null) : null,
      typeof provider.fetchMemberAnalysisReport === "function" ? provider.fetchMemberAnalysisReport().catch(() => []) : [],
      typeof provider.fetchActivityTrail === "function" ? provider.fetchActivityTrail().catch(() => []) : [],
      typeof provider.fetchRoutingDetails === "function" ? provider.fetchRoutingDetails().catch(() => []) : [],
    ]);
    return res.status(200).json({
      success: true,
      data: { dashboard, memberAnalysis, activityTrail, routingDetails },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load CallerDesk insights" });
  }
};

export const getCallGroupSchedule = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const data =
      typeof provider.fetchGroupSchedule === "function"
        ? await provider.fetchGroupSchedule(req.params.groupId)
        : null;
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load group schedule" });
  }
};

export const getCallerDeskContacts = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const data = typeof provider.fetchContacts === "function" ? await provider.fetchContacts() : [];
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load CallerDesk contacts" });
  }
};

export const syncLeadToCallerDeskContact = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const { phone = "", name = "", email = "", address = "" } = req.body || {};
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const data = await provider.addContact({ phone, name, email, address });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to sync contact" });
  }
};

export const initiateSingleLegMobileCall = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const { User } = req.tenantModels;
    const cfg = await TelephonyConfig.findOne({ organizationId, enabled: true }).lean();
    if (!cfg) {
      return res.status(400).json({ success: false, message: "Cloud Telephony is not configured." });
    }
    if (!String(cfg.virtualNumber || "").trim()) {
      return res.status(400).json({ success: false, message: "Virtual business number is not configured." });
    }
    const execUser = await User.findById(req.user?._id || req.user?.id).lean();
    const agentPhone = resolveExecutivePhone({ execUser, user: req.user, config: cfg });
    if (String(agentPhone).replace(/\D/g, "").length < 10) {
      return res.status(400).json({
        success: false,
        message: "No valid 10-digit executive phone found. Add your phone to your profile or set a Default Executive in Numbers & Teams.",
      });
    }
    const { customerPhone = "" } = req.body || {};
    if (String(customerPhone).replace(/\D/g, "").length < 10) {
      return res.status(400).json({ success: false, message: "Please enter a valid 10-digit customer phone number." });
    }
    const provider = getTelephonyProvider(cfg);
    const result = await provider.initiateSingleLegCall({
      agentPhone,
      customerPhone,
      virtualNumber: cfg.virtualNumber,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Single-leg call failed" });
  }
};

export const getCallerDeskNotifications = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const data =
      typeof provider.fetchNotificationSettings === "function"
        ? await provider.fetchNotificationSettings()
        : null;
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load notification settings" });
  }
};

export const updateCallerDeskNotifications = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const provider = getTelephonyProvider(cfg || { provider: "callerdesk" });
    const data = await provider.updateNotificationSettings(req.body || {});
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to update notification settings" });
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
        numberStatus: cfg?.numberStatus || (cfg?.virtualNumber ? "assigned" : "pending"),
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
    const { virtualNumber = "", cloudTelephony, ivrSystem, numberStatus } = req.body || {};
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
      const validStatuses = ["pending", "kyc_pending", "available", "assigned", "suspended", "released"];
      const resolvedNumStatus = validStatuses.includes(numberStatus) ? numberStatus : "assigned";
      const isNumEnabled = !["suspended", "released"].includes(resolvedNumStatus);
      await TelephonyConfig.findOneAndUpdate(
        { organizationId: org._id },
        {
          $set: {
            organizationId: org._id,
            tenantDbName: org.tenantDbName,
            provider: "callerdesk",
            mode: "reseller",
            enabled: isNumEnabled,
            numberStatus: resolvedNumStatus,
            virtualNumber: cleanVirtual,
            virtualNumberNormalized,
          },
        },
        { upsert: true }
      );
    } else if (numberStatus) {
      const validStatuses = ["pending", "kyc_pending", "available", "assigned", "suspended", "released"];
      if (validStatuses.includes(numberStatus)) {
        await TelephonyConfig.updateOne(
          { organizationId: org._id },
          {
            $set: {
              numberStatus,
              enabled: !["suspended", "released"].includes(numberStatus),
              ...(numberStatus === "released" ? { virtualNumber: "", virtualNumberNormalized: "" } : {}),
            },
          }
        );
      }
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

    const role = String(req.user?.role || "").toLowerCase();
    const isPrivileged =
      isSuperAdminUser(req) || role === "sales manager" || Boolean(req.user?.isOrgOwner);
    if (!isPrivileged && callRecord.salespersonId) {
      const reqUid = String(req.user?._id || req.user?.id || "");
      if (reqUid && String(callRecord.salespersonId) !== reqUid) {
        return res.status(403).json({
          success: false,
          message: "You do not have permission to access another executive's recording.",
        });
      }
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

export const getTelephonyUsage = async (req, res) => {
  try {
    const { CallRecord } = req.tenantModels;
    const { startDate, endDate } = req.query || {};
    const match = { source: "CloudTelephony" };
    if (startDate || endDate) {
      match.calledAt = {};
      if (startDate) {
        const s = new Date(startDate);
        if (!Number.isNaN(s.getTime())) match.calledAt.$gte = s;
      }
      if (endDate) {
        const e = new Date(`${endDate}T23:59:59.999Z`);
        if (!Number.isNaN(e.getTime())) match.calledAt.$lte = e;
      }
      if (!Object.keys(match.calledAt).length) delete match.calledAt;
    }

    const [agg] = await CallRecord.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          totalCalls: { $sum: 1 },
          connectedCalls: { $sum: { $cond: [{ $eq: ["$callStatus", "connected"] }, 1, 0] } },
          missedCalls: { $sum: { $cond: [{ $eq: ["$callStatus", "missed"] }, 1, 0] } },
          totalTalkSeconds: { $sum: { $ifNull: ["$duration", 0] } },
          totalDurationSeconds: {
            $sum: { $ifNull: ["$metadata.totalDuration", { $ifNull: ["$duration", 0] }] },
          },
          totalCoins: { $sum: { $ifNull: ["$metadata.coinDeducted", 0] } },
        },
      },
    ]);

    return res.status(200).json({
      success: true,
      data: agg || {
        totalCalls: 0,
        connectedCalls: 0,
        missedCalls: 0,
        totalTalkSeconds: 0,
        totalDurationSeconds: 0,
        totalCoins: 0,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to load telephony usage" });
  }
};

export const getMemberCallReports = async (req, res) => {
  try {
    const { CallRecord } = req.tenantModels;
    const { startDate, endDate, callType } = req.query || {};
    const match = { source: "CloudTelephony" };
    if (callType && callType !== "all") match.callType = callType;
    if (startDate || endDate) {
      match.calledAt = {};
      if (startDate) {
        const s = new Date(startDate);
        if (!Number.isNaN(s.getTime())) match.calledAt.$gte = s;
      }
      if (endDate) {
        const e = new Date(`${endDate}T23:59:59.999Z`);
        if (!Number.isNaN(e.getTime())) match.calledAt.$lte = e;
      }
      if (!Object.keys(match.calledAt).length) delete match.calledAt;
    }

    const rows = await CallRecord.aggregate([
      { $match: match },
      {
        $group: {
          _id: {
            salespersonId: "$salespersonId",
            salespersonName: { $ifNull: ["$salespersonName", "Unassigned"] },
          },
          totalCalls: { $sum: 1 },
          incomingCalls: { $sum: { $cond: [{ $eq: ["$callType", "incoming"] }, 1, 0] } },
          outgoingCalls: { $sum: { $cond: [{ $eq: ["$callType", "outgoing"] }, 1, 0] } },
          connectedCalls: { $sum: { $cond: [{ $eq: ["$callStatus", "connected"] }, 1, 0] } },
          missedCalls: { $sum: { $cond: [{ $eq: ["$callStatus", "missed"] }, 1, 0] } },
          failedCalls: { $sum: { $cond: [{ $eq: ["$callStatus", "not-connected"] }, 1, 0] } },
          totalTalkSeconds: { $sum: { $ifNull: ["$duration", 0] } },
          avgDurationSeconds: { $avg: { $ifNull: ["$duration", 0] } },
          totalCoins: { $sum: { $ifNull: ["$metadata.coinDeducted", 0] } },
        },
      },
      { $sort: { totalCalls: -1 } },
    ]);

    return res.status(200).json({
      success: true,
      data: rows.map((r) => ({
        salespersonId: r._id.salespersonId,
        salespersonName: r._id.salespersonName || "Unassigned",
        totalCalls: r.totalCalls,
        incomingCalls: r.incomingCalls,
        outgoingCalls: r.outgoingCalls,
        connectedCalls: r.connectedCalls,
        missedCalls: r.missedCalls,
        failedCalls: r.failedCalls,
        totalTalkSeconds: r.totalTalkSeconds,
        avgDurationSeconds: Math.round(r.avgDurationSeconds || 0),
        totalCoins: r.totalCoins || 0,
      })),
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: err.message || "Failed to generate member call reports",
    });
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
    let syncedMembers = 0;

    if (shouldSyncTeams && User && members.length > 0) {
      const existingUsers = await User.find({ status: "active" }).lean();
      const existingBy10 = new Map();
      for (const u of existingUsers) {
        const d = String(u.phone || "").replace(/\D/g, "");
        if (d.length >= 10) existingBy10.set(d.slice(-10), u);
      }

      for (const m of members) {
        const d = String(m.phone || "").replace(/\D/g, "");
        const last10 = d.length >= 10 ? d.slice(-10) : "";
        if (!last10 || existingBy10.has(last10)) continue;
        const created = await User.create({
          name: m.name || `Agent ${last10}`,
          email: m.email || undefined,
          phone: last10,
          role: "sales person",
          organizationId,
          status: "active",
          callAvailability: "available",
        }).catch(() => null);
        if (created) {
          existingBy10.set(last10, created);
          syncedMembers++;
        }
      }
    }

    if (shouldSyncTeams && callGroups.length > 0 && Team) {
      const users = User ? await User.find({ status: "active" }).select("_id phone").lean() : [];
      const userByLast10 = new Map();
      for (const u of users) {
        const d = String(u.phone || "").replace(/\D/g, "");
        if (d.length >= 10) userByLast10.set(d.slice(-10), u._id);
      }

      for (const grp of callGroups) {
        if (!grp.name) continue;
        let grpMembers = grp.members || [];
        if ((!grpMembers || grpMembers.length === 0) && grp.id && typeof provider.fetchCallGroupById === "function") {
          grpMembers = await provider.fetchCallGroupById(grp.id).catch(() => []);
        }
        const memberIds = [];
        for (const m of grpMembers) {
          const phone = String(m?.member_num || m?.mobile || m?.phone || m || "").replace(/\D/g, "");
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
              ...(grp.id ? { callerdeskGroupId: grp.id } : {}),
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
      data: { members, callGroups, syncedTeams, syncedMembers },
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

export const getSarvamConfig = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const sarvam = cfg?.sarvam || {};
    return res.status(200).json({
      success: true,
      data: {
        enabled: Boolean(sarvam.enabled),
        hasApiKey: Boolean(sarvam.apiKey),
        apiKeyMasked: sarvam.apiKey ? maskSecret(sarvam.apiKey) : "",
        orgId: sarvam.orgId || "",
        workspaceId: sarvam.workspaceId || "",
        appId: sarvam.appId || "",
        appVersion: Number(sarvam.appVersion) || 1,
        connectionId: sarvam.connectionId || "",
        agentPhoneNumber: sarvam.agentPhoneNumber || "",
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const upsertSarvamConfig = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const tenantDbName = req.organization?.tenantDbName || "";
    const { TelephonyConfig } = getMasterModels();
    const existing = await TelephonyConfig.findOne({ organizationId }).lean();
    const body = req.body || {};

    const nextSarvam = {
      enabled: body.enabled !== undefined ? Boolean(body.enabled) : Boolean(existing?.sarvam?.enabled),
      apiKey:
        body.apiKey && !String(body.apiKey).includes("••••")
          ? String(body.apiKey).trim()
          : existing?.sarvam?.apiKey || "",
      orgId: body.orgId !== undefined ? String(body.orgId).trim() : existing?.sarvam?.orgId || "",
      workspaceId:
        body.workspaceId !== undefined
          ? String(body.workspaceId).trim()
          : existing?.sarvam?.workspaceId || "",
      appId: body.appId !== undefined ? String(body.appId).trim() : existing?.sarvam?.appId || "",
      appVersion:
        body.appVersion !== undefined ? Number(body.appVersion) || 1 : existing?.sarvam?.appVersion || 1,
      connectionId:
        body.connectionId !== undefined
          ? String(body.connectionId).trim()
          : existing?.sarvam?.connectionId || "",
      agentPhoneNumber:
        body.agentPhoneNumber !== undefined
          ? String(body.agentPhoneNumber).trim()
          : existing?.sarvam?.agentPhoneNumber || "",
    };

    if (existing) {
      await TelephonyConfig.updateOne({ organizationId }, { $set: { sarvam: nextSarvam } });
    } else {
      await TelephonyConfig.create({
        organizationId,
        tenantDbName: tenantDbName || `tenant_${organizationId}`,
        virtualNumber: nextSarvam.agentPhoneNumber || "0000000000",
        enabled: false,
        sarvam: nextSarvam,
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        enabled: nextSarvam.enabled,
        hasApiKey: Boolean(nextSarvam.apiKey),
        apiKeyMasked: nextSarvam.apiKey ? maskSecret(nextSarvam.apiKey) : "",
        orgId: nextSarvam.orgId,
        workspaceId: nextSarvam.workspaceId,
        appId: nextSarvam.appId,
        appVersion: nextSarvam.appVersion,
        connectionId: nextSarvam.connectionId,
        agentPhoneNumber: nextSarvam.agentPhoneNumber,
      },
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to save Sarvam config" });
  }
};

export const listSarvamDeployments = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const sarvam = cfg?.sarvam || {};
    const apiKey = req.query.apiKey && !String(req.query.apiKey).includes("••••")
      ? String(req.query.apiKey).trim()
      : sarvam.apiKey;
    const orgId = String(req.query.orgId || sarvam.orgId || "").trim();
    const workspaceId = String(req.query.workspaceId || sarvam.workspaceId || "").trim();

    const deployments = await fetchSarvamDeployments({ apiKey, orgId, workspaceId });
    return res.status(200).json({ success: true, data: deployments });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to fetch Sarvam deployments" });
  }
};

export const launchSarvamOutbound = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { leadId = null, customerPhone = "", customerName = "" } = req.body || {};
    const host = req.get("host") || "";
    const fallbackProto = /localhost|127\.0\.0\.1/.test(host) ? req.protocol : "https";
    const baseWebhookUrl = (
      process.env.WEBHOOK_BASE_URL ||
      `${fallbackProto}://${host}`
    ).replace(/\/$/, "");
    const webhookUrl = `${baseWebhookUrl}/api/telephony/webhooks/sarvam/status`;

    const result = await triggerSarvamOutboundCall({
      organizationId,
      tenantModels: req.tenantModels,
      user: req.user,
      leadId,
      customerPhone,
      customerName,
      webhookUrl,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Sarvam outbound call failed" });
  }
};

export const sarvamStatusWebhook = async (req, res) => {
  try {
    const result = await handleSarvamWebhook(req.body || {});
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const syncSarvamCalls = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { startDate = "", endDate = "" } = req.body || {};
    const result = await syncSarvamInteractions({
      organizationId,
      tenantModels: req.tenantModels,
      startDate,
      endDate,
    });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to sync Sarvam calls" });
  }
};

export const streamSarvamRecording = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const interactionId = String(req.query.interactionId || "").trim();
    const { buffer, contentType } = await fetchSarvamRecording({ organizationId, interactionId });
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", buffer.length);
    return res.status(200).send(buffer);
  } catch (err) {
    return res.status(404).json({ success: false, message: err.message || "Recording not found" });
  }
};

export const getSarvamTranscript = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const interactionId = String(req.query.interactionId || "").trim();
    const callRecordId = String(req.query.callRecordId || "").trim();
    const data = await fetchSarvamTranscript({
      organizationId,
      tenantModels: req.tenantModels,
      interactionId,
      callRecordId,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return res.status(404).json({ success: false, message: err.message || "Transcript not found" });
  }
};

export const createSarvamDeploymentHandler = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const cfg = await TelephonyConfig.findOne({ organizationId }).lean();
    const sarvam = cfg?.sarvam || {};
    const body = req.body || {};
    const baseWebhookUrl = (
      process.env.WEBHOOK_BASE_URL ||
      `${req.protocol}://${req.get("host")}`
    ).replace(/\/$/, "");

    const data = await createSarvamDeployment({
      apiKey: body.apiKey || sarvam.apiKey,
      orgId: body.orgId || sarvam.orgId,
      workspaceId: body.workspaceId || sarvam.workspaceId,
      name: body.name,
      appId: body.appId || sarvam.appId,
      appVersion: body.appVersion || sarvam.appVersion || 1,
      connectionId: body.connectionId || sarvam.connectionId,
      agentPhoneNumber: body.agentPhoneNumber || sarvam.agentPhoneNumber,
      webhookUrl: body.webhookUrl || `${baseWebhookUrl}/api/telephony/webhooks/sarvam/status`,
    });

    return res.status(201).json({ success: true, data });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || "Failed to create Sarvam deployment" });
  }
};

export const getSarvamAgentSpec = async (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      config: SARVAM_AGENT_CONFIG,
      systemPrompt: SARVAM_SYSTEM_PROMPT,
      postCallPrompt: SARVAM_POST_CALL_PROMPT,
      postCallSchema: SARVAM_POST_CALL_SCHEMA,
      customTools: SARVAM_CUSTOM_TOOLS,
    },
  });
};
