import express from "express";
import {
  logCall,
  getAnalyticsBySalesperson,
  getSalespersonDailyLeadCalls,
  getTodayAnalyticsForAll,
  getDashboardSummary,
  getRootCauseAnalytics,
  getAILimits,
  refreshAILimits,
} from "../controllers/analyticsController.js";
import { protect, requireCrmAccount } from "../middleware/authMiddleware.js";

const router = express.Router();

// All analytics routes require authentication
router.use(protect);
router.use(requireCrmAccount);

router.post("/log-call", logCall);
router.get("/dashboard", getDashboardSummary);
router.get("/root-cause", getRootCauseAnalytics);
router.get("/today", getTodayAnalyticsForAll);
router.get("/ai-limits", getAILimits);
router.post("/ai-limits/refresh", refreshAILimits);
router.get("/:salesperson/daily-leads", getSalespersonDailyLeadCalls);
router.get("/:salesperson", getAnalyticsBySalesperson);

export default router;
