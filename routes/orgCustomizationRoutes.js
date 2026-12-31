import express from "express";
import { protect } from "../middleware/authMiddleware.js";
import {
  seedDefaults,
  listPipelines,
  createPipeline,
  updatePipeline,
  moveLeadStage,
  listStatuses,
  createStatus,
  updateStatus,
  listServices,
  upsertService,
  getLeadTimeline,
  addLeadTimelineEvent,
  listAutomations,
  createAutomation,
  updateAutomation,
  getCoachAndCallConfig,
  updateCoachConfig,
  updateCallIntelligenceConfig,
  getDashboardLayout,
  updateDashboardLayout,
  getSalesInsights,
  listLeadPayments,
  recordLeadPaymentHandler,
  addLeadRemarkHandler,
} from "../controllers/orgCustomizationController.js";

const router = express.Router();

router.use(protect);

router.post("/seed", seedDefaults);

// Pipelines & Stages
router.get("/pipelines", listPipelines);
router.post("/pipelines", createPipeline);
router.put("/pipelines/:id", updatePipeline);
router.post("/leads/move-stage", moveLeadStage);

// Lead Statuses
router.get("/statuses", listStatuses);
router.post("/statuses", createStatus);
router.put("/statuses/:id", updateStatus);

// Services Customization
router.get("/services", listServices);
router.post("/services", upsertService);

// Wave B: End-to-End Lead Timeline & Automation Rules
router.get("/leads/:leadId/timeline", getLeadTimeline);
router.post("/leads/:leadId/timeline", addLeadTimelineEvent);
router.get("/leads/:leadId/payments", listLeadPayments);
router.post("/leads/:leadId/payments", recordLeadPaymentHandler);
router.post("/leads/:leadId/remarks", addLeadRemarkHandler);
router.get("/automations", listAutomations);
router.post("/automations", createAutomation);
router.put("/automations/:id", updateAutomation);

// Wave C: AI Sales Coach & Call Intelligence Settings
router.get("/coach-call-config", getCoachAndCallConfig);
router.put("/coach-config", updateCoachConfig);
router.put("/call-intelligence", updateCallIntelligenceConfig);

// Wave D: Role-Based Dashboards & Sales Insights
router.get("/dashboards/:role", getDashboardLayout);
router.put("/dashboards/:role", updateDashboardLayout);
router.get("/insights", getSalesInsights);

export default router;
