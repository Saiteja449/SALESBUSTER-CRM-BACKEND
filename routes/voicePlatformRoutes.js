import express from "express";
import {
  getAgents,
  postAgent,
  putAgent,
  removeAgent,
  connectNumberToAgent,
  disconnectNumberFromAgent,
  getCampaigns,
  postCampaign,
  getCampaignById,
  startCampaign,
  pauseCampaign,
  cancelCampaign,
  getAnalytics,
  getUsage,
  getLocalKnowledgeBase,
  saveLocalKnowledgeBase,
  listKnowledgeBases,
  createKnowledgeBase,
  syncLocalKbToSarvam,
} from "../controllers/voicePlatformController.js";

const router = express.Router();

// Agents & Number Connections
router.get("/agents", getAgents);
router.post("/agents", postAgent);
router.put("/agents/:id", putAgent);
router.delete("/agents/:id", removeAgent);
router.post("/agents/:id/connect-number", connectNumberToAgent);
router.post("/agents/:id/disconnect-number", disconnectNumberFromAgent);

// Outbound Call Campaigns
router.get("/campaigns", getCampaigns);
router.post("/campaigns", postCampaign);
router.get("/campaigns/:id", getCampaignById);
router.post("/campaigns/:id/start", startCampaign);
router.post("/campaigns/:id/pause", pauseCampaign);
router.post("/campaigns/:id/cancel", cancelCampaign);

// Analytics & Usage Metering
router.get("/analytics", getAnalytics);
router.get("/usage", getUsage);

// Knowledge Base (CRM + Sarvam KB API)
router.get("/kb/local", getLocalKnowledgeBase);
router.put("/kb/local", saveLocalKnowledgeBase);
router.get("/kb", listKnowledgeBases);
router.post("/kb", createKnowledgeBase);
router.post("/kb/:kbId/sync", syncLocalKbToSarvam);

export default router;
