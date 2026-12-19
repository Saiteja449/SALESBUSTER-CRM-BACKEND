import express from "express";
import multer from "multer";
import fs from "fs";
import path from "path";
import { randomUUID } from "node:crypto";
import {
  getLeads,
  getLeadById,
  getPaginatedLeads,
  createLead,
  updateLead,
  deleteLead,
  updateStatusByWebhook,
  analyzeRecording,
  uploadRecordingForLead,
  importExcelLeads,
  bulkAssignLeads,
  handleMissedCall,
  handleInboundCall,
  migrateLegacyOldLeads,
} from "../controllers/leadController.js";
import { protect, requireCrmAccount } from "../middleware/authMiddleware.js";
import { validateRequest } from "../middleware/validateRequest.js";
import { createLeadSchema } from "../schemas/leadSchemas.js";
import { enforceTrialLimits } from "../middleware/trialLimitMiddleware.js";
import { canRecordCalls } from "../services/callRecordingSeats.js";
import { CALL_AUDIO_DIRECTORY } from "../services/callRecordingRetention.js";

const router = express.Router();

const uploadDir = "uploads/";
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    // Sanitize the filename to remove spaces and special characters that cause % encoding issues
    const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, "_");
    cb(null, Date.now() + "-" + sanitizedName);
  },
});

// Multer instance for audio recording uploads (25MB limit + audio MIME filter)
const recordingMulter = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => {
      fs.mkdir(CALL_AUDIO_DIRECTORY, { recursive: true }, (error) => callback(error, CALL_AUDIO_DIRECTORY));
    },
    filename: (_req, file, callback) => {
      const name = file.originalname.replace(/[^a-zA-Z0-9.\-_]/g, "_");
      callback(null, `${Date.now()}-${randomUUID()}-${name}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB max
  fileFilter: (req, file, cb) => {
    if (!req.callRecordingEnabled) return cb(null, false);
    const isAudioMime = file.mimetype && file.mimetype.startsWith("audio/");
    const isAudioExt = /\.(mp3|wav|m4a|ogg|webm|aac|flac|mp4|opus)$/i.test(
      file.originalname
    );
    if (isAudioMime || isAudioExt) {
      cb(null, true);
    } else {
      cb(new Error("Invalid file type. Only audio recordings are permitted."));
    }
  },
});

// Multer instance for Excel / CSV lead imports (10MB limit + spreadsheet MIME filter)
const excelMulter = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max
  fileFilter: (req, file, cb) => {
    const allowedExtensions = /\.(xlsx|xls|csv)$/i.test(file.originalname);
    const allowedMimes = [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-excel",
      "text/csv",
      "application/csv",
      "text/plain",
      "application/octet-stream",
    ];
    if (allowedExtensions || allowedMimes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Invalid file type. Only .xlsx, .xls, and .csv files are permitted."));
    }
  },
});

// Middleware wrappers to handle multer validation and limit errors cleanly (400 Bad Request)
const handleRecordingUpload = async (req, res, next) => {
  if (!req.is("multipart/form-data")) return next();
  const ct = req.headers["content-type"];
  if (typeof ct === "string" && ct.toLowerCase().includes("multipart/form-data")) {
    // Quote unquoted boundary values containing '=' (e.g. legacy Android boundary===SalesBusterBoundary...)
    req.headers["content-type"] = ct.replace(
      /boundary=([^";\s]*=[^";\s]*)/i,
      'boundary="$1"'
    );
  }
  req.callRecordingEnabled = await canRecordCalls(req);
  recordingMulter.single("recording")(req, res, (err) => {
    if (err) {
      console.error("[UploadRecording] Multer error:", {
        method: req.method,
        url: req.originalUrl,
        contentType: req.headers["content-type"],
        message: err.message,
      });
      return res.status(400).json({ success: false, message: err.message });
    }
    if (req.originalUrl?.includes("/recordings")) {
      console.log("[UploadRecording] Incoming request:", {
        method: req.method,
        url: req.originalUrl,
        contentType: req.headers["content-type"],
        hasFile: Boolean(req.file),
        fileName: req.file?.originalname || null,
        fileSize: req.file?.size || 0,
        bodyKeys: req.body ? Object.keys(req.body) : [],
      });
    }
    next();
  });
};

const requireRecordingSeat = async (req, res, next) => {
  if (await canRecordCalls(req)) return next();
  return res.status(403).json({
    code: "CALL_RECORDING_SEAT_REQUIRED",
    message: "Ask your manager to assign you a call recording seat.",
  });
};

const requireRecordingAnalysisAccess = (req, res, next) =>
  req.user?.role === "sales person" ? requireRecordingSeat(req, res, next) : next();

const handleExcelUpload = (req, res, next) => {
  excelMulter.single("file")(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
    next();
  });
};

// 1. Bulk import, bulk assign & legacy migration (Protected)
router.post("/import-excel", protect, requireCrmAccount, enforceTrialLimits("leads"), handleExcelUpload, importExcelLeads);
router.patch("/bulk-assign", protect, requireCrmAccount, bulkAssignLeads);
router.post("/migrate-old-leads", protect, requireCrmAccount, migrateLegacyOldLeads);

// 2. Leads listing & creation (Protected)
router
  .route("/")
  .get(protect, requireCrmAccount, getLeads)
  .post(
    protect,
    requireCrmAccount,
    enforceTrialLimits("leads"),
    handleRecordingUpload,
    validateRequest(createLeadSchema),
    createLead
  );

// 3. Paginated leads (Protected)
router.route("/paginated").get(protect, requireCrmAccount, getPaginatedLeads);

// 4. External status webhook (Public integration endpoint, protected by secret verification)
router.post("/webhook/status", updateStatusByWebhook);

// 5. Missed Call Background Handler (Protected - Auto-schedules in Today's Follow-up & sends WhatsApp)
router.post("/missed-call", protect, requireCrmAccount, enforceTrialLimits("leads"), handleMissedCall);

// 6. Inbound Call Lead Handler (Protected - Auto-resolves/reassigns to receiving sales rep)
router.post("/inbound-call", protect, requireCrmAccount, enforceTrialLimits("leads"), handleInboundCall);

// 6. Individual lead management & recording operations (Protected)
router
  .route("/:id")
  .get(protect, requireCrmAccount, getLeadById)
  .put(protect, requireCrmAccount, handleRecordingUpload, updateLead)
  .delete(protect, requireCrmAccount, deleteLead);

router.post(
  "/:id/recordings",
  protect,
  requireCrmAccount,
  requireRecordingSeat,
  handleRecordingUpload,
  uploadRecordingForLead
);

router.post("/:id/analyze-recording/:recordingId", protect, requireCrmAccount, requireRecordingAnalysisAccess, analyzeRecording);

export default router;
