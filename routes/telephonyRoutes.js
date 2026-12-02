import express from "express";
import { protect } from "../middleware/authMiddleware.js";
import { requireAddon } from "../middleware/addonMiddleware.js";
import {
  clickToCall,
  getCallHistory,
  getTelephonyConfig,
  upsertTelephonyConfig,
  getTeams,
  createTeam,
  deleteTeam,
  updateMyAvailability,
  adminListTelephonyOrgs,
  adminAssignVirtualNumber,
  analyzeCallRecord,
  getExecutiveCallPerformance,
  streamCallRecording,
} from "../controllers/telephonyController.js";

const router = express.Router();

router.use(protect);
router.use(requireAddon("cloudTelephony"));

router.post("/call", clickToCall);
router.get("/calls", getCallHistory);
router.get("/calls/:id/recording", streamCallRecording);
router.post("/calls/:id/analyze", analyzeCallRecord);
router.get("/performance", getExecutiveCallPerformance);
router.get("/config", getTelephonyConfig);
router.put("/config", upsertTelephonyConfig);
router.get("/teams", getTeams);
router.post("/teams", createTeam);
router.delete("/teams/:id", deleteTeam);
router.patch("/availability", updateMyAvailability);
router.get("/admin/orgs", adminListTelephonyOrgs);
router.put("/admin/assign/:orgId", adminAssignVirtualNumber);

export default router;
