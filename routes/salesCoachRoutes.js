import express from "express";
import { protect, requireManagerOrOwner } from "../middleware/authMiddleware.js";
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

router.use(protect);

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
