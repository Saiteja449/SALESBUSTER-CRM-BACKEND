import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  listVoiceAgents,
  createVoiceAgent,
  updateVoiceAgent,
  deleteVoiceAgent,
  connectAgentToNumber,
  disconnectAgentNumber,
} from "../services/telephony/voiceAgentManagementService.js";
import {
  listSarvamKnowledgeBases,
  createSarvamKnowledgeBase,
  uploadSarvamKnowledgeBaseFile,
} from "../services/telephony/sarvamVoiceAgentService.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCAL_KB_PATH = path.resolve(__dirname, "../data/salesbuster_kb_2026-12-16.md");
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

// --- Knowledge Base (CRM + Sarvam KB API) ---
export const getLocalKnowledgeBase = async (req, res) => {
  try {
    const content = fs.existsSync(LOCAL_KB_PATH)
      ? fs.readFileSync(LOCAL_KB_PATH, "utf-8")
      : "";
    return res.status(200).json({
      success: true,
      data: {
        filename: "salesbuster_kb_2026-12-16.md",
        content,
      },
    });
  } catch (err) {
    return handleControllerError(res, err, "Failed to read knowledge base.");
  }
};

export const saveLocalKnowledgeBase = async (req, res) => {
  try {
    const content = String(req.body?.content || "");
    if (!content.trim()) {
      return res.status(400).json({ success: false, message: "Knowledge base content cannot be empty." });
    }
    fs.mkdirSync(path.dirname(LOCAL_KB_PATH), { recursive: true });
    fs.writeFileSync(LOCAL_KB_PATH, content, "utf-8");
    return res.status(200).json({
      success: true,
      message: "CRM knowledge base updated. Live tool searches now use the new content.",
      data: { filename: "salesbuster_kb_2026-12-16.md", size: content.length },
    });
  } catch (err) {
    return handleControllerError(res, err, "Failed to save knowledge base.");
  }
};

export const listKnowledgeBases = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const data = await listSarvamKnowledgeBases({ organizationId });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to list Sarvam knowledge bases.");
  }
};

export const createKnowledgeBase = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const data = await createSarvamKnowledgeBase({
      organizationId,
      kbName: req.body?.kbName || req.body?.kb_name,
      description: req.body?.description || "",
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to create Sarvam knowledge base.");
  }
};

export const syncLocalKbToSarvam = async (req, res) => {
  try {
    const organizationId = req.organization?._id || req.user?.organizationId;
    const kbId = req.params.kbId;
    const content =
      req.body?.content !== undefined
        ? String(req.body.content)
        : fs.existsSync(LOCAL_KB_PATH)
        ? fs.readFileSync(LOCAL_KB_PATH, "utf-8")
        : "";
    const data = await uploadSarvamKnowledgeBaseFile({
      organizationId,
      kbId,
      filename: "salesbuster_kb_2026-12-16.md",
      content,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return handleControllerError(res, err, "Failed to sync knowledge base to Sarvam.");
  }
};
