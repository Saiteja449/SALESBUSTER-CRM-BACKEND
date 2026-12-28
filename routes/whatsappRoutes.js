import express from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import {
  getStatus,
  logoutClient,
  getConversations,
  getMessages,
  sendMessage,
  sendDocumentMessage,
  toggleAI,
  getGlobalSettings,
  updateGlobalSettings,
  testAI,
  getTestAIHistory,
  summarizeConversation,
  getTeamWhatsAppStatuses,
  getApprovedTemplatesForChat,
  sendTemplateToLead,
  getApprovedTemplatesForWebhook,
  sendTemplateByWebhook,
  markWhatsappConversationRead,
} from "../controllers/whatsappController.js";
import {
  onboardCoexistenceAccount,
  disconnectCoexistenceAccount,
  getCoexistenceStatus,
  triggerCoexistenceSync,
} from "../controllers/whatsappCoexistenceController.js";
import { extractLiveVoiceDetails } from "../controllers/managerLiveVoiceController.js";
import { protect, requireCrmAccount, requireManagerOrOwner } from "../middleware/authMiddleware.js";
import { getMasterModels } from "../services/tenantManager.js";
import { requireChannelAccess } from "../services/channelConnectionService.js";

const router = express.Router();

// Ensure uploads/documents directory exists
const docUploadDir = path.resolve(process.cwd(), "uploads", "documents");
if (!fs.existsSync(docUploadDir)) {
  fs.mkdirSync(docUploadDir, { recursive: true });
}

// Multer Storage Configuration for WhatsApp Documents (PDF / Word DOCX / DOC)
const docStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, docUploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, `doc-${uniqueSuffix}${ext}`);
  },
});

// Strictly allow PDF and Word documents up to 25MB
const docFilter = (req, file, cb) => {
  const allowedExts = [".pdf", ".docx", ".doc"];
  const ext = path.extname(file.originalname || "").toLowerCase();
  const allowedMimes = [
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
    "application/octet-stream",
  ];

  if (allowedExts.includes(ext) || allowedMimes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Invalid file type. Only PDF and Word documents (.pdf, .docx, .doc) are permitted."));
  }
};

const documentMulter = multer({
  storage: docStorage,
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB limit
  fileFilter: docFilter,
});

// Multer Storage Configuration for Live Voice Recordings (.m4a, .mp3, .wav, etc.)
const voiceUploadDir = path.resolve(process.cwd(), "uploads", "voice");
if (!fs.existsSync(voiceUploadDir)) {
  fs.mkdirSync(voiceUploadDir, { recursive: true });
}

const voiceStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, voiceUploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname || "") || ".m4a";
    cb(null, `voice-${uniqueSuffix}${ext}`);
  },
});

const voiceMulter = multer({
  storage: voiceStorage,
  limits: { fileSize: 30 * 1024 * 1024 }, // 30 MB max
});

// Middleware wrapper for document upload
const handleDocumentUpload = (req, res, next) => {
  documentMulter.fields([
    { name: "file", maxCount: 1 },
    { name: "document", maxCount: 1 },
  ])(req, res, (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          success: false,
          message: "File too large. Maximum document size is 25 MB.",
        });
      }
      return res.status(400).json({
        success: false,
        message: err.message || "File upload error",
      });
    }

    // Normalize req.file from fields
    if (!req.file) {
      req.file = req.files?.file?.[0] || req.files?.document?.[0] || null;
    }
    next();
  });
};

// Webhook authentication using Organization webhookKey (x-webhook-secret / x-api-key header or query param)
const authenticateWebhook = async (req, res, next) => {
  const secretOrKey =
    req.headers["x-webhook-secret"] ||
    req.headers["x-api-key"] ||
    req.query?.secret ||
    req.query?.apiKey;

  if (!secretOrKey || typeof secretOrKey !== "string") {
    return res.status(401).json({
      success: false,
      code: "WEBHOOK_AUTH_REQUIRED",
      message:
        "Missing webhook secret. Please pass your Organization Webhook Secret in the 'x-webhook-secret' (or 'x-api-key') header.",
    });
  }

  try {
    const { Organization } = getMasterModels();
    const org = await Organization.findOne({ webhookKey: secretOrKey.trim() });
    if (!org?.tenantDbName) {
      return res.status(401).json({
        success: false,
        code: "INVALID_WEBHOOK_SECRET",
        message:
          "Invalid webhook secret. Please copy the latest Organization Webhook Secret from CRM Settings → Integrations.",
      });
    }

    req.organization = org;
    req.tenantDbName = org.tenantDbName;
    const { getTenantModels } = await import("../services/tenantManager.js");
    req.tenantModels = await getTenantModels(org.tenantDbName);
    return next();
  } catch (err) {
    console.error("[WhatsApp Webhook Auth error]:", err);
    return res.status(500).json({
      success: false,
      code: "WEBHOOK_AUTH_ERROR",
      message: "Unable to verify webhook credentials right now. Please try again.",
    });
  }
};

// Public/External Organization Webhooks: List & Send Approved WhatsApp Template Messages
router.get(
  "/webhook/templates",
  authenticateWebhook,
  requireChannelAccess("whatsapp"),
  getApprovedTemplatesForWebhook
);
router.post(
  "/webhook/send-template",
  authenticateWebhook,
  requireChannelAccess("whatsapp"),
  sendTemplateByWebhook
);

// Standard authenticated CRM routes
router.use(protect);
router.use(requireCrmAccount);

// Internal CRM Chat only (JWT authenticated, subject to Meta 24-hour customer service window)
router.post(
  "/send-document",
  requireChannelAccess("whatsapp"),
  handleDocumentUpload,
  sendDocumentMessage
);
router.post(
  "/message/send-document",
  requireChannelAccess("whatsapp"),
  handleDocumentUpload,
  sendDocumentMessage
);

// Settings & Controls (Mutations restricted to manager/admin)
router.get("/settings", getGlobalSettings);
router.post("/settings", requireManagerOrOwner, updateGlobalSettings);

// Official Meta Cloud API Coexistence Endpoints (Restricted to manager/admin)
router.post("/coexistence/onboard", requireManagerOrOwner, onboardCoexistenceAccount);
router.post("/coexistence/disconnect", requireManagerOrOwner, disconnectCoexistenceAccount);
router.get("/coexistence/status", getCoexistenceStatus);
router.post("/coexistence/sync", requireManagerOrOwner, requireChannelAccess("whatsapp"), triggerCoexistenceSync);

// WhatsApp Line Status & Logout (Official Meta Cloud API)
router.get("/status", getStatus);
router.post("/logout", requireManagerOrOwner, logoutClient);

// Chats and Messages
router.get("/conversations", getConversations);
router.get("/conversation/:leadId", getMessages);
router.patch("/conversation/:leadId/read", markWhatsappConversationRead);
router.post("/message/send", requireChannelAccess("whatsapp"), sendMessage);
router.get("/templates", getApprovedTemplatesForChat);
router.post("/template/send", requireChannelAccess("whatsapp"), sendTemplateToLead);

// AI Features
router.post("/conversation/:leadId/summarize", summarizeConversation);
router.get("/team-status", requireManagerOrOwner, getTeamWhatsAppStatuses);

// AI Automation Toggle
router.post("/ai/toggle", toggleAI);

// Testing Route (Restricted to managers/admins)
router.post("/test-ai", requireManagerOrOwner, testAI);
router.get("/test-ai", requireManagerOrOwner, getTestAIHistory);

router.post(
  "/manager/live-voice-extract",
  requireManagerOrOwner,
  voiceMulter.single("audio"),
  extractLiveVoiceDetails
);

export default router;
