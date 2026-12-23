import express from "express";
import { protect, requireManagerOrOwner } from "../middleware/authMiddleware.js";
import { isAddonActive } from "../services/addonEntitlementService.js";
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

export default router;
