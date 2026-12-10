import express from "express";
import { inboundWebhook, statusWebhook, sarvamStatusWebhook } from "../controllers/telephonyController.js";
import { ivrDtmfWebhook } from "../controllers/ivrController.js";

const router = express.Router();

// Sarvam AI Voice Agent callback webhook
router.post("/sarvam/status", sarvamStatusWebhook);

// CallerDesk allows a single webhook URL (GET or POST) for Call Report & Live Call
router.all("/:provider/webhook", statusWebhook);
router.all("/:provider/inbound", inboundWebhook);
router.all("/:provider/status", statusWebhook);
router.all("/:provider/ivr-dtmf", ivrDtmfWebhook);

export default router;
