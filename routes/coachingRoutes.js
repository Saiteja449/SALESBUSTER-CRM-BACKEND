import express from "express";
import {
  getCapabilities,
  listPlaybooks,
  upsertPlaybook,
  analyzeConversation,
  listReviews,
  getReviewById,
  updateReviewFeedback,
  getTeamOverview,
  suggestReply,
} from "../controllers/coachingController.js";
import { protect, requireCrmAccount } from "../middleware/authMiddleware.js";
import { requireAddon } from "../middleware/addonMiddleware.js";

const router = express.Router();

// All AI Sales Coach endpoints require auth, CRM account, and active salesCoach add-on.
// Note: call_recording_analysis and instagramAutomation are checked gracefully inside
// capabilities/handlers so orgs without call recording seats still get WhatsApp coaching.
router.use(protect);
router.use(requireCrmAccount);
router.use(requireAddon("salesCoach"));

router.get("/capabilities", getCapabilities);
router.get("/playbooks", listPlaybooks);
router.put("/playbooks/:id", upsertPlaybook);
router.post("/analyze", analyzeConversation);
router.get("/reviews", listReviews);
router.get("/reviews/:id", getReviewById);
router.patch("/reviews/:id/feedback", updateReviewFeedback);
router.get("/team-overview", getTeamOverview);
router.post("/suggest-reply", suggestReply);

export default router;
