import express from "express";
import multer from "multer";
import fs from "fs";
import path from "path";
import {
  provisionOrganization,
  getOrganizations,
  getOrganizationById,
  updateOrganizationSeats,
  renewSubscription,
  toggleStatus,
  resendWelcomeEmail,
  updateOrganizationWhatsAppLimit,
  updateOrganizationAddons,
  updateOrganizationAddonDates,
  updateOrganizationSubscriptionDates,
  getMyOrganization,
  getMyAISettings,
  updateMyAISettings,
  uploadKnowledgeDoc,
  deleteKnowledgeDoc,
  getOrgAISettings,
  updateOrgAISettings,
  upgradeGuestOrganization,
  uploadOrgKnowledgeDoc,
  deleteOrgKnowledgeDoc,
  getOrganizationServices,
  getOrganizationSettings,
  uploadServiceImage,
  regenerateWebhookKey,
  deleteOrganization,
  getMyOrgConfig,
  updateMyOrgConfig,
  resetMyOrgConfigSection,
} from "../controllers/organizationController.js";
import { protect, verifySuperAdmin } from "../middleware/authMiddleware.js";

const router = express.Router();

// Multer storage for knowledge base document uploads
const uploadDir = "uploads/knowledge/";
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const sanitized = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, "_");
    cb(null, `${Date.now()}-${sanitized}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB max
});

// Multer storage for service images
const serviceUploadDir = "uploads/services/";
if (!fs.existsSync(serviceUploadDir)) {
  fs.mkdirSync(serviceUploadDir, { recursive: true });
}

const serviceStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, serviceUploadDir);
  },
  filename: function (req, file, cb) {
    const sanitized = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, "_");
    cb(null, `svc_${Date.now()}_${sanitized}`);
  },
});

const uploadServiceImageMulter = multer({
  storage: serviceStorage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith("image/")) {
      cb(null, true);
    } else {
      cb(new Error("Only image files (JPG, PNG, WEBP) are allowed!"), false);
    }
  },
});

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

// Organization Owner Profile (Read-only view for current tenant owner)
router.get("/my-org", protect, getMyOrganization);
router.get("/my-org/config", protect, getMyOrgConfig);
router.put("/my-org/config", protect, requireManagerOrOwner, updateMyOrgConfig);
router.post(
  "/my-org/config/reset/:section",
  protect,
  requireManagerOrOwner,
  resetMyOrgConfigSection,
);
router.post(
  "/my-org/regenerate-webhook-key",
  protect,
  requireManagerOrOwner,
  regenerateWebhookKey,
);

// Tenant AI Settings & Knowledge Base (Tenant Owner / Sales Manager)
router.get("/my-org/ai-settings", protect, getMyAISettings);
router.put("/my-org/ai-settings", protect, requireManagerOrOwner, updateMyAISettings);
router.post(
  "/my-org/knowledge-base/upload",
  protect,
  requireManagerOrOwner,
  upload.single("file"),
  uploadKnowledgeDoc,
);
router.delete(
  "/my-org/knowledge-base/:docId",
  protect,
  requireManagerOrOwner,
  deleteKnowledgeDoc,
);

// Service Image Upload Endpoints
router.post(
  "/my-org/services/upload-image",
  protect,
  requireManagerOrOwner,
  uploadServiceImageMulter.any(),
  uploadServiceImage,
);
router.post(
  "/services/upload-image",
  protect,
  requireManagerOrOwner,
  uploadServiceImageMulter.any(),
  uploadServiceImage,
);

// Mobile App Friendly Organization Endpoints
router.get("/services", protect, getOrganizationServices);
router.get("/settings", protect, getOrganizationSettings);

// Super Admin APIs (For Super Admin Portal)
// Provisioning an organization with super admin token verification
router.post("/", verifySuperAdmin, provisionOrganization);
router.post("/provision", verifySuperAdmin, provisionOrganization);
router.get("/", verifySuperAdmin, getOrganizations);
router.get("/:id", verifySuperAdmin, getOrganizationById);
router.put("/:id/seats", verifySuperAdmin, updateOrganizationSeats);
router.put("/:id/renew", verifySuperAdmin, renewSubscription);
router.patch("/:id/status", verifySuperAdmin, toggleStatus);
router.post("/:id/resend-welcome", verifySuperAdmin, resendWelcomeEmail);
router.put("/:id/whatsapp-limit", verifySuperAdmin, updateOrganizationWhatsAppLimit);
router.put("/:id/addons", verifySuperAdmin, updateOrganizationAddons);
router.put("/:id/addons/dates", verifySuperAdmin, updateOrganizationAddonDates);
router.put("/:id/subscription-dates", verifySuperAdmin, updateOrganizationSubscriptionDates);
router.post("/:id/upgrade-guest", verifySuperAdmin, upgradeGuestOrganization);

// Super Admin AI Settings & Knowledge Base APIs
router.get("/:id/ai-settings", verifySuperAdmin, getOrgAISettings);
router.put("/:id/ai-settings", verifySuperAdmin, updateOrgAISettings);
router.post(
  "/:id/knowledge-base/upload",
  verifySuperAdmin,
  upload.single("file"),
  uploadOrgKnowledgeDoc,
);
router.delete(
  "/:id/knowledge-base/:docId",
  verifySuperAdmin,
  deleteOrgKnowledgeDoc,
);
router.delete("/:id", verifySuperAdmin, deleteOrganization);

export default router;
