import express from "express";
import { inboundWebhook, statusWebhook } from "../controllers/telephonyController.js";
import { ivrDtmfWebhook } from "../controllers/ivrController.js";

const router = express.Router();

// Exotel Passthru / Connect applets can use GET or POST
router.all("/:provider/inbound", inboundWebhook);
router.all("/:provider/status", statusWebhook);
router.all("/:provider/ivr-dtmf", ivrDtmfWebhook);

export default router;
