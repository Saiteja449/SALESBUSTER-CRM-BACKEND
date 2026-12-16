import express from "express";
import { voiceAuthMiddleware } from "../middleware/voiceAuthMiddleware.js";
import {
  findContact,
  createLead,
  updateLead,
  checkDemoAvailability,
  bookDemo,
  scheduleCallback,
  sendWhatsapp,
  createSupportTicket,
  transferToHuman,
  markDoNotCall,
  saveCallSummary,
  sarvamOnStartHook,
  sarvamOnEndHook,
} from "../controllers/voiceAgentController.js";

const router = express.Router();

router.use(voiceAuthMiddleware);

router.get("/contacts/lookup", findContact);
router.post("/leads", createLead);
router.patch("/leads/:id", updateLead);
router.get("/demo/availability", checkDemoAvailability);
router.post("/demo/book", bookDemo);
router.post("/callbacks", scheduleCallback);
router.post("/whatsapp/send", sendWhatsapp);
router.post("/support/tickets", createSupportTicket);
router.post("/transfer", transferToHuman);
router.post("/opt-out", markDoNotCall);
router.post("/call-summary", saveCallSummary);

// Sarvam Samvaad Build Lifecycle Hooks
router.get("/hooks/on-start", sarvamOnStartHook);
router.post("/hooks/on-start", sarvamOnStartHook);
router.post("/hooks/on-end", sarvamOnEndHook);

export default router;
