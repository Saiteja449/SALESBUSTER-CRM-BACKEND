import express from "express";
import multer from "multer";
import { protect, requireCrmAccount } from "../middleware/authMiddleware.js";
import {
  getCloudStatus,
  disconnectCloudAccount,
  syncTemplates,
  getTemplates,
  createTemplate,
  deleteTemplate,
  estimateAudience,
  getAudienceBatches,
} from "../controllers/whatsappCloudController.js";
import {
  createCampaign,
  getCampaigns,
  getCampaignById,
  startCampaign,
  pauseCampaign,
  resumeCampaign,
  cancelCampaign,
  retryFailedRecipients,
  rescheduleCampaign,
  getCampaignRecipients,
  getCampaignAnalytics,
} from "../controllers/whatsappCampaignController.js";

import { requireAddon } from "../middleware/addonMiddleware.js";

const router = express.Router();

// Role-based authorization guard for administrative actions
const requireManagerOrOwner = (req, res, next) => {
  if (
    req.user?.role === "sales manager" ||
    req.user?.role === "super_admin" ||
    req.user?.isOrgOwner
  ) {
    return next();
  }
  return res.status(403).json({
    success: false,
    message: "Access forbidden: Manager or Administrator privileges required",
  });
};

// Memory upload handler for template sample media files (Image, Video, Document)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 }, // 100MB max
});

// Account setup and message templates also power basic automations, so they are
// available on every plan. Bulk audience and campaign operations stay gated.
router.use(protect);
router.use(requireCrmAccount);
router.use(requireManagerOrOwner);

// 1. Account & Health (Configuration restricted to manager/admin)
router.get("/status", requireManagerOrOwner, getCloudStatus);
router.post("/disconnect", requireManagerOrOwner, disconnectCloudAccount);

// 2. Templates (Mutations restricted to manager/admin)
router.get("/templates", getTemplates);
router.post(
  "/templates",
  requireManagerOrOwner,
  upload.single("sampleFile"),
  createTemplate
);
router.delete("/templates/:id", requireManagerOrOwner, deleteTemplate);
router.post("/templates/sync", requireManagerOrOwner, syncTemplates);

// 3. Audience Estimation & Batches
router.post("/audience/estimate", requireAddon("whatsappCampaigns"), estimateAudience);
router.get("/audience/batches", requireAddon("whatsappCampaigns"), getAudienceBatches);

// 4. Campaigns CRUD & Lifecycle (Mutations restricted to manager/admin)
router.get("/campaigns", requireAddon("whatsappCampaigns"), getCampaigns);
router.post("/campaigns", requireAddon("whatsappCampaigns"), createCampaign);
router.get("/campaigns/:id", requireAddon("whatsappCampaigns"), getCampaignById);
router.post("/campaigns/:id/start", requireAddon("whatsappCampaigns"), startCampaign);
router.post("/campaigns/:id/pause", requireAddon("whatsappCampaigns"), pauseCampaign);
router.post("/campaigns/:id/resume", requireAddon("whatsappCampaigns"), resumeCampaign);
router.post("/campaigns/:id/cancel", requireAddon("whatsappCampaigns"), cancelCampaign);
router.post(
  "/campaigns/:id/retry-failed",
  requireAddon("whatsappCampaigns"),
  retryFailedRecipients
);
router.post(
  "/campaigns/:id/reschedule",
  requireAddon("whatsappCampaigns"),
  rescheduleCampaign
);

// 5. Recipients & Analytics
router.get("/campaigns/:id/recipients", requireAddon("whatsappCampaigns"), getCampaignRecipients);
router.get("/campaigns/:id/analytics", requireAddon("whatsappCampaigns"), getCampaignAnalytics);

export default router;
