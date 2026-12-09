import express from "express";
import { protect } from "../middleware/authMiddleware.js";
import { requireAddon } from "../middleware/addonMiddleware.js";
import {
  clickToCall,
  getCallHistory,
  getTelephonyConfig,
  upsertTelephonyConfig,
  getTelephonyMembers,
  addTelephonyMember,
  getTeams,
  createTeam,
  updateTeam,
  deleteTeam,
  updateMyAvailability,
  adminListTelephonyOrgs,
  adminAssignVirtualNumber,
  analyzeCallRecord,
  getExecutiveCallPerformance,
  streamCallRecording,
  syncCallerDeskDirectory,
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
router.get("/members", getTelephonyMembers);
router.post("/members", addTelephonyMember);
router.get("/teams", getTeams);
router.post("/teams", createTeam);
router.put("/teams/:id", updateTeam);
router.delete("/teams/:id", deleteTeam);
router.get("/callerdesk/directory", syncCallerDeskDirectory);
router.post("/callerdesk/directory", syncCallerDeskDirectory);
router.patch("/availability", updateMyAvailability);
router.get("/admin/orgs", adminListTelephonyOrgs);
router.put("/admin/assign/:orgId", adminAssignVirtualNumber);

export default router;
