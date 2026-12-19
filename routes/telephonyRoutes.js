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
  updateTelephonyMember,
  deleteTelephonyMember,
  blockCallerNumber,
  unblockCallerNumber,
  getLiveCalls,
  adminGetProviderOverview,
  getTeams,
  createTeam,
  updateTeam,
  deleteTeam,
  updateMyAvailability,
  getMemberBreakStatus,
  getVoicePrompts,
  uploadVoicePrompt,
  getCallerDeskInsights,
  getCallGroupSchedule,
  getCallerDeskContacts,
  syncLeadToCallerDeskContact,
  initiateSingleLegMobileCall,
  getCallerDeskNotifications,
  updateCallerDeskNotifications,
  adminListTelephonyOrgs,
  adminAssignVirtualNumber,
  analyzeCallRecord,
  getTelephonyUsage,
  getMemberCallReports,
  getExecutiveCallPerformance,
  streamCallRecording,
  syncCallerDeskDirectory,
  getSarvamConfig,
  upsertSarvamConfig,
  listSarvamDeployments,
  createSarvamDeploymentHandler,
  launchSarvamOutbound,
  syncSarvamCalls,
  streamSarvamRecording,
  getSarvamTranscript,
  getSarvamAgentSpec,
} from "../controllers/telephonyController.js";
import voicePlatformRoutes from "./voicePlatformRoutes.js";

const router = express.Router();

router.use(protect);
router.use(requireAddon("cloudTelephony"));

router.post("/call", clickToCall);
router.get("/calls", getCallHistory);
router.get("/calls/:id/recording", streamCallRecording);
router.post("/calls/:id/analyze", analyzeCallRecord);
router.get("/usage", getTelephonyUsage);
router.get("/member-reports", getMemberCallReports);
router.get("/performance", getExecutiveCallPerformance);
router.get("/config", getTelephonyConfig);
router.put("/config", upsertTelephonyConfig);
router.get("/members", getTelephonyMembers);
router.post("/members", addTelephonyMember);
router.put("/members/:id", updateTelephonyMember);
router.delete("/members/:id", deleteTelephonyMember);
router.post("/block", blockCallerNumber);
router.post("/unblock", unblockCallerNumber);
router.get("/live-calls", getLiveCalls);
router.get("/admin/provider-overview", adminGetProviderOverview);
router.get("/teams", getTeams);
router.post("/teams", createTeam);
router.put("/teams/:id", updateTeam);
router.delete("/teams/:id", deleteTeam);
router.get("/callerdesk/directory", syncCallerDeskDirectory);
router.post("/callerdesk/directory", syncCallerDeskDirectory);
router.patch("/availability", updateMyAvailability);
router.get("/member-break-status", getMemberBreakStatus);
router.get("/prompts", getVoicePrompts);
router.post("/prompts", uploadVoicePrompt);
router.get("/callerdesk/insights", getCallerDeskInsights);
router.get("/groups/:groupId/schedule", getCallGroupSchedule);
router.get("/contacts", getCallerDeskContacts);
router.post("/contacts/sync", syncLeadToCallerDeskContact);
router.post("/single-leg-call", initiateSingleLegMobileCall);
router.get("/notifications", getCallerDeskNotifications);
router.put("/notifications", updateCallerDeskNotifications);
router.get("/admin/orgs", adminListTelephonyOrgs);
router.put("/admin/assign/:orgId", adminAssignVirtualNumber);

// Sarvam AI Voice Agents
router.get("/sarvam/config", getSarvamConfig);
router.put("/sarvam/config", upsertSarvamConfig);
router.get("/sarvam/deployments", listSarvamDeployments);
router.post("/sarvam/deployments", createSarvamDeploymentHandler);
router.post("/sarvam/outbound", launchSarvamOutbound);
router.post("/sarvam/sync", syncSarvamCalls);
router.get("/sarvam/recording", streamSarvamRecording);
router.get("/sarvam/transcript", getSarvamTranscript);
router.get("/sarvam/spec", getSarvamAgentSpec);
router.use("/sarvam", voicePlatformRoutes);

export default router;
