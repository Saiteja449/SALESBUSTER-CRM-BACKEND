import express from "express";
import multer from "multer";
import path from "path";
import { protect, requireManagerOrOwner } from "../middleware/authMiddleware.js";
import { isAddonActive } from "../services/addonEntitlementService.js";
import { ensureOrgMaterialDir } from "../services/salesCoachMaterialService.js";
import {
  getMeta,
  startSession,
  completeSession,
  listSessions,
  getSessionById,
  deleteSession,
  getMyProgress,
  getActiveInsight,
  markInsightViewed,
  listAssignments,
  createAssignments,
  deleteAssignment,
  getDashboard,
} from "../controllers/salesCoachController.js";
import {
  listMaterials,
  createMaterial,
  updateMaterial,
  streamMaterialFile,
  deleteMaterial,
} from "../controllers/salesCoachMaterialController.js";

const ALLOWED_MATERIAL_EXTENSIONS = new Set([
  ".pdf",
  ".docx",
  ".txt",
  ".md",
  ".csv",
  ".json",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".mp4",
  ".webm",
  ".mov",
  ".m4v",
]);

const materialStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const orgId = req.organization?._id || req.user?.organizationId || "default";
    cb(null, ensureOrgMaterialDir(orgId));
  },
  filename: (req, file, cb) => {
    const sanitized = String(file.originalname || "file").replace(/[^a-zA-Z0-9.\-_]/g, "_");
    cb(null, `${Date.now()}-${sanitized}`);
  },
});

const uploadMaterial = multer({
  storage: materialStorage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB max (supports direct MP4 uploads)
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (ALLOWED_MATERIAL_EXTENSIONS.has(ext)) {
      return cb(null, true);
    }
    return cb(
      new Error("Unsupported file type. Allowed: PDF, DOCX, TXT, MD, CSV, PNG, JPG, WEBP, GIF, MP4, WEBM, MOV."),
      false
    );
  },
});

const router = express.Router();

const requireSalesCoachAddon = (req, res, next) => {
  const role = String(req.user?.role || "").toLowerCase().trim();
  const isElevated = role === "super_admin" || role === "super admin" || role === "developer";
  if (isElevated || isAddonActive(req.organization, "salesCoach")) {
    return next();
  }
  return res.status(403).json({
    success: false,
    code: "ADDON_REQUIRED",
    addonRequired: "salesCoach",
    message:
      "The AI Sales Coach add-on is not active for your organization. Please contact your administrator to enable this feature.",
  });
};

router.use(protect);
router.use(requireSalesCoachAddon);

router.get("/meta", getMeta);
router.get("/my-progress", getMyProgress);

router.get("/insights/active", getActiveInsight);
router.post("/insights/:id/mark-viewed", markInsightViewed);

router.post("/sessions", startSession);
router.get("/sessions", listSessions);
router.get("/sessions/:id", getSessionById);
router.post("/sessions/:id/complete", completeSession);
router.delete("/sessions/:id", deleteSession);

router.get("/assignments", listAssignments);
router.post("/assignments", requireManagerOrOwner, createAssignments);
router.delete("/assignments/:id", requireManagerOrOwner, deleteAssignment);

router.get("/dashboard", requireManagerOrOwner, getDashboard);

// Product Learning Library (tenant MongoDB only — completely separate from Qdrant)
router.get("/materials", listMaterials);
router.post("/materials", requireManagerOrOwner, uploadMaterial.single("file"), createMaterial);
router.put("/materials/:id", requireManagerOrOwner, updateMaterial);
router.get("/materials/:id/file", streamMaterialFile);
router.delete("/materials/:id", requireManagerOrOwner, deleteMaterial);

export default router;
