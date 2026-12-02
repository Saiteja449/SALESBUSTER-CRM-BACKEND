import express from "express";
import { protect } from "../middleware/authMiddleware.js";
import { requireAddon } from "../middleware/addonMiddleware.js";
import { getIvrConfig, upsertIvrConfig, getIvrReports } from "../controllers/ivrController.js";

const router = express.Router();

router.use(protect);
router.use(requireAddon("cloudTelephony"));
router.use(requireAddon("ivrSystem"));

router.get("/config", getIvrConfig);
router.put("/config", upsertIvrConfig);
router.get("/reports", getIvrReports);

export default router;
