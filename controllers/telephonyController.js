import { getMasterModels } from "../services/tenantManager.js";
import {
  initiateClickToCall,
  handleInboundCallWebhook,
  handleStatusCallWebhook,
  syncExotelCalls,
} from "../services/telephony/telephonyService.js";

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
      syncInfo = await syncExotelCalls({ organizationId, tenantModels: req.tenantModels }).catch((e) => ({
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
      page = 1,
      limit = 25,
    } = req.query;

    const query = {};
    if (callType && callType !== "all") query.callType = callType;
    if (callStatus && callStatus !== "all") query.callStatus = callStatus;
    if (salespersonId && salespersonId !== "all") query.salespersonId = salespersonId;
    if (leadId) query.leadId = leadId;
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

export const getTelephonyConfig = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const { TelephonyConfig } = getMasterModels();
    const config = await TelephonyConfig.findOne({ organizationId }).lean();

    if (!config) {
      return res.status(200).json({
        success: true,
        data: {
          provider: "exotel",
          enabled: true,
          virtualNumber: "",
          exotelSubdomain: "api.exotel.com",
          exotelAccountSid: "",
          exotelApiKey: "",
          exotelApiToken: "",
          recordingEnabled: true,
          missedCallAutoFollowup: true,
          fallbackExecutiveId: null,
        },
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        ...config,
        exotelApiKey: maskSecret(config.exotelApiKey),
        exotelApiToken: maskSecret(config.exotelApiToken),
        hasCredentials: Boolean(config.exotelAccountSid && config.exotelApiKey && config.exotelApiToken),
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
      provider = "exotel",
      enabled = true,
      virtualNumber,
      exotelSubdomain = "api.exotel.com",
      exotelAccountSid = "",
      exotelApiKey = "",
      exotelApiToken = "",
      exotelAppId = "",
      recordingEnabled = true,
      missedCallAutoFollowup = true,
      fallbackExecutiveId = null,
    } = req.body || {};

    if (!virtualNumber || !String(virtualNumber).trim()) {
      return res.status(400).json({ success: false, message: "Virtual number (Exophone) is required." });
    }

    const cleanVirtual = String(virtualNumber).trim();
    const virtualDigits = cleanVirtual.replace(/\D/g, "");
    const virtualNumberNormalized = virtualDigits.length >= 10 ? virtualDigits.slice(-10) : virtualDigits;

    const existing = await TelephonyConfig.findOne({ organizationId });
    const updatePayload = {
      organizationId,
      tenantDbName,
      provider,
      enabled: true,
      virtualNumber: cleanVirtual,
      virtualNumberNormalized,
      exotelSubdomain: String(exotelSubdomain || "api.exotel.com").trim(),
      exotelAccountSid: String(exotelAccountSid || existing?.exotelAccountSid || "").trim(),
      exotelAppId: String(exotelAppId || existing?.exotelAppId || "").trim(),
      recordingEnabled: Boolean(recordingEnabled),
      missedCallAutoFollowup: Boolean(missedCallAutoFollowup),
      fallbackExecutiveId: fallbackExecutiveId || null,
    };

    if (exotelApiKey && !String(exotelApiKey).includes("••••")) {
      updatePayload.exotelApiKey = String(exotelApiKey).trim();
    } else if (existing?.exotelApiKey) {
      updatePayload.exotelApiKey = existing.exotelApiKey;
    }

    if (exotelApiToken && !String(exotelApiToken).includes("••••")) {
      updatePayload.exotelApiToken = String(exotelApiToken).trim();
    } else if (existing?.exotelApiToken) {
      updatePayload.exotelApiToken = existing.exotelApiToken;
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
        exotelApiKey: maskSecret(saved.exotelApiKey),
        exotelApiToken: maskSecret(saved.exotelApiToken),
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || "Failed to save telephony config" });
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
    const providerName = req.params.provider || "exotel";
    const result = await handleInboundCallWebhook({
      providerName,
      payload: req.body || {},
      query: req.query || {},
    });
    if (String(req.query?.format || "").toLowerCase() === "text") {
      const numbers = Array.isArray(result.destination_numbers)
        ? result.destination_numbers.filter(Boolean).join(",")
        : result.destination || "";
      return res.status(numbers ? 200 : 404).type("text/plain").send(numbers);
    }
    return res.status(result.status || 200).json(result);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const statusWebhook = async (req, res) => {
  try {
    const providerName = req.params.provider || "exotel";
    const result = await handleStatusCallWebhook({
      providerName,
      payload: req.body || {},
      query: req.query || {},
    });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
