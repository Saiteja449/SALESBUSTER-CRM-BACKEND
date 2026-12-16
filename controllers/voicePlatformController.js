import {
  listVoiceAgents,
  createVoiceAgent,
  updateVoiceAgent,
  deleteVoiceAgent,
  connectAgentToNumber,
  disconnectAgentNumber,
} from "../services/telephony/voiceAgentManagementService.js";
import {
  createVoiceCampaign,
  listVoiceCampaigns,
  getVoiceCampaignDetails,
  updateVoiceCampaignStatus,
  processVoiceCampaignTick,
} from "../services/telephony/voiceCampaignWorker.js";
import {
  getVoiceAgentsAnalytics,
  getVoiceUsageSummary,
} from "../services/telephony/voiceAnalyticsService.js";

function handleControllerError(res, err, fallbackMessage) {
  const statusCode = Number(err?.statusCode) || 400;
  return res.status(statusCode).json({
    success: false,
    code: err?.code || undefined,
    message: err?.message || fallbackMessage,
  });
}

// --- Agents ---
export const getAgents = async (req, res) => {
  try {
    const data = await listVoiceAgents(req.tenantModels);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to fetch voice agents.");
  }
};

export const postAgent = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const data = await createVoiceAgent(req.tenantModels, organizationId, req.body || {});
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to create voice agent.");
  }
};

export const putAgent = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const data = await updateVoiceAgent(req.tenantModels, organizationId, req.params.id, req.body || {});
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to update voice agent.");
  }
};

export const removeAgent = async (req, res) => {
  try {
    const data = await deleteVoiceAgent(req.tenantModels, req.params.id);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to delete voice agent.");
  }
};

export const connectNumberToAgent = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const data = await connectAgentToNumber(
      req.tenantModels,
      organizationId,
      req.params.id,
      req.body || {}
    );
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to connect phone number to agent.");
  }
};

export const disconnectNumberFromAgent = async (req, res) => {
  try {
    const data = await disconnectAgentNumber(req.tenantModels, req.params.id);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to disconnect phone number.");
  }
};

// --- Campaigns ---
export const getCampaigns = async (req, res) => {
  try {
    const data = await listVoiceCampaigns(req.tenantModels);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to fetch voice campaigns.");
  }
};

export const postCampaign = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const userId = req.user?._id || req.user?.id || null;
    const data = await createVoiceCampaign(req.tenantModels, organizationId, userId, req.body || {});
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to create voice campaign.");
  }
};

export const getCampaignById = async (req, res) => {
  try {
    const data = await getVoiceCampaignDetails(req.tenantModels, req.params.id);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to fetch campaign details.");
  }
};

export const startCampaign = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const data = await updateVoiceCampaignStatus(req.tenantModels, req.params.id, "running");
    const baseWebhookUrl = (
      process.env.WEBHOOK_BASE_URL ||
      `${req.protocol}://${req.get("host")}`
    ).replace(/\/$/, "");
    await processVoiceCampaignTick({
      tenantModels: req.tenantModels,
      organizationId,
      webhookUrl: `${baseWebhookUrl}/api/telephony/webhooks/sarvam/status`,
    }).catch(() => {});
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to start voice campaign.");
  }
};

export const pauseCampaign = async (req, res) => {
  try {
    const data = await updateVoiceCampaignStatus(req.tenantModels, req.params.id, "paused");
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to pause voice campaign.");
  }
};

export const cancelCampaign = async (req, res) => {
  try {
    const data = await updateVoiceCampaignStatus(req.tenantModels, req.params.id, "cancelled");
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to cancel voice campaign.");
  }
};

// --- Analytics & Usage ---
export const getAnalytics = async (req, res) => {
  try {
    const data = await getVoiceAgentsAnalytics({
      tenantModels: req.tenantModels,
      startDate: String(req.query.startDate || ""),
      endDate: String(req.query.endDate || ""),
      agentId: String(req.query.agentId || ""),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to fetch voice agent analytics.");
  }
};

export const getUsage = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const days = Number(req.query.days) || 30;
    const data = await getVoiceUsageSummary({
      organizationId,
      tenantModels: req.tenantModels,
      days,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to fetch voice usage summary.");
  }
};
