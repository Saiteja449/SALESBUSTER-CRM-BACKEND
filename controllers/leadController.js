import mongoose from "mongoose";
import Lead from "../models/Lead.js";
import User from "../models/User.js";
import AssignmentState from "../models/AssignmentState.js";
import Followup from "../models/Followup.js";
import Notification from "../models/Notification.js";
import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";
import SystemSettings from "../models/SystemSettings.js";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";
import { getIO } from "../socket/socket.js";
import fs from "fs";
import { processAudioUpload } from "../utils/audioConverter.js";
import { CALL_AUDIO_UPLOAD_URL, resolveCallAudioPath } from "../services/callRecordingRetention.js";
import { analyzeAudioFile } from "../services/audioAnalysisService.js";

import { recordAiUsage, checkAiQuotaAvailable, reserveAiQuota, releaseAiQuota } from "../services/aiUsageService.js";
import * as XLSX from "xlsx";
import { decryptApiKey } from "../utils/encryption.js";
import WAAccount from "../models/WhatsAppAccount.js";
import { sendTemplateMessage } from "../services/whatsappCloudService.js";
import { canUseChannel } from "../services/channelConnectionService.js";
import { isOrganizationSubscriptionActive } from "../services/addonEntitlementService.js";
import { sendWelcomeEnquiryMessage } from "../whatsapp/whatsappService.js";
import { buildAutomationTemplatePayload } from "../services/whatsappAutomationTemplate.js";
import { recordLeadCallAtomic } from "../services/leadCallService.js";
import CallRecord from "../models/CallRecord.js";
import TelecallerAnalytics from "../models/TelecallerAnalytics.js";
import { TRIAL_LIMITS } from "../middleware/trialLimitMiddleware.js";
import { createCallLead, isAndroidCallEvent, recordAndroidCall, recordCallEvent } from "../services/callEventService.js";
import { EXCEL_IMPORT_MARKER_TAG, IMPORTED_LEAD_MATCH, NON_IMPORTED_LEAD_MATCH } from "../utils/leadFilters.js";
import { getISTDateString } from "../ai/assistant/dateUtils.js";
import { getAssignableSalesReps, getLeadAssigneeError, isAssignableSalesRep } from "../services/seatAssignmentService.js";
import {
  applyLeadDefaults,
  getOrgLeadStatuses,
  resolveLeadStatus,
  syncCustomFieldValuesSafe,
  logLeadActivitySafe,
  getEffectiveServices,
} from "../services/orgCustomization/leadConfigResolver.js";
import { dispatchAutomationEvent } from "../services/orgCustomization/automationEngine.js";
import { validateStageTransition } from "../services/orgCustomization/orgCustomizationService.js";
import { getCustomFieldValuesMap } from "../services/customFields/customFieldValueService.js";

const syncRecordingCallToAnalytics = async ({
  AnalyticsModel,
  salespersonId,
  salespersonName,
  duration = 0,
  calledAt = new Date(),
}) => {
  if (!AnalyticsModel || typeof AnalyticsModel.findOneAndUpdate !== "function") return;
  const repIdStr = salespersonId ? String(salespersonId).trim() : null;
  const repNameStr = salespersonName ? String(salespersonName).trim() : "Sales Representative";
  if (!repIdStr && !repNameStr) return;

  try {
    const dateStr = getISTDateString(calledAt ? new Date(calledAt) : new Date());
    const durationNum = parseInt(duration, 10) || 0;
    const queryFilter = repIdStr
      ? { salespersonId: repIdStr, date: dateStr }
      : { salesperson: repNameStr, date: dateStr };

    const update = {
      $inc: {
        totalCalls: 1,
        outgoing: 1,
        connected: 1,
        talkTime: durationNum,
      },
      $max: { longestCall: durationNum },
      ...(repIdStr ? { $setOnInsert: { salesperson: repNameStr } } : {}),
    };

    try {
      await AnalyticsModel.findOneAndUpdate(queryFilter, update, { returnDocument: "after", upsert: true });
    } catch (upsertErr) {
      if (upsertErr?.code === 11000) {
        await AnalyticsModel.findOneAndUpdate(queryFilter, update, { returnDocument: "after" });
      } else {
        throw upsertErr;
      }
    }
  } catch (err) {
    console.warn("[leadController] Failed to sync recording call to TelecallerAnalytics:", err.message);
  }
};


// Feature toggle for AI Call Analysis & Transcription
const ENABLE_AI_AUDIO_ANALYSIS =
  process.env.ENABLE_AI_AUDIO_ANALYSIS !== "false"; // Defaults to true unless explicitly disabled

// Model resolver for multi-tenancy
const getModels = (req) => ({
  LeadModel: req?.tenantModels?.Lead || Lead,
  UserModel: req?.tenantModels?.User || User,
  AssignmentStateModel: req?.tenantModels?.AssignmentState || AssignmentState,
  FollowupModel: req?.tenantModels?.Followup || Followup,
  NotificationModel: req?.tenantModels?.Notification || Notification,
  ConversationModel: req?.tenantModels?.Conversation || Conversation,
  MessageModel: req?.tenantModels?.Message || Message,
  SystemSettingsModel: req?.tenantModels?.SystemSettings || SystemSettings,
  CallRecordModel: req?.tenantModels?.CallRecord || (mongoose.models.CallRecord || CallRecord),
  AnalyticsModel: req?.tenantModels?.TelecallerAnalytics || (mongoose.models.TelecallerAnalytics || TelecallerAnalytics),
});

// Helper to verify lead assignment for sales representatives
const isLeadAssignedToUser = (lead, user) => {
  if (!lead || !user) return false;
  const assigned = String(lead.assignedTo || "").trim();
  const userId = String(user._id || user.id || "").trim();
  const userName = user.name ? user.name.trim().toLowerCase() : "";
  if (assigned === userId) return true;
  if (userName && assigned.toLowerCase() === userName) return true;
  return false;
};

// Helper to normalize service and services inputs (handles JSON strings, arrays, comma-delimited strings)
export const normalizeServiceInput = (serviceInput, servicesInput) => {
  let extractedService = "";
  let extractedServices = [];

  const parseRaw = (val) => {
    if (!val) return [];
    if (Array.isArray(val)) return val.map((s) => String(s).trim()).filter(Boolean);
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            return parsed.map((s) => String(s).trim()).filter(Boolean);
          }
        } catch (e) {
          // ignore error and proceed
        }
      }
      return trimmed
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean);
    }
    return [String(val).trim()];
  };

  const fromServices = parseRaw(servicesInput);
  const fromService = parseRaw(serviceInput);

  if (fromService.length > 0 && fromService[0] !== "General Enquiry") {
    extractedService = fromService[0];
    extractedServices = fromServices.length > 0 ? fromServices : fromService;
  } else if (fromServices.length > 0 && fromServices[0] !== "General Enquiry") {
    extractedService = fromServices[0];
    extractedServices = fromServices;
  } else if (fromService.length > 0) {
    extractedService = fromService[0];
    extractedServices = fromServices.length > 0 ? fromServices : [extractedService];
  } else if (fromServices.length > 0) {
    extractedService = fromServices[0];
    extractedServices = fromServices;
  } else {
    extractedService = "General Enquiry";
    extractedServices = ["General Enquiry"];
  }

  return { service: extractedService, services: extractedServices };
};

// Helper for background audio transcription & analysis
const triggerAudioAnalysis = async (
  leadId,
  recordingId,
  filePath,
  mimeType,
  LeadModel = Lead,
  orgApiKey = null,
  orgId = null,
) => {
  if (!ENABLE_AI_AUDIO_ANALYSIS) {
    console.log(
      `[AudioAnalysis] AI Audio Analysis is disabled. Skipping analysis for recording ${recordingId}`,
    );
    return;
  }
  try {
    if (orgId) {
      const reservation = await reserveAiQuota(orgId, "calls", 1);
      if (!reservation.allowed) {
        console.warn(
          `[AudioAnalysis] Analysis aborted for recording ${recordingId}: ${reservation.reason}`,
        );
        await LeadModel.updateOne(
          { _id: leadId, "recordings._id": recordingId },
          {
            $set: {
              "recordings.$.analysisStatus": "failed",
              "recordings.$.analysisError": reservation.reason,
            },
          },
        );
        const io = getIO();
        if (io) {
          io.to(`org_${orgId}`).emit("recording_analyzed", {
            leadId: leadId.toString(),
            recordingId: recordingId.toString(),
            analysisStatus: "failed",
            analysisError: reservation.reason,
          });
        }
        return;
      }
    }

    console.log(
      `[AudioAnalysis] Starting background transcription and analysis for lead ${leadId}, recording ${recordingId}`,
    );
    const result = await analyzeAudioFile(filePath, mimeType, { organizationId: orgId });

    let transcription = "";
    let analysis = "";

    if (result && typeof result === "object") {
      transcription = result.transcription || "";
      analysis = result.analysis || result.fullText || "";
    } else if (typeof result === "string") {
      analysis = result;
      const match = result.match(
        /## Call Transcription\s*([\s\S]*?)(?=\n## Short Summary|\n## |$)/i,
      );
      transcription = match ? match[1].trim() : "";
    }

    const updateSet = {
      "recordings.$.analysis": analysis,
      "recordings.$.transcription": transcription,
      "recordings.$.analysisStatus": "completed",
    };

    await LeadModel.updateOne(
      { _id: leadId, "recordings._id": recordingId },
      { $set: updateSet },
    );

    console.log(
      `[AudioAnalysis] Successfully completed transcription & analysis for recording ${recordingId}`,
    );

    // Broadcast real-time update via Socket.IO
    const io = getIO();
    if (io) {
      const payload = {
        leadId: leadId.toString(),
        recordingId: recordingId.toString(),
        transcription,
        analysis,
        analysisStatus: "completed",
      };
      if (orgId) {
        io.to(`org_${orgId}`).emit("recording_analyzed", payload);
      }
    }

    // Quota was already reserved atomically before starting analysis
  } catch (error) {
    if (orgId) {
      await releaseAiQuota(orgId, "calls", 1);
    }
    console.error(
      `[AudioAnalysis] Failed to analyze recording ${recordingId}:`,
      error,
    );
    await LeadModel.updateOne(
      { _id: leadId, "recordings._id": recordingId },
      {
        $set: {
          "recordings.$.analysisStatus": "failed",
          "recordings.$.analysisError": error.message,
        },
      },
    );

    const io = getIO();
    if (io) {
      const payload = {
        leadId: leadId.toString(),
        recordingId: recordingId.toString(),
        analysisStatus: "failed",
        analysisError: error.message,
      };
      if (orgId) {
        io.to(`org_${orgId}`).emit("recording_analyzed", payload);
      }
    }
  }
};

export const getLeads = async (req, res) => {
  try {
    const { LeadModel } = getModels(req);
    let query = {};
    if (req.user?.role === "sales person") {
      const repId = req.user._id || req.user.id;
      const repName = req.user.name;
      const matchArray = [String(repId)];
      if (mongoose.Types.ObjectId.isValid(repId)) {
        matchArray.push(new mongoose.Types.ObjectId(repId));
      }
      if (repName) {
        matchArray.push(new RegExp("^" + repName + "$", "i"));
      }
      query.assignedTo = { $in: matchArray };
    }
    const page = Math.max(0, Number.parseInt(req.query.page, 10) || 0);
    const requestedLimit = Number.parseInt(req.query.limit, 10) || 50;
    const limit = Math.min(100, Math.max(1, requestedLimit));
    const [leads, total] = await Promise.all([
      LeadModel.find(query)
        .sort({ createdAt: -1, _id: -1 })
        .skip(page * limit)
        .limit(limit)
        .lean(),
      LeadModel.countDocuments(query),
    ]);
    res.json({
      success: true,
      data: leads.map((lead) => ({ ...lead, id: String(lead._id) })),
      total,
      page,
      limit,
      hasMore: (page + 1) * limit < total,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const getPaginatedLeads = async (req, res) => {
  try {
    const {
      page = 0,
      limit = 10,
      search = "",
      service = "All",
      salesperson = "All",
      salespersonId = "",
      status = "All",
      statusKey = "",
      statusCategory = "",
      pipelineId = "",
      stageKey = "",
      followUpQueue = "",
      leadTypeTab = "New",
      clientDate = "",
    } = req.query;

    const { LeadModel, UserModel } = getModels(req);

    const parsedPage = Number.parseInt(page, 10);
    const pageNum = Number.isFinite(parsedPage) ? Math.max(0, parsedPage) : 0;
    const parsedLimit = Number.parseInt(limit, 10);
    // Legacy clients may still send "All". Keep the request bounded regardless.
    const limitNum = limit === "All" || limit === "all"
      ? 100
      : Math.min(100, Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 10));

    let query = {};

    // Determine effective sales rep filter condition (supports ID with fallback to legacy name)
    const activeSalesRepFilter = salespersonId || (salesperson !== "All" ? salesperson : null);
    let assigneeMatchConditions = null;

    // Strict role check: Sales Representatives ONLY see their own assigned leads.
    // Client-supplied role or user ID overrides are strictly ignored.
    const isSalesRepUser = req.user?.role === "sales person";
    const effectiveUserId = req.user?._id || req.userTokenData?.id;
    const effectiveUserName = req.user?.name;

    if (isSalesRepUser && (effectiveUserId || effectiveUserName)) {
      const matchArray = [];
      if (effectiveUserId) {
        matchArray.push(String(effectiveUserId));
        if (mongoose.Types.ObjectId.isValid(effectiveUserId)) {
          matchArray.push(new mongoose.Types.ObjectId(effectiveUserId));
        }
      }
      if (effectiveUserName) {
        matchArray.push(new RegExp("^" + effectiveUserName + "$", "i"));
      }
      assigneeMatchConditions = matchArray.length === 1 ? matchArray[0] : { $in: matchArray };
    } else if (activeSalesRepFilter && activeSalesRepFilter !== "All") {
      const matchArray = [String(activeSalesRepFilter)];
      if (mongoose.Types.ObjectId.isValid(activeSalesRepFilter)) {
        matchArray.push(new mongoose.Types.ObjectId(activeSalesRepFilter));
        try {
          const matchedUser = await UserModel.findById(activeSalesRepFilter).select("name");
          if (matchedUser?.name) {
            matchArray.push(new RegExp("^" + matchedUser.name + "$", "i"));
          }
        } catch (uErr) {}
      } else {
        matchArray.push(new RegExp("^" + activeSalesRepFilter + "$", "i"));
      }
      assigneeMatchConditions = matchArray.length === 1 ? matchArray[0] : { $in: matchArray };
    }

    if (assigneeMatchConditions) {
      query.assignedTo = assigneeMatchConditions;
    }

    if (search) {
      const searchRegex = new RegExp(search, "i");
      const searchConditions = [
        { name: searchRegex },
        { company: searchRegex },
        { phone: searchRegex },
        { email: searchRegex },
        { service: searchRegex },
        { city: searchRegex },
        { "aiQualification.city": searchRegex },
        { "aiQualification.intent": searchRegex },
      ];

      const qualFields = req.organization?.aiSettings?.qualificationFields;
      if (Array.isArray(qualFields) && qualFields.length > 0) {
        for (const f of qualFields) {
          if (f.key && !["city", "intent"].includes(f.key)) {
            searchConditions.push({ [`aiQualification.${f.key}`]: searchRegex });
          }
        }
      } else {
        searchConditions.push(
          { "aiQualification.liftType": searchRegex },
          { "aiQualification.propertyType": searchRegex },
          { "aiQualification.issueDescription": searchRegex },
        );
      }

      query.$or = searchConditions;
    }

    if (service !== "All") query.service = service;
    if (status !== "All") query.status = status;
    if (statusKey) query.statusKey = String(statusKey).toLowerCase().trim();
    if (statusCategory) query.statusCategory = String(statusCategory).toLowerCase().trim();
    if (pipelineId && mongoose.Types.ObjectId.isValid(pipelineId)) {
      query.pipelineId = new mongoose.Types.ObjectId(pipelineId);
    }
    if (stageKey) query.stageKey = String(stageKey).toLowerCase().trim();

    // Determine today's date in YYYY-MM-DD: prioritize valid clientDate, otherwise organization timezone or Asia/Kolkata
    let todayStr = clientDate && /^\d{4}-\d{2}-\d{2}$/.test(clientDate) ? clientDate : "";
    if (!todayStr) {
      const orgTimezone = req.organization?.timezone || "Asia/Kolkata";
      try {
        todayStr = new Date().toLocaleDateString("en-CA", { timeZone: orgTimezone });
      } catch (err) {
        todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      }
    }

    const applyTabFilter = (q, tab) => {
      if (tab === "OldLeads") {
        q.$and = [...(q.$and || []), IMPORTED_LEAD_MATCH];
        q.status = { $regex: new RegExp("^new$", "i") };
      } else {
        if (tab === "New") {
          Object.assign(q, NON_IMPORTED_LEAD_MATCH);
          q.status = { $regex: new RegExp("^new$", "i") };
        } else if (tab === "TodayFollowup") {
          q.status = { $regex: new RegExp("^follow up$", "i") };
          q.$or = [
            ...(q.$or || []),
            { nextFollowUp: null },
            { nextFollowUp: "" },
            { nextFollowUp: { $lte: todayStr } },
          ];
        } else if (tab === "UpcomingFollowup") {
          q.status = { $regex: new RegExp("^follow up$", "i") };
          q.nextFollowUp = { $gt: todayStr };
        } else if (tab === "Converted") {
          q.status = { $regex: new RegExp("^converted$", "i") };
        } else if (tab === "Lost") {
          q.status = {
            $in: [
              new RegExp("^price issue$", "i"),
              new RegExp("^not interested$", "i"),
            ],
          };
        } else if (tab === "NotAttended") {
          q.status = { $regex: new RegExp("^not attended$", "i") };
        } else if (tab === "NotResponding") {
          q.status = { $regex: new RegExp("^not responding$", "i") };
        } else if (tab === "PriceIssue") {
          q.status = { $regex: new RegExp("^price issue$", "i") };
        } else if (tab === "NotInterested") {
          q.status = { $regex: new RegExp("^not interested$", "i") };
        } else if (tab === "FutureLeads") {
          q.status = { $regex: new RegExp("^future leads$", "i") };
        } else if (tab === "DND") {
          q.status = { $regex: new RegExp("^dnd$", "i") };
        } else if (tab === "Others") {
          q.status = {
            $in: [
              new RegExp("^price issue$", "i"),
              new RegExp("^not interested$", "i"),
              new RegExp("^future leads$", "i"),
              new RegExp("^dnd$", "i"),
            ],
          };
        } else if (tab === "MissedCalls") {
          q.status = { $regex: new RegExp("^missed call$", "i") };
        }
      }
    };

    // When filtering directly by custom org statusKey/statusCategory, followUpQueue, or "All",
    // skip the legacy predefined tab filter so customized statuses and queues fetch accurately.
    const cleanQueue = String(followUpQueue || "").toLowerCase().trim();
    if (cleanQueue === "overdue") {
      query.statusCategory = { $nin: ["won", "lost", "dnd"] };
      query.nextFollowUp = { $exists: true, $nin: [null, ""], $lt: todayStr };
    } else if (cleanQueue === "today") {
      query.statusCategory = { $nin: ["won", "lost", "dnd"] };
      query.nextFollowUp = todayStr;
    } else if (cleanQueue === "upcoming") {
      query.statusCategory = { $nin: ["won", "lost", "dnd"] };
      query.nextFollowUp = { $gt: todayStr };
    } else if (!statusKey && !statusCategory && leadTypeTab !== "All") {
      applyTabFilter(query, leadTypeTab);
    }

    const baseCountQuery = {};
    if (assigneeMatchConditions) {
      baseCountQuery.assignedTo = assigneeMatchConditions;
    }
    if (search) {
      const searchRegex = new RegExp(search, "i");
      const searchConditions = [
        { name: searchRegex },
        { company: searchRegex },
        { phone: searchRegex },
        { email: searchRegex },
        { service: searchRegex },
        { city: searchRegex },
        { "aiQualification.city": searchRegex },
        { "aiQualification.intent": searchRegex },
      ];

      const qualFields = req.organization?.aiSettings?.qualificationFields;
      if (Array.isArray(qualFields) && qualFields.length > 0) {
        for (const f of qualFields) {
          if (f.key && !["city", "intent"].includes(f.key)) {
            searchConditions.push({ [`aiQualification.${f.key}`]: searchRegex });
          }
        }
      } else {
        searchConditions.push(
          { "aiQualification.liftType": searchRegex },
          { "aiQualification.propertyType": searchRegex },
          { "aiQualification.issueDescription": searchRegex },
        );
      }

      baseCountQuery.$or = searchConditions;
    }
    if (service !== "All") baseCountQuery.service = service;
    if (status !== "All") baseCountQuery.status = status;

    const [leadResults = {}] = await LeadModel.aggregate([
      { $match: baseCountQuery },
      {
        $facet: {
          page: [
            { $match: query },
            {
              $sort:
                cleanQueue === "overdue" || cleanQueue === "today"
                  ? { dealValue: -1, nextFollowUp: 1, _id: -1 }
                  : { createdAt: -1, _id: -1 },
            },
            { $skip: pageNum * limitNum },
            { $limit: limitNum },
          ],
          total: [
            { $match: query },
            { $count: "count" },
          ],
          OldLeads: [
            {
              $match: {
                ...IMPORTED_LEAD_MATCH,
                status: { $regex: new RegExp("^new$", "i") },
              },
            },
            { $count: "count" },
          ],
          New: [
            {
              $match: {
                ...NON_IMPORTED_LEAD_MATCH,
                status: { $regex: new RegExp("^new$", "i") },
              },
            },
            { $count: "count" },
          ],
          TodayFollowup: [
            {
              $match: {
                status: { $regex: new RegExp("^follow up$", "i") },
                $or: [
                  { nextFollowUp: null },
                  { nextFollowUp: "" },
                  { nextFollowUp: { $lte: todayStr } },
                ],
              },
            },
            { $count: "count" },
          ],
          UpcomingFollowup: [
            {
              $match: {
                status: { $regex: new RegExp("^follow up$", "i") },
                nextFollowUp: { $gt: todayStr },
              },
            },
            { $count: "count" },
          ],
          Converted: [
            {
              $match: {
                status: { $regex: new RegExp("^converted$", "i") },
              },
            },
            { $count: "count" },
          ],
          NotAttended: [
            {
              $match: {
                status: { $regex: new RegExp("^not attended$", "i") },
              },
            },
            { $count: "count" },
          ],
          NotResponding: [
            {
              $match: {
                status: { $regex: new RegExp("^not responding$", "i") },
              },
            },
            { $count: "count" },
          ],
          Lost: [
            {
              $match: {
                status: {
                  $in: [
                    new RegExp("^price issue$", "i"),
                    new RegExp("^not interested$", "i"),
                  ],
                },
              },
            },
            { $count: "count" },
          ],
          PriceIssue: [
            {
              $match: {
                status: { $regex: new RegExp("^price issue$", "i") },
              },
            },
            { $count: "count" },
          ],
          NotInterested: [
            {
              $match: {
                status: { $regex: new RegExp("^not interested$", "i") },
              },
            },
            { $count: "count" },
          ],
          FutureLeads: [
            {
              $match: {
                status: { $regex: new RegExp("^future leads$", "i") },
              },
            },
            { $count: "count" },
          ],
          DND: [
            {
              $match: {
                status: { $regex: new RegExp("^dnd$", "i") },
              },
            },
            { $count: "count" },
          ],
          Others: [
            {
              $match: {
                status: {
                  $in: [
                    new RegExp("^price issue$", "i"),
                    new RegExp("^not interested$", "i"),
                    new RegExp("^future leads$", "i"),
                    new RegExp("^dnd$", "i"),
                  ],
                },
              },
            },
            { $count: "count" },
          ],
          MissedCalls: [
            {
              $match: {
                status: { $regex: new RegExp("^missed call$", "i") },
              },
            },
            { $count: "count" },
          ],
          byStatusKey: [
            {
              $group: {
                _id: "$statusKey",
                count: { $sum: 1 },
              },
            },
          ],
          queueOverdue: [
            {
              $match: {
                statusCategory: { $nin: ["won", "lost", "dnd"] },
                nextFollowUp: { $exists: true, $nin: [null, ""], $lt: todayStr },
              },
            },
            { $count: "count" },
          ],
          queueToday: [
            {
              $match: {
                statusCategory: { $nin: ["won", "lost", "dnd"] },
                nextFollowUp: todayStr,
              },
            },
            { $count: "count" },
          ],
          queueUpcoming: [
            {
              $match: {
                statusCategory: { $nin: ["won", "lost", "dnd"] },
                nextFollowUp: { $gt: todayStr },
              },
            },
            { $count: "count" },
          ],
        },
      },
    ]);

    const leadsRaw = (leadResults.page || []).map((lead) => ({ ...lead, id: String(lead._id) }));
    const totalCount = leadResults.total?.[0]?.count || 0;

    // Enrich leads with custom_fields and org configured statuses
    const orgIdForCF = req.organization?._id || req.user?.organizationId;
    let leads = leadsRaw;
    if (orgIdForCF && req.tenantModels?.CrmFieldValue && leadsRaw.length > 0) {
      try {
        const cfMap = await getCustomFieldValuesMap(
          req.tenantModels,
          orgIdForCF,
          "leads",
          leadsRaw.map((l) => l._id)
        );
        leads = leadsRaw.map((l) => ({
          ...l,
          custom_fields: cfMap.get(String(l._id)) || {},
        }));
      } catch (cfErr) {
        console.warn("[getPaginatedLeads] custom_fields enrich warning:", cfErr.message);
      }
    }

    const configuredStatuses = await getOrgLeadStatuses(req.tenantModels, req.organization);

    const statusKeyCounts = {};
    for (const row of leadResults.byStatusKey || []) {
      if (row?._id) {
        statusKeyCounts[String(row._id).toLowerCase()] = row.count || 0;
      }
    }

    const counts = {
      OldLeads: leadResults.OldLeads?.[0]?.count || 0,
      New: leadResults.New?.[0]?.count || 0,
      TodayFollowup: leadResults.TodayFollowup?.[0]?.count || 0,
      UpcomingFollowup: leadResults.UpcomingFollowup?.[0]?.count || 0,
      Converted: leadResults.Converted?.[0]?.count || 0,
      NotAttended: leadResults.NotAttended?.[0]?.count || 0,
      NotResponding: leadResults.NotResponding?.[0]?.count || 0,
      Lost: leadResults.Lost?.[0]?.count || 0,
      PriceIssue: leadResults.PriceIssue?.[0]?.count || 0,
      NotInterested: leadResults.NotInterested?.[0]?.count || 0,
      FutureLeads: leadResults.FutureLeads?.[0]?.count || 0,
      DND: leadResults.DND?.[0]?.count || 0,
      Others: leadResults.Others?.[0]?.count || 0,
      MissedCalls: leadResults.MissedCalls?.[0]?.count || 0,
    };

    res.json({
      success: true,
      leads,
      totalCount,
      totalPages: Math.ceil(totalCount / limitNum),
      currentPage: pageNum,
      tabCounts: counts,
      statusKeyCounts,
      queueCounts: {
        overdue: leadResults.queueOverdue?.[0]?.count || 0,
        today: leadResults.queueToday?.[0]?.count || 0,
        upcoming: leadResults.queueUpcoming?.[0]?.count || 0,
      },
      configuredStatuses,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const createLead = async (req, res) => {
  console.log("\n==================== [createLead] START ====================");
  console.log(`[createLead] [Step 1] Request received at ${new Date().toISOString()}`);
  console.log("[createLead] [Step 1] Authenticated User:", {
    id: req.user?._id || req.user?.id,
    name: req.user?.name,
    email: req.user?.email,
    role: req.user?.role,
    organizationId: req.user?.organizationId || req.organization?._id,
  });
  console.log("[createLead] [Step 1] Request Body:", JSON.stringify(req.body, null, 2));

  if (req.file) {
    console.log("[createLead] [Step 1] Audio recording attached:", {
      originalname: req.file.originalname,
      filename: req.file.filename,
      mimetype: req.file.mimetype,
      size: `${(req.file.size / 1024).toFixed(2)} KB`,
      path: req.file.path,
    });
  } else {
    console.log("[createLead] [Step 1] No audio recording attached in request.");
  }

  try {
    const {
      LeadModel,
      UserModel,
      AssignmentStateModel,
      NotificationModel,
    } = getModels(req);
    console.log("[createLead] [Step 2] Models resolved for tenant:", {
      LeadModel: LeadModel.modelName,
      UserModel: UserModel.modelName,
      AssignmentStateModel: AssignmentStateModel.modelName,
      NotificationModel: NotificationModel.modelName,
    });

    // Subscription expiry check
    console.log("[createLead] [Step 3] Checking organization subscription status...");
    if (req.organization?.subscriptionEndDate) {
      const isExpired =
        new Date() > new Date(req.organization.subscriptionEndDate);
      console.log(`[createLead] [Step 3] Subscription end date: ${req.organization.subscriptionEndDate} (Expired: ${isExpired})`);
      if (isExpired) {
        console.warn(`[createLead] [Step 3] REJECTED: Organization subscription expired on ${req.organization.subscriptionEndDate}`);
        console.log("==================== [createLead] EXPIRED ====================\n");
        return res.status(403).json({
          success: false,
          subscriptionExpired: true,
          message: `Your organization's subscription expired on ${new Date(
            req.organization.subscriptionEndDate
          ).toLocaleDateString("en-IN")}. Please renew to create new leads.`,
        });
      }
    } else {
      console.log("[createLead] [Step 3] No subscription end date limit configured. Proceeding.");
    }

    const leadData = req.body || {};
    delete leadData.recordings;
    delete leadData.callLeadKey;

    // Normalize service and services input
    const { service: normService, services: normServices } = normalizeServiceInput(
      leadData.service,
      leadData.services
    );
    leadData.service = normService;
    leadData.services = normServices;
    console.log(`[createLead] [Step 3.5] Resolved service: "${leadData.service}", services:`, leadData.services);

    // Duplicate check
    console.log("[createLead] [Step 4] Checking for duplicate leads by phone or email...");
    if (leadData.phone || leadData.email) {
      const rawPhone = leadData.phone ? String(leadData.phone).trim() : "";
      const cleanDigits = rawPhone.replace(/\D/g, "");
      const last10Digits =
        cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;
      let normalizedPhone = cleanDigits;
      if (normalizedPhone.length > 10 && normalizedPhone.startsWith("91")) {
        normalizedPhone = normalizedPhone.substring(2);
      }

      console.log("[createLead] [Step 4] Contact details parsed for duplicate search:", {
        rawPhone,
        cleanDigits,
        last10Digits,
        normalizedPhone,
        email: leadData.email,
      });

      const orConditions = [];
      if (rawPhone) orConditions.push({ phone: rawPhone });
      if (cleanDigits) orConditions.push({ phone: cleanDigits });
      if (normalizedPhone) orConditions.push({ phone: normalizedPhone });
      if (last10Digits.length >= 7) {
        orConditions.push({ phoneNormalized: last10Digits });
        orConditions.push({ phone: new RegExp(last10Digits + "$") });
      }
      if (
        leadData.email &&
        typeof leadData.email === "string" &&
        leadData.email.trim()
      ) {
        orConditions.push({
          email: new RegExp("^" + leadData.email.trim() + "$", "i"),
        });
      }

      if (orConditions.length > 0) {
        console.log("[createLead] [Step 4] Querying database with conditions:", JSON.stringify(orConditions));
        const existingLead = await LeadModel.findOne({ $or: orConditions });
        if (existingLead) {
          console.warn("[createLead] [Step 4] REJECTED: Duplicate lead found:", {
            existingId: existingLead._id,
            name: existingLead.name,
            phone: existingLead.phone,
            email: existingLead.email,
          });
          let duplicateMsg = `This phone number (${existingLead.phone}) is already registered in your database for lead "${existingLead.name}" (Status: ${existingLead.status || "New"}).`;
          if (
            leadData.email &&
            existingLead.email &&
            existingLead.email.toLowerCase() === leadData.email.toLowerCase() &&
            existingLead.phone !== rawPhone
          ) {
            duplicateMsg = `This email address (${existingLead.email}) is already registered for lead "${existingLead.name}".`;
          }

          return res.status(400).json({
            success: false,
            message: duplicateMsg,
            duplicateLead: {
              _id: existingLead._id,
              name: existingLead.name,
              phone: existingLead.phone,
              status: existingLead.status,
            },
          });
        }
        console.log("[createLead] [Step 4] Duplicate check passed. No existing lead matched.");
      }
    } else {
      console.log("[createLead] [Step 4] Neither phone nor email provided, skipping duplicate check.");
    }

    if (req.user?.role !== "sales person") {
      const assignmentError = await getLeadAssigneeError(UserModel, req.organization, leadData.assignedTo);
      if (assignmentError) return res.status(400).json({ success: false, message: assignmentError });
    }
    // Lead assignment logic
    console.log(`[createLead] [Step 5] Resolving lead assignment. User role: "${req.user?.role}", Requested assignedTo: "${leadData.assignedTo}"`);
    if (req.user?.role === "sales person") {
      leadData.assignedTo = (req.user._id || req.user.id).toString();
      console.log(`[createLead] [Step 5] Creator is sales person. Auto-assigned to self (${leadData.assignedTo})`);
    } else if (!leadData.assignedTo || leadData.assignedTo === "Unassigned") {
      console.log("[createLead] [Step 5] Lead assignedTo is empty or 'Unassigned'. Checking round-robin distribution...");
      const reps = await getAssignableSalesReps(UserModel, req.organization);
      console.log(`[createLead] [Step 5] Found ${reps ? reps.length : 0} eligible sales representatives.`);
      if (reps && reps.length > 0) {
        let state = await AssignmentStateModel.findOne({
          key: "leadAssignment",
        });
        if (!state) {
          console.log("[createLead] [Step 5] Initializing AssignmentState for 'leadAssignment'.");
          state = await AssignmentStateModel.create({
            key: "leadAssignment",
            lastAssignedIndex: -1,
          });
        }

        let nextIndex = state.lastAssignedIndex + 1;
        if (nextIndex >= reps.length) {
          nextIndex = 0;
        }

        leadData.assignedTo = reps[nextIndex]._id.toString();
        state.lastAssignedIndex = nextIndex;
        await state.save();
        console.log(`[createLead] [Step 5] Round-robin assigned to: ${reps[nextIndex].name} (ID: ${leadData.assignedTo}, index: ${nextIndex})`);
      } else {
        console.log("[createLead] [Step 5] No sales representatives available. Leaving lead Unassigned.");
      }
    } else {
      console.log(`[createLead] [Step 5] Preserving explicitly provided assignedTo: "${leadData.assignedTo}"`);
    }

    if (!leadData.joinedAt) {
      leadData.joinedAt = new Date();
      console.log(`[createLead] [Step 6] Assigned default joinedAt timestamp: ${leadData.joinedAt.toISOString()}`);
    } else {
      console.log(`[createLead] [Step 6] Retaining provided joinedAt: ${leadData.joinedAt}`);
    }

    // Audio upload handling
    if (req.file) {
      console.log(`[createLead] [Step 7] Processing uploaded audio: ${req.file.originalname}`);
      await processAudioUpload(req.file);
      const host = req.get("host") || "";
      const basePath = CALL_AUDIO_UPLOAD_URL;
      const protocol =
        req.headers["x-forwarded-proto"] ||
        (host && !host.includes("localhost") ? "https" : req.protocol);
      const fileUrl = `${protocol}://${host}${basePath}${req.file.filename}`;
      const creatorId = req.user?._id || req.user?.id || null;
      const creatorName = req.user?.name || "Sales Representative";
      leadData.recordings = [
        {
          name: req.body.recordingName || req.file.originalname,
          url: fileUrl,
          duration: parseInt(req.body.duration) || 0,
          salespersonId: creatorId,
          salespersonName: creatorName,
          analysisStatus: ENABLE_AI_AUDIO_ANALYSIS ? "pending" : "paused",
          uploadedAt: new Date(),
        },
      ];
      leadData.callCount = 1;
      leadData.lastCallAt = new Date();
      leadData.repCallCounts = [
        {
          salespersonId: creatorId,
          salespersonName: creatorName,
          count: 1,
          lastCalledAt: new Date(),
        },
      ];
      console.log("[createLead] [Step 7] Recording record created:", leadData.recordings[0]);
    }

    // Save lead document
    const customFieldsInput =
      leadData.custom_fields && typeof leadData.custom_fields === "object"
        ? { ...leadData.custom_fields }
        : null;
    delete leadData.custom_fields;

    const organizationId = req.organization?._id || req.user?.organizationId;
    await applyLeadDefaults({
      leadData,
      tenantModels: req.tenantModels,
      organization: req.organization || organizationId,
    });

    console.log("[createLead] [Step 8] Saving new lead to database...");
    const saved = leadData.source === "Call"
      ? await createCallLead(LeadModel, leadData, organizationId)
      : { lead: await LeadModel.create(leadData), created: true };
    const { lead } = saved;
    if (!saved.created) {
      return res.status(409).json({ success: false, message: "A lead already exists for this phone number." });
    }
    if (customFieldsInput && organizationId) {
      await syncCustomFieldValuesSafe({
        tenantModels: req.tenantModels,
        organizationId,
        leadId: lead._id,
        values: customFieldsInput,
        source: "manual",
        userId: req.user?._id || req.user?.id || null,
        userName: req.user?.name || "User",
      });
    }
    if (organizationId) {
      logLeadActivitySafe({
        tenantModels: req.tenantModels,
        organizationId,
        leadId: lead._id,
        eventType: "lead_created",
        title: "Lead Created",
        summary: `Source: ${lead.source || "Manual Entry"} · Service: ${lead.service || "General Enquiry"} · Status: ${lead.status}`,
        source: "manual",
        actorId: req.user?._id || req.user?.id || null,
        actorName: req.user?.name || "User",
      }).catch(() => {});
      dispatchAutomationEvent({
        eventType: "lead_created",
        lead,
        tenantModels: req.tenantModels,
        organization: req.organization || organizationId,
      }).catch(() => {});
    }
    console.log(`[createLead] [Step 8] Lead saved successfully. ID: ${lead._id}, Name: "${lead.name}", Status: "${lead.status}"`);

    // AI Audio analysis trigger
    if (req.file && ENABLE_AI_AUDIO_ANALYSIS && lead.recordings?.length > 0) {
      const newRecording = lead.recordings[0];
      const orgApiKey = decryptApiKey(req.organization?.aiSettings?.geminiApiKey);
      const orgId = req.organization?._id || req.user?.organizationId;
      console.log(`[createLead] [Step 9] Triggering background AI audio analysis for recording ${newRecording._id}...`);
      triggerAudioAnalysis(
        lead._id,
        newRecording._id,
        req.file.path,
        req.file.mimetype,
        LeadModel,
        orgApiKey,
        orgId,
      ).catch((err) =>
        console.error("[AudioAnalysis] Background analysis error (createLead):", err),
      );
    } else {
      console.log(`[createLead] [Step 9] Skipping audio analysis (file present: ${!!req.file}, AI enabled: ${ENABLE_AI_AUDIO_ANALYSIS})`);
    }

    // Send automated WhatsApp welcome enquiry message for non-manual and non-call sources (Web Form, Email, Meta Ads, etc.)
    const normalizedLeadSource = (lead.source || "").trim().toLowerCase();
    console.log(`[createLead] [Step 10] Evaluating automated WhatsApp welcome message for source: "${lead.source}"`);
    if (
      lead.source &&
      normalizedLeadSource !== "manual entry" &&
      !normalizedLeadSource.includes("call")
    ) {
      const orgId = req.user?.organizationId || req.organization?._id || null;
      console.log(`[createLead] [Step 10] Triggering sendWelcomeEnquiryMessage for lead ${lead._id} (source: ${lead.source}, orgId: ${orgId})`);
      sendWelcomeEnquiryMessage(lead, {
        tenantModels: req.tenantModels,
        organizationId: orgId,
      }).catch((err) =>
        console.error("Error in sendWelcomeEnquiryMessage (createLead):", err),
      );
    } else {
      console.log(`[createLead] [Step 10] Skipped WhatsApp welcome message (source is "${lead.source || 'Manual Entry'}")`);
    }

    // Notification handling
    console.log("[createLead] [Step 11] Resolving assigned rep details for notification...");
    let assignedUserName = "sales representative";
    let targetUsers = [];
    if (lead.assignedTo && lead.assignedTo !== "Unassigned") {
      if (mongoose.Types.ObjectId.isValid(lead.assignedTo)) {
        targetUsers = [lead.assignedTo];
        const assignedUser = await UserModel.findById(lead.assignedTo).select("name");
        if (assignedUser) {
          assignedUserName = assignedUser.name;
          console.log(`[createLead] [Step 11] Matched user by ObjectId: ${assignedUserName} (${lead.assignedTo})`);
        }
      } else {
        const assignedUser = await UserModel.findOne({ name: lead.assignedTo });
        if (assignedUser) {
          targetUsers = [assignedUser._id];
          assignedUserName = assignedUser.name;
          console.log(`[createLead] [Step 11] Matched user by name: ${assignedUserName} (${assignedUser._id})`);
        } else {
          assignedUserName = lead.assignedTo;
          console.log(`[createLead] [Step 11] No user record found by name "${lead.assignedTo}". Using raw string.`);
        }
      }
    }

    console.log("[createLead] [Step 11] Creating in-app notification...");
    const newNotification = await NotificationModel.create({
      title: "New Lead Added",
      message: `Lead ${lead.name} has been added and assigned to ${assignedUserName}.`,
      type: "new_lead",
      targetRoles: ["sales manager"],
      targetUsers: targetUsers,
    });
    console.log(`[createLead] [Step 11] Notification created. ID: ${newNotification._id}, targetUsers:`, targetUsers);

    console.log(`[createLead] [Step 12] Responding with HTTP 201 Created for lead ID: ${lead._id}`);
    console.log("==================== [createLead] SUCCESS ====================\n");
    res.status(201).json({ success: true, data: lead });
  } catch (error) {
    console.error("[createLead] [ERROR] Exception caught during lead creation:", {
      message: error.message,
      stack: error.stack,
    });
    console.log("==================== [createLead] FAILED ====================\n");
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get single lead by ID
// @route   GET /api/leads/:id
// @access  Protected
export const getLeadById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid lead ID format" });
    }

    const { LeadModel } = getModels(req);
    const lead = await LeadModel.findById(id).lean();

    if (!lead) {
      return res.status(404).json({ success: false, message: "Lead not found" });
    }

    // Role-based visibility check for Sales Representatives
    const isRepUser =
      req.user?.role === "Sales Representative" ||
      req.user?.role === "sales person" ||
      req.user?.role === "sales_person";

    if (isRepUser && !isLeadAssignedToUser(lead, req.user)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view this lead.",
      });
    }

    let customFields = {};
    const orgId = req.organization?._id || req.user?.organizationId;
    if (orgId && req.tenantModels?.CrmFieldValue) {
      try {
        const cfMap = await getCustomFieldValuesMap(req.tenantModels, orgId, "leads", [lead._id]);
        customFields = cfMap.get(String(lead._id)) || {};
      } catch (cfErr) {
        console.warn("[getLeadById] custom_fields fetch warning:", cfErr.message);
      }
    }

    res.json({
      success: true,
      data: {
        ...lead,
        id: String(lead._id),
        custom_fields: customFields,
      },
    });
  } catch (error) {
    console.error("[getLeadById] Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

export const updateLead = async (req, res) => {
  const { id } = req.params;
  console.log("\n==================== [updateLead] START ====================");
  console.log(`[updateLead] [Step 1] Request received at ${new Date().toISOString()} for Lead ID: ${id}`);
  console.log("[updateLead] [Step 1] Authenticated User:", {
    id: req.user?._id || req.user?.id,
    name: req.user?.name,
    email: req.user?.email,
    role: req.user?.role,
    organizationId: req.user?.organizationId || req.organization?._id,
  });
  console.log("[updateLead] [Step 1] Update Payload:", JSON.stringify(req.body, null, 2));

  if (req.file) {
    console.log("[updateLead] [Step 1] Audio recording attached:", {
      originalname: req.file.originalname,
      filename: req.file.filename,
      mimetype: req.file.mimetype,
      size: `${(req.file.size / 1024).toFixed(2)} KB`,
      path: req.file.path,
    });
  } else {
    console.log("[updateLead] [Step 1] No audio recording attached in update request.");
  }

  try {
    const { LeadModel, NotificationModel, UserModel } = getModels(req);
    const updateData = req.body || {};
    for (const field of Object.keys(updateData)) {
      if (field === "recordings" || field.startsWith("recordings.")) delete updateData[field];
    }

    if (updateData.service !== undefined || updateData.services !== undefined) {
      const { service: normService, services: normServices } = normalizeServiceInput(
        updateData.service,
        updateData.services
      );
      updateData.service = normService;
      updateData.services = normServices;
      console.log(`[updateLead] [Step 1.5] Resolved service: "${updateData.service}", services:`, updateData.services);
    }

    console.log(`[updateLead] [Step 2] Finding existing lead with ID: ${id}...`);
    const lead = await LeadModel.findById(id);

    if (!lead) {
      console.warn(`[updateLead] [Step 2] REJECTED: Lead with ID ${id} not found.`);
      console.log("==================== [updateLead] NOT FOUND ====================\n");
      return res
        .status(404)
        .json({ success: false, message: "Lead not found" });
    }
    if (req.user?.role !== "sales person" && updateData.assignedTo !== undefined &&
      String(updateData.assignedTo) !== String(lead.assignedTo)) {
      const assignmentError = await getLeadAssigneeError(UserModel, req.organization, updateData.assignedTo);
      if (assignmentError) return res.status(400).json({ success: false, message: assignmentError });
    }

    console.log("[updateLead] [Step 2] Existing lead located:", {
      id: lead._id,
      name: lead.name,
      phone: lead.phone,
      email: lead.email,
      status: lead.status,
      assignedTo: lead.assignedTo,
    });

    // Role check: sales reps can update leads; prevent sales reps from arbitrarily reassigning
    console.log(`[updateLead] [Step 3] Checking role permissions for user role: "${req.user?.role}"...`);
    if (req.user?.role === "sales person") {
      if (updateData.assignedTo !== undefined) {
        console.log(`[updateLead] [Step 3] Stripping 'assignedTo' (${updateData.assignedTo}) from update payload as sales reps cannot reassign leads.`);
        delete updateData.assignedTo;
      }
      // If lead is unassigned, auto-assign to the active sales rep handling this update
      if (!lead.assignedTo || lead.assignedTo === "Unassigned") {
        lead.assignedTo = (req.user._id || req.user.id).toString();
        console.log(`[updateLead] [Step 3] Auto-assigning unassigned lead to active sales rep: ${lead.assignedTo}`);
      }
    } else {
      console.log(`[updateLead] [Step 3] User role "${req.user?.role}" authorized for all fields.`);
    }

    // Handle name field: optional. If non-empty, update it. If empty ("" or whitespace) or null, keep previous name.
    console.log("[updateLead] [Step 4] Checking name field update...");
    if (updateData.name !== undefined) {
      const trimmedName = String(updateData.name || "").trim();
      if (trimmedName) {
        updateData.name = trimmedName;
        console.log(`[updateLead] [Step 4] Name field will be updated to: "${trimmedName}"`);
      } else {
        console.log(`[updateLead] [Step 4] Provided name was empty/whitespace. Retaining existing name: "${lead.name}"`);
        delete updateData.name;
      }
    } else {
      console.log("[updateLead] [Step 4] Name field not present in update payload.");
    }

    // Handle file upload
    let recordingObj = null;
    let uploaderId = null;
    let uploaderName = null;
    if (req.file) {
      console.log(`[updateLead] [Step 5] Processing audio upload: ${req.file.originalname}`);
      await processAudioUpload(req.file);
      const host = req.get("host") || "";
      const basePath = CALL_AUDIO_UPLOAD_URL;
      const protocol =
        req.headers["x-forwarded-proto"] ||
        (host && !host.includes("localhost") ? "https" : req.protocol);
      const fileUrl = `${protocol}://${host}${basePath}${req.file.filename}`;
      console.log(`[updateLead] [Step 5] Audio file ready at URL: ${fileUrl}`);

      uploaderId = req.user?._id || req.user?.id || null;
      uploaderName = req.user?.name || "Sales Representative";

      recordingObj = {
        _id: new mongoose.Types.ObjectId(),
        name: req.body.recordingName || req.file.originalname || `Recording_${Date.now()}`,
        url: fileUrl,
        duration: parseInt(req.body.duration) || 0,
        salespersonId: uploaderId,
        salespersonName: uploaderName,
        analysisStatus: ENABLE_AI_AUDIO_ANALYSIS ? "pending" : "paused",
        uploadedAt: new Date(),
      };
      console.log("[updateLead] [Step 5] Prepared atomic recording object:", recordingObj);
    } else {
      console.log("[updateLead] [Step 5] No recording file to process.");
    }

    const previousStatus = lead.status;
    const previousLeadSnapshot = lead.toObject();
    const customFieldsUpdate =
      updateData.custom_fields && typeof updateData.custom_fields === "object"
        ? { ...updateData.custom_fields }
        : null;
    delete updateData.custom_fields;

    // Resolve status against organization's CrmLeadStatus customization
    if (updateData.status !== undefined || updateData.statusKey !== undefined) {
      const resolvedStatus = await resolveLeadStatus(
        req.tenantModels,
        req.organization,
        updateData.statusKey || updateData.status
      );
      if (!resolvedStatus.matched) {
        return res.status(400).json({
          success: false,
          message: `Invalid status "${updateData.statusKey || updateData.status}". Allowed statuses: ${resolvedStatus.allowedLabels.join(", ")}`,
        });
      }
      updateData.status = resolvedStatus.status;
      updateData.statusKey = resolvedStatus.statusKey;
      updateData.statusCategory = resolvedStatus.statusCategory;
    }

    // Validate pipeline stage transition if stageKey changed
    if (updateData.stageKey && updateData.stageKey !== lead.stageKey && req.tenantModels?.CrmPipeline) {
      const targetPipelineId = updateData.pipelineId || lead.pipelineId;
      if (targetPipelineId) {
        const pipeline = await req.tenantModels.CrmPipeline.findById(targetPipelineId).lean();
        if (pipeline) {
          const check = validateStageTransition(pipeline, updateData.stageKey, {
            ...lead.toObject(),
            ...updateData,
            custom_fields: customFieldsUpdate || {},
          });
          if (!check.valid) {
            return res.status(400).json({
              success: false,
              message: check.message,
              missingFields: check.missingFields,
            });
          }
          updateData.stageEnteredAt = new Date();
        }
      }
    }

    if (lead.isOldLead && updateData.isOldLead !== true) {
      updateData.isOldLead = false;
    }
    console.log("[updateLead] [Step 6] Applying update fields to lead model:", updateData);
    lead.set(updateData);
    await lead.save();
    console.log(`[updateLead] [Step 6] Lead document saved to DB. ID: ${lead._id}, Previous Status: "${previousStatus}", Current Status: "${lead.status}"`);

    const updateOrgId = req.organization?._id || req.user?.organizationId;
    if (customFieldsUpdate && updateOrgId) {
      await syncCustomFieldValuesSafe({
        tenantModels: req.tenantModels,
        organizationId: updateOrgId,
        leadId: lead._id,
        values: customFieldsUpdate,
        source: "manual",
        userId: req.user?._id || req.user?.id || null,
        userName: req.user?.name || "User",
      });
      dispatchAutomationEvent({
        eventType: "custom_field_changed",
        lead,
        previousLead: previousLeadSnapshot,
        tenantModels: req.tenantModels,
        organization: req.organization || updateOrgId,
        metadata: { changedFields: Object.keys(customFieldsUpdate) },
      }).catch(() => {});
    }
    if (updateOrgId && updateData.status && updateData.status !== previousStatus) {
      logLeadActivitySafe({
        tenantModels: req.tenantModels,
        organizationId: updateOrgId,
        leadId: lead._id,
        eventType: "status_changed",
        title: `Status Changed: ${previousStatus} → ${lead.status}`,
        summary: `Updated by ${req.user?.name || "User"}`,
        source: "manual",
        actorId: req.user?._id || req.user?.id || null,
        actorName: req.user?.name || "User",
      }).catch(() => {});
      dispatchAutomationEvent({
        eventType: "status_changed",
        lead,
        previousLead: previousLeadSnapshot,
        tenantModels: req.tenantModels,
        organization: req.organization || updateOrgId,
      }).catch(() => {});
    }
    if (updateOrgId && updateData.stageKey && updateData.stageKey !== previousLeadSnapshot.stageKey) {
      logLeadActivitySafe({
        tenantModels: req.tenantModels,
        organizationId: updateOrgId,
        leadId: lead._id,
        eventType: "stage_changed",
        title: `Stage Changed: ${previousLeadSnapshot.stageKey || "none"} → ${lead.stageKey}`,
        summary: `Updated by ${req.user?.name || "User"}`,
        source: "manual",
        actorId: req.user?._id || req.user?.id || null,
        actorName: req.user?.name || "User",
      }).catch(() => {});
      dispatchAutomationEvent({
        eventType: "stage_changed",
        lead,
        previousLead: previousLeadSnapshot,
        tenantModels: req.tenantModels,
        organization: req.organization || updateOrgId,
      }).catch(() => {});
    }

    let finalLead = lead;
    let newRecording = null;
    if (recordingObj) {
      const prevCallCount = lead.callCount || 0;
      const callTimestamp = req.body.callTimestamp
        ? new Date(req.body.callTimestamp)
        : req.body.startTimestamp
        ? new Date(req.body.startTimestamp)
        : new Date();

      // Atomically add recording, increment callCount, increment repCallCounts, update lastCallAt
      const atomicallyUpdatedLead = await recordLeadCallAtomic({
        LeadModel,
        leadId: lead._id,
        salespersonId: uploaderId,
        salespersonName: uploaderName,
        callEventId: req.body.callEventId || req.body.eventId || null,
        recordingObj,
        duration: recordingObj.duration || 0,
        calledAt: callTimestamp,
      });

      if (atomicallyUpdatedLead) {
        finalLead = atomicallyUpdatedLead;
        if ((finalLead.callCount || 0) > prevCallCount) {
          const { AnalyticsModel } = getModels(req);
          await syncRecordingCallToAnalytics({
            AnalyticsModel,
            salespersonId: uploaderId,
            salespersonName: uploaderName,
            duration: recordingObj.duration || 0,
            calledAt: callTimestamp,
          });
        }
        newRecording =
          (finalLead.recordings && finalLead.recordings.find(
            (r) => r._id && r._id.toString() === recordingObj._id.toString()
          )) ||
          (finalLead.recordings && finalLead.recordings[finalLead.recordings.length - 1]) ||
          recordingObj;
      }
    }

    // AI Audio analysis trigger for newly uploaded recording
    if (req.file && ENABLE_AI_AUDIO_ANALYSIS && newRecording) {
      console.log(`[updateLead] [Step 7] Triggering background AI audio analysis for recording ${newRecording._id}...`);
      const orgApiKey = decryptApiKey(req.organization?.aiSettings?.geminiApiKey);
      triggerAudioAnalysis(
        finalLead._id,
        newRecording._id,
        req.file.path,
        req.file.mimetype,
        LeadModel,
        orgApiKey,
        req.organization?._id || req.user?.organizationId,
      ).catch((err) =>
        console.error("[AudioAnalysis] Background analysis error (updateLead):", err),
      );
    } else {
      console.log(`[updateLead] [Step 7] Skipping audio analysis (file present: ${!!req.file}, AI enabled: ${ENABLE_AI_AUDIO_ANALYSIS})`);
    }

    // Status change notification
    if (updateData.status) {
      console.log(`[updateLead] [Step 8] Status changed ("${previousStatus}" -> "${finalLead.status}"). Creating notification for sales managers...`);
      const statusNotif = await NotificationModel.create({
        title: "Lead Status Updated",
        message: `Lead ${finalLead.name || finalLead.phone || "Lead"} status updated to ${finalLead.status}.`,
        type: "lead_update",
        targetRoles: ["sales manager"],
      });
      console.log(`[updateLead] [Step 8] Status update notification created. ID: ${statusNotif._id}`);
    } else {
      console.log("[updateLead] [Step 8] Status field not modified. Skipping status update notification.");
    }

    // When a human user updates this lead, mark any pending AI follow-ups as handled/done
    console.log("[updateLead] [Step 9] Checking pending AI follow-ups to mark as done...");
    try {
      const { FollowupModel } = getModels(req);
      const fuResult = await FollowupModel.updateMany(
        { leadId: id, author: "AI Agent", done: false },
        { $set: { done: true } }
      );
      console.log("[updateLead] [Step 9] Pending AI follow-ups updated:", fuResult);
    } catch (fuErr) {
      console.warn("[updateLead] [Step 9] Error marking pending AI follow-up as done:", fuErr.message);
    }

    // Broadcast real-time updates via Socket.IO
    const io = getIO();
    if (io) {
      const orgId = req.organization?._id || req.user?.organizationId;
      if (orgId) {
        if (recordingObj && newRecording) {
          const callPayload = {
            leadId: finalLead._id.toString(),
            recording: newRecording,
            newRecording: newRecording,
            callCount: finalLead.callCount,
            repCallCounts: finalLead.repCallCounts,
            lastCallAt: finalLead.lastCallAt,
          };
          io.to(`org_${orgId}`).emit("recording_uploaded", callPayload);
          io.to(`org_${orgId}`).emit("lead_call_updated", callPayload);
        }
        io.to(`org_${orgId}`).emit("lead_updated", {
          leadId: finalLead._id,
          lead: finalLead,
        });
      }
    }

    console.log(`[updateLead] [Step 10] Responding with HTTP 200 OK for updated lead ID: ${finalLead._id}`);
    console.log("==================== [updateLead] SUCCESS ====================\n");
    res.json({ success: true, data: finalLead });
  } catch (error) {
    console.error(`[updateLead] [ERROR] Exception caught during lead update for ID ${id}:`, {
      message: error.message,
      stack: error.stack,
    });
    console.log("==================== [updateLead] FAILED ====================\n");
    res.status(400).json({ success: false, message: error.message });
  }
};

export const deleteLead = async (req, res) => {
  try {
    if (req.user?.role === "sales person") {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: Only sales managers and administrators can delete leads",
      });
    }

    const { LeadModel } = getModels(req);
    const { id } = req.params;

    const lead = await LeadModel.findByIdAndDelete(id);

    if (!lead) {
      return res
        .status(404)
        .json({ success: false, message: "Lead not found" });
    }

    res.json({
      success: true,
      message: "Lead deleted successfully",
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

export const updateStatusByWebhook = async (req, res) => {
  try {
    // 1. Webhook Secret Verification (Organization webhookKey or legacy global secret)
    const providedSecret =
      (req.headers &&
        (req.headers["x-webhook-secret"] ||
          req.headers["x-secret-key"] ||
          req.headers["x-api-key"])) ||
      (req.query && (req.query.secret || req.query.apiKey)) ||
      (req.body && (req.body.secret || req.body.apiKey));

    const globalSecret =
      process.env.LEAD_WEBHOOK_SECRET && process.env.LEAD_WEBHOOK_SECRET.trim();

    let matchedOrg = req.organization || null;

    if (providedSecret && !matchedOrg) {
      try {
        const { Organization } = getMasterModels();
        if (Organization && mongoose.connection?.readyState === 1) {
          matchedOrg = await Organization.findOne({ webhookKey: providedSecret });
          if (matchedOrg) {
            req.organization = matchedOrg;
            req.tenantDbName = matchedOrg.tenantDbName;
            req.tenantModels = getTenantModels(matchedOrg.tenantDbName);
          }
        }
      } catch (orgErr) {
        console.error("Error verifying organization by webhookKey:", orgErr);
      }
    }

    const isGlobalValid =
      Boolean(globalSecret && providedSecret && providedSecret === globalSecret);
    const isOrgValid =
      Boolean(matchedOrg && matchedOrg.webhookKey === providedSecret);

    if (!providedSecret || (!isGlobalValid && !isOrgValid)) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized: Invalid or missing webhook secret.",
      });
    }

    // 2. Validate and Extract Phone (Primary lookup per user requirement)
    const rawPhone =
      req.body.phone ||
      req.body.mobile ||
      req.body.phoneNumber ||
      req.body.mobileNumber ||
      "";
    const leadId = req.body.leadId || req.body.id || null;
    const email = req.body.email ? String(req.body.email).trim() : null;

    if (!rawPhone && !leadId && !email) {
      return res.status(400).json({
        success: false,
        message: "Phone number is required to update lead status.",
      });
    }

    // 3. Extract and Validate Target Status (STRICT: only status can be updated)
    const rawStatus =
      req.body.status ||
      req.body.leadStatus ||
      req.body.newStatus ||
      req.body.event ||
      "";

    if (!rawStatus) {
      return res.status(400).json({
        success: false,
        message: "Status is required.",
      });
    }

    const resolvedWebhookStatus = await resolveLeadStatus(
      req.tenantModels,
      req.organization,
      rawStatus
    );

    if (!resolvedWebhookStatus.matched) {
      return res.status(400).json({
        success: false,
        message: `Invalid status "${rawStatus}". Allowed statuses are: ${resolvedWebhookStatus.allowedLabels.join(", ")}.`,
      });
    }

    const targetStatus = resolvedWebhookStatus.status;

    // 4. Resolve Tenant Models & Locate Lead
    const { LeadModel, NotificationModel } = getModels(req);
    let lead = null;

    if (rawPhone) {
      const cleanPhone = String(rawPhone).replace(/\D/g, "");
      const last10Digits =
        cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone;
      lead = await LeadModel.findOne({
        $or: [
          { phone: rawPhone },
          { phone: cleanPhone },
          { phoneNormalized: last10Digits },
          ...(last10Digits.length >= 7
            ? [{ phone: new RegExp(last10Digits + "$") }]
            : []),
        ],
      });
    }

    if (!lead && leadId) {
      try {
        lead = await LeadModel.findById(leadId);
      } catch (idErr) {}
    }

    if (!lead && email) {
      lead = await LeadModel.findOne({
        email: new RegExp("^" + email + "$", "i"),
      });
    }

    if (!lead) {
      return res.status(404).json({
        success: false,
        message: "Lead not found matching the criteria.",
      });
    }

    // 5. Idempotent check: if already at target status
    if (lead.status === targetStatus) {
      return res.status(200).json({
        success: true,
        message: `Lead is already at status "${lead.status}". No update needed.`,
        data: {
          id: lead._id,
          name: lead.name,
          phone: lead.phone,
          status: lead.status,
        },
      });
    }

    const previousStatus = lead.status;

    // 6. STRICT UPDATE GUARD: Only the status fields are updated!
    // Explicitly do not modify name, phone, email, assignedTo, notes, dealValue, etc.
    lead.status = targetStatus;
    lead.statusKey = resolvedWebhookStatus.statusKey;
    lead.statusCategory = resolvedWebhookStatus.statusCategory;
    if (lead.isOldLead) {
      lead.isOldLead = false;
    }
    await lead.save();

    const webhookOrgId = req.organization?._id || req.user?.organizationId;
    if (webhookOrgId) {
      logLeadActivitySafe({
        tenantModels: req.tenantModels,
        organizationId: webhookOrgId,
        leadId: lead._id,
        eventType: "status_changed",
        title: `Status Updated via Webhook: ${previousStatus} → ${targetStatus}`,
        summary: `Webhook status update`,
        source: "webhook",
      }).catch(() => {});
      dispatchAutomationEvent({
        eventType: "status_changed",
        lead,
        previousLead: { status: previousStatus },
        tenantModels: req.tenantModels,
        organization: req.organization || webhookOrgId,
      }).catch(() => {});
    }

    // 7. Notification and Real-time Socket Dispatch
    const targetUsers =
      lead.assignedTo && lead.assignedTo !== "Unassigned"
        ? [lead.assignedTo]
        : [];
    if (NotificationModel) {
      NotificationModel.create({
        title: "Lead Status Webhook Update",
        message: `Lead ${lead.name || lead.phone} status updated from "${previousStatus}" to "${targetStatus}" via webhook.`,
        type: "lead_update",
        targetRoles: ["sales manager"],
        targetUsers,
      }).catch((notifErr) =>
        console.error("Error creating webhook status notification:", notifErr)
      );
    }

    const io = getIO();
    if (io) {
      const orgId =
        req.organization?._id ||
        req.user?.organizationId ||
        lead.organizationId ||
        lead.organization ||
        null;
      const payload = {
        leadId: lead._id,
        status: targetStatus,
        previousStatus,
        lead,
      };
      if (orgId) {
        io.to(`org_${orgId}`).emit("conversation_updated", payload);
        io.to(`org_${orgId}`).emit("lead_status_updated", payload);
      } else {
        console.warn(
          `[Webhook] Skipping un-scoped conversation_updated emit: no orgId for lead ${lead._id}`
        );
      }
    }

    return res.status(200).json({
      success: true,
      message: `Status successfully updated to "${targetStatus}" for lead ${lead.name || lead.phone}.`,
      data: {
        id: lead._id,
        name: lead.name,
        phone: lead.phone,
        status: targetStatus,
        previousStatus,
        updatedAt: lead.updatedAt,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const analyzeRecording = async (req, res) => {
  if (!ENABLE_AI_AUDIO_ANALYSIS) {
    return res.json({
      success: false,
      message: "AI Call Analysis is temporarily disabled.",
    });
  }
  try {
    const { LeadModel } = getModels(req);
    const { id, recordingId } = req.params;
    const lead = await LeadModel.findById(id);
    if (!lead)
      return res
        .status(404)
        .json({ success: false, message: "Lead not found" });

    // Authorized users can trigger analysis for recordings

    const recording = lead.recordings.id(recordingId);
    if (!recording)
      return res
        .status(404)
        .json({ success: false, message: "Recording not found" });

    if (!recording.url || recording.audioDeletedAt) {
      return res.status(410).json({
        success: false,
        message: "This call audio has expired. Any saved transcript is still available.",
      });
    }

    const filePath = resolveCallAudioPath(recording.url);
    if (!filePath || !fs.existsSync(filePath)) {
      return res
        .status(404)
        .json({ success: false, message: "Audio file not found on disk" });
    }

    recording.analysisStatus = "pending";
    await lead.save();

    // Trigger in background
    const orgApiKey = decryptApiKey(req.organization?.aiSettings?.geminiApiKey);
    const orgId = req.organization?._id || req.user?.organizationId;
    triggerAudioAnalysis(
      id,
      recordingId,
      filePath,
      "audio/mpeg",
      LeadModel,
      orgApiKey,
      orgId,
    ).catch((err) =>
      console.error("[AudioAnalysis] Background analysis error (analyzeRecording):", err),
    );

    res.json({
      success: true,
      message: "Transcription and audio analysis queued successfully.",
      recording,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * @desc    Upload an audio recording file directly to a lead
 * @route   POST /api/leads/:id/recordings
 * @access  Protected
 */
export const uploadRecordingForLead = async (req, res) => {
  try {
    const { LeadModel, CallRecordModel, AnalyticsModel } = getModels(req);
    const { id } = req.params;
    const body = req.body || {};

    const androidCall = isAndroidCallEvent(body.callEventId);
    const unlinkedUpload = androidCall && id === "unlinked";
    console.log("[UploadRecording] Handler start:", {
      leadParamId: id,
      userId: req.user?._id || req.user?.id || null,
      orgId: req.organization?._id || req.user?.organizationId || null,
      hasFile: Boolean(req.file),
      file: req.file ? { name: req.file.originalname, mimetype: req.file.mimetype, size: req.file.size } : null,
      callEventId: body.callEventId || null,
      phone: body.phone || null,
      androidCall,
      unlinkedUpload,
    });
    let lead = null;
    if (id && mongoose.Types.ObjectId.isValid(id)) {
      lead = await LeadModel.findById(id);
    }

    // Fallback: If id is a temp ID (e.g. temp-...) or invalid, try finding by phone from req.body or filename
    if (!unlinkedUpload && !lead && body.phone) {
      const cleanPhone = String(body.phone).replace(/\D/g, "");
      const phoneSuffix = cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone;
      if (phoneSuffix.length >= 7) {
        lead = await LeadModel.findOne({ phone: { $regex: phoneSuffix + "$" } }).sort({ createdAt: -1 });
      }
    }

    if (!unlinkedUpload && !lead && req.file?.originalname) {
      const fileDigits = req.file.originalname.replace(/\D/g, "");
      if (fileDigits.length >= 10) {
        const potentialPhone = fileDigits.slice(-10);
        lead = await LeadModel.findOne({ phone: { $regex: potentialPhone + "$" } }).sort({ createdAt: -1 });
      }
    }

    if (!lead && !unlinkedUpload) {
      console.warn("[UploadRecording] Lead not found:", { leadParamId: id, phone: body.phone || null });
      return res.status(404).json({
        success: false,
        message: "Lead not found",
      });
    }

    // If lead is unassigned and sales person uploads recording, auto-assign to them
    if (lead && req.user?.role === "sales person" && (!lead.assignedTo || lead.assignedTo === "Unassigned")) {
      lead.assignedTo = (req.user._id || req.user.id).toString();
      await lead.save();
    }

    if (!req.file) {
      console.warn("[UploadRecording] Missing req.file:", { leadParamId: id, contentType: req.headers["content-type"] });
      return res.status(400).json({
        success: false,
        message: "No audio file provided. Please attach a recording file.",
      });
    }

    await processAudioUpload(req.file);

    const host = req.get("host") || "";
    const basePath = CALL_AUDIO_UPLOAD_URL;
    const protocol =
      req.headers["x-forwarded-proto"] ||
      (host && !host.includes("localhost") ? "https" : req.protocol);
    const fileUrl = `${protocol}://${host}${basePath}${req.file.filename}`;
    const recordingName =
      body.recordingName || req.file.originalname || `Recording_${Date.now()}`;

    const uploaderId = req.user?._id || req.user?.id || null;
    const uploaderName = req.user?.name || "Sales Representative";

    const recordingObj = {
      _id: new mongoose.Types.ObjectId(),
      name: recordingName,
      url: fileUrl,
      duration: parseInt(body.duration) || 0,
      salespersonId: uploaderId,
      salespersonName: uploaderName,
      analysisStatus: ENABLE_AI_AUDIO_ANALYSIS ? "pending" : "paused",
      uploadedAt: new Date(),
    };

    const prevCallCount = lead?.callCount || 0;
    const callTimestamp = body.callTimestamp
      ? new Date(body.callTimestamp)
      : body.startTimestamp
      ? new Date(body.startTimestamp)
      : new Date();

    // Atomically increment callCount, increment repCallCounts, update lastCallAt, and push recording
    let androidResult;
    let updatedLead;
    if (androidCall) {
      androidResult = await recordAndroidCall({
        LeadModel, CallRecordModel, AnalyticsModel,
        organizationId: req.organization?._id || req.user?.organizationId,
        callEventId: body.callEventId, leadId: lead?._id,
        customerPhone: lead?.phone || body.phone, customerName: lead?.name,
        salespersonId: uploaderId, salespersonName: uploaderName,
        callType: body.callType, callStatus: body.status,
        duration: recordingObj.duration, calledAt: body.callTimestamp,
        recordingObj,
      });
      updatedLead = androidResult.updatedLead;
    } else {
      updatedLead = await recordLeadCallAtomic({
        LeadModel, leadId: lead._id,
        salespersonId: uploaderId, salespersonName: uploaderName,
        callEventId: body.callEventId || body.eventId || null,
        recordingObj, duration: recordingObj.duration, calledAt: callTimestamp,
      });
    }

    if (!updatedLead && !androidCall) {
      console.warn("[UploadRecording] recordLeadCallAtomic returned null:", { leadParamId: id });
      return res.status(404).json({ success: false, message: "Lead not found" });
    }

    console.log("[UploadRecording] Stored result:", {
      leadParamId: id,
      androidCall,
      updatedLeadId: updatedLead?._id || null,
      recordingsCount: updatedLead?.recordings?.length ?? null,
      callRecordId: androidResult?.callRecord?._id || null,
      callRecordRecordingId: androidResult?.callRecord?.recordingId || null,
    });

    if (!androidCall && (updatedLead.callCount || 0) > prevCallCount) {
      const { AnalyticsModel } = getModels(req);
      await syncRecordingCallToAnalytics({
        AnalyticsModel,
        salespersonId: uploaderId,
        salespersonName: uploaderName,
        duration: recordingObj.duration || 0,
        calledAt: callTimestamp,
      });
    }

    const canonical = androidResult?.callRecord;
    const savedUpload = updatedLead?.recordings?.find((r) => String(r._id) === String(recordingObj._id));
    const newRecording = savedUpload || (canonical
      ? updatedLead?.recordings?.find((r) => r.callEventId === canonical.callEventId) || {
          _id: canonical.recordingId,
          callEventId: canonical.callEventId,
          name: canonical.recordingName,
          url: canonical.recordingUrl,
          duration: canonical.duration,
        }
      : updatedLead?.recordings?.at(-1) || recordingObj);
    if (canonical && String(canonical.recordingId) !== String(recordingObj._id)) {
      await fs.promises.unlink(req.file.path).catch(() => {});
    }

    if (ENABLE_AI_AUDIO_ANALYSIS && (androidCall ? savedUpload : newRecording)) {
      const orgApiKey = decryptApiKey(req.organization?.aiSettings?.geminiApiKey);
      const orgId = req.organization?._id || req.user?.organizationId;
      triggerAudioAnalysis(
        updatedLead._id,
        newRecording._id,
        req.file.path,
        req.file.mimetype,
        LeadModel,
        orgApiKey,
        orgId,
      ).catch((err) =>
        console.error("[AudioAnalysis] Background analysis error (uploadRecordingForLead):", err),
      );
    }

    const io = getIO();
    if (io && updatedLead) {
      const orgId = req.organization?._id || req.user?.organizationId;
      const payload = {
        leadId: updatedLead._id.toString(),
        recording: newRecording,
        newRecording: newRecording,
        callCount: updatedLead.callCount,
        repCallCounts: updatedLead.repCallCounts,
        lastCallAt: updatedLead.lastCallAt,
      };
      if (orgId) {
        io.to(`org_${orgId}`).emit("recording_uploaded", payload);
        io.to(`org_${orgId}`).emit("lead_call_updated", payload);
        io.to(`org_${orgId}`).emit("lead_updated", {
          leadId: updatedLead._id,
          lead: updatedLead,
        });
      }
    }

    res.status(201).json({
      success: true,
      message: "Recording uploaded successfully. Transcription & analysis started.",
      data: newRecording,
      lead: updatedLead,
    });
  } catch (error) {
    console.error("[UploadRecording] Error:", error);
    res.status(error.status || 500).json({ success: false, message: error.message });
  }
};

/**
 * @desc    Bulk imports leads from Excel (.xlsx, .xls) or CSV into Old Leads
 * @route   POST /api/leads/import-excel
 * @access  Protected / Tenant-scoped
 */
export const importExcelLeads = async (req, res) => {
  if (req.user?.role === "sales person") {
    return res.status(403).json({
      success: false,
      message: "Access forbidden: Only sales managers and administrators can bulk import leads",
    });
  }
  let uploadedFilePath = null;
  try {
    const { LeadModel, UserModel, AssignmentStateModel } = getModels(req);
    const assignmentError = await getLeadAssigneeError(UserModel, req.organization, req.body.assignedTo);
    if (assignmentError) return res.status(400).json({ success: false, message: assignmentError });
    let rows = [];

    // 1. Process from uploaded file or from JSON array
    if (req.file) {
      uploadedFilePath = req.file.path;
      const workbook = XLSX.readFile(uploadedFilePath, { cellDates: true });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      rows = XLSX.utils.sheet_to_json(worksheet, { defval: "" });
    } else if (Array.isArray(req.body.leads) && req.body.leads.length > 0) {
      rows = req.body.leads;
    } else {
      return res.status(400).json({
        success: false,
        message: "No Excel/CSV file or leads array provided.",
      });
    }

    if (rows.length === 0) {
      return res.status(400).json({
        success: false,
        message: "The uploaded spreadsheet contains no data rows.",
      });
    }

    if (req.organization?.isTrial) {
      const currentLeadCount = await LeadModel.countDocuments({});
      if (currentLeadCount + rows.length > TRIAL_LIMITS.maxLeads) {
        return res.status(403).json({
          success: false,
          code: "TRIAL_LIMIT_REACHED",
          message: `Free trial is limited to ${TRIAL_LIMITS.maxLeads} leads. Your workspace has ${currentLeadCount} leads, so this import would exceed the trial limit.`,
        });
      }
    }

    if (rows.length > 1000) {
      return res.status(400).json({
        success: false,
        message: `Maximum batch limit exceeded: Only up to 1000 leads can be imported at once (found ${rows.length} rows). Please split your file and try again.`,
      });
    }

    const batchTag = String(req.body.batchTag || req.body.batchName || "").trim();
    if (!batchTag) {
      return res.status(400).json({
        success: false,
        message: "Batch name is mandatory for Excel imports.",
      });
    }

    const allowedSources = LeadModel.schema?.path("source")?.enumValues || [];
    const requestedSource = String(req.body.source || "").trim();
    if (!requestedSource) {
      return res.status(400).json({
        success: false,
        message: "Lead source is mandatory for Excel imports.",
      });
    }
    if (allowedSources.length > 0 && !allowedSources.includes(requestedSource)) {
      return res.status(400).json({
        success: false,
        message: `Invalid lead source "${requestedSource}". Allowed values: ${allowedSources.join(", ")}`,
      });
    }

    const skipDuplicates = req.body.skipDuplicates !== false;
    const defaultService = req.body.defaultService || "General Enquiry";

    // Detect column name helper
    const findValue = (row, candidates) => {
      for (const key of Object.keys(row)) {
        const cleanKey = key.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
        for (const c of candidates) {
          const cleanCand = c.toLowerCase().replace(/[^a-z0-9]/g, "");
          if (cleanKey === cleanCand) {
            return row[key];
          }
        }
      }
      return "";
    };

    const validDocs = [];
    const duplicateRows = [];
    const invalidRows = [];
    const seenPhonesInFile = new Set();
    const candidatePhones = [];

    // First pass: validate and extract candidate phones
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowIndex = i + 2; // Accounting for 1-based index and header row

      const rawName = String(
        findValue(row, ["name", "fullname", "customername", "leadname", "clientname"]) || ""
      ).trim();

      const rawPhone = String(
        findValue(row, ["phone", "mobile", "mobilenumber", "contact", "contactnumber", "phonenumber", "whatsappnumber"]) || ""
      ).trim();

      const rawEmail = String(
        findValue(row, ["email", "emailaddress"]) || ""
      ).trim();

      const rawService = String(
        findValue(row, ["service", "product", "serviceproduct", "category"]) || ""
      ).trim();

      const rawCity = String(
        findValue(row, ["city", "location", "area"]) || ""
      ).trim();

      const rawCompany = String(
        findValue(row, ["company", "organization", "business", "companyname"]) || ""
      ).trim();

      const rawNotes = String(
        findValue(row, ["notes", "remarks", "comment", "description"]) || ""
      ).trim();

      const cleanDigits = rawPhone.replace(/\D/g, "");
      if (!cleanDigits || cleanDigits.length < 10) {
        invalidRows.push({
          row: rowIndex,
          name: rawName,
          phone: rawPhone,
          reason: "Invalid phone number (must contain at least 10 digits).",
        });
        continue;
      }

      const formattedPhone = cleanDigits;

      if (seenPhonesInFile.has(formattedPhone)) {
        duplicateRows.push({
          row: rowIndex,
          name: rawName,
          phone: formattedPhone,
          reason: "Duplicate number within the same spreadsheet.",
        });
        continue;
      }

      seenPhonesInFile.add(formattedPhone);
      candidatePhones.push(formattedPhone);

      const leadTags = Array.from(new Set([EXCEL_IMPORT_MARKER_TAG, batchTag]));

      validDocs.push({
        name: rawName || `Lead ${formattedPhone.slice(-4)}`,
        phone: formattedPhone,
        email: rawEmail || undefined,
        service: rawService || defaultService,
        city: rawCity,
        company: rawCompany,
        notes: rawNotes,
        source: requestedSource,
        status: "New",
        isOldLead: false,
        hasWhatsAppConsent: true,
        consentSource: requestedSource,
        assignedTo: req.body.assignedTo || "Unassigned",
        tags: leadTags,
        joinedAt: new Date(),
        lastActivity: new Date(),
      });
    }

    // Second pass: Deduplicate against database if skipDuplicates is enabled
    let finalDocsToInsert = validDocs;
    if (skipDuplicates && candidatePhones.length > 0) {
      const last10s = candidatePhones.map((p) => p.slice(-10));
      const existingInDb = await LeadModel.find({
        $or: [
          { phone: { $in: candidatePhones } },
          { phone: { $in: last10s } },
        ],
      }).select("phone");

      const existingPhoneSet = new Set();
      for (const ex of existingInDb) {
        const clean = String(ex.phone || "").replace(/\D/g, "");
        if (clean) {
          existingPhoneSet.add(clean);
          existingPhoneSet.add(clean.slice(-10));
        }
      }

      finalDocsToInsert = [];
      for (const doc of validDocs) {
        const p = doc.phone;
        const p10 = p.slice(-10);
        if (existingPhoneSet.has(p) || existingPhoneSet.has(p10)) {
          duplicateRows.push({
            name: doc.name,
            phone: doc.phone,
            reason: "Lead already exists in CRM database.",
          });
        } else {
          finalDocsToInsert.push(doc);
        }
      }
    }

    // 3. Round-robin assignment if assignedTo is not specified
    if (finalDocsToInsert.length > 0 && (!req.body.assignedTo || req.body.assignedTo === "Unassigned")) {
      const reps = await getAssignableSalesReps(UserModel, req.organization);
      if (reps && reps.length > 0) {
        let state = await AssignmentStateModel.findOne({ key: "leadAssignment" });
        if (!state) {
          state = await AssignmentStateModel.create({
            key: "leadAssignment",
            lastAssignedIndex: -1,
          });
        }
        let currentIndex = state.lastAssignedIndex;
        for (const doc of finalDocsToInsert) {
          currentIndex = (currentIndex + 1) % reps.length;
          doc.assignedTo = reps[currentIndex]._id.toString();
        }
        state.lastAssignedIndex = currentIndex;
        await state.save();
      }
    }

    // 4. Batch insert into Tenant Lead Collection with resilient fallback
    let insertedDocs = [];
    if (finalDocsToInsert.length > 0) {
      try {
        insertedDocs = await LeadModel.insertMany(finalDocsToInsert, {
          ordered: false,
        });
      } catch (insertErr) {
        console.warn("[leadController] insertMany encountered an error:", insertErr.message);
        if (Array.isArray(insertErr.insertedDocs) && insertErr.insertedDocs.length > 0) {
          insertedDocs = insertErr.insertedDocs;
        }
      }

      // If insertMany inserted 0 or was rejected, insert one-by-one with retry
      if (insertedDocs.length === 0 && finalDocsToInsert.length > 0) {
        for (const doc of finalDocsToInsert) {
          try {
            const created = await LeadModel.create(doc);
            if (created) insertedDocs.push(created);
          } catch (singleErr) {
            console.error(`[leadController] Failed to create lead ${doc.phone}:`, singleErr.message);
            if (singleErr.message?.includes("source")) {
              try {
                const retryDoc = { ...doc, source: "Manual Entry" };
                const createdRetry = await LeadModel.create(retryDoc);
                if (createdRetry) {
                  insertedDocs.push(createdRetry);
                  continue;
                }
              } catch (retryErr) {
                // fall through
              }
            }
            invalidRows.push({
              name: doc.name,
              phone: doc.phone,
              reason: singleErr.message,
            });
          }
        }
      }
    }

    // 5. Notify via Socket.IO
    const io = getIO();
    if (io && req.organization?._id) {
      io.to(`org_${req.organization._id}`).emit("leads_imported", {
        count: insertedDocs.length,
        batchTag,
        source: requestedSource,
      });
    }

    res.status(200).json({
      success: true,
      message: `Successfully imported ${insertedDocs.length} leads into Imported / Old Leads (${duplicateRows.length} duplicates skipped, ${invalidRows.length} invalid).`,
      importedCount: insertedDocs.length,
      skippedDuplicates: duplicateRows.length,
      invalidCount: invalidRows.length,
      totalRows: rows.length,
      duplicates: duplicateRows.slice(0, 10),
      invalids: invalidRows.slice(0, 10),
    });
  } catch (error) {
    console.error("[LeadController] Error importing Excel leads:", error);
    res.status(500).json({
      success: false,
      message: `Failed to import leads: ${error.message}`,
    });
  } finally {
    if (uploadedFilePath && fs.existsSync(uploadedFilePath)) {
      try {
        fs.unlinkSync(uploadedFilePath);
      } catch (e) {
        // Ignored
      }
    }
  }
};

/**
 * @desc    Bulk assign multiple leads to a sales representative (sales manager only)
 * @route   PATCH /api/leads/bulk-assign
 * @access  Protected / Sales Manager only
 */
export const bulkAssignLeads = async (req, res) => {
  const normalizedRole = String(req.user?.role || "").trim().toLowerCase();
  if (normalizedRole !== "sales manager") {
    return res.status(403).json({
      success: false,
      message: "Access forbidden: Only sales managers can bulk assign leads",
    });
  }

  try {
    const { LeadModel, UserModel } = getModels(req);
    const { leadIds, assignedTo } = req.body || {};

    if (!Array.isArray(leadIds) || leadIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Please select at least one lead to assign.",
      });
    }

    if (leadIds.length > 1000) {
      return res.status(400).json({
        success: false,
        message: "You can bulk assign up to 1000 leads at a time.",
      });
    }

    const validIds = Array.from(
      new Set(
        leadIds
          .map((id) => String(id || "").trim())
          .filter((id) => mongoose.Types.ObjectId.isValid(id))
      )
    );

    if (validIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No valid lead IDs provided.",
      });
    }

    const targetAssignee = String(assignedTo || "").trim();
    if (!targetAssignee) {
      return res.status(400).json({
        success: false,
        message: "Please select a sales representative to assign the leads to.",
      });
    }

    if (targetAssignee !== "Unassigned") {
      const assignmentError = await getLeadAssigneeError(
        UserModel,
        req.organization,
        targetAssignee
      );
      if (assignmentError) {
        return res.status(400).json({
          success: false,
          message: assignmentError,
        });
      }
    }

    const result = await LeadModel.updateMany(
      { _id: { $in: validIds } },
      { $set: { assignedTo: targetAssignee, lastActivity: new Date() } }
    );

    const io = getIO();
    const orgId = req.organization?._id || req.user?.organizationId;
    if (io && orgId) {
      io.to(`org_${orgId}`).emit("leads_bulk_assigned", {
        leadIds: validIds,
        assignedTo: targetAssignee,
        count: result.modifiedCount ?? result.nModified ?? 0,
      });
    }

    const modifiedCount = result.modifiedCount ?? result.nModified ?? 0;
    const matchedCount = result.matchedCount ?? result.n ?? 0;

    return res.status(200).json({
      success: true,
      message: `Successfully assigned ${modifiedCount} lead${modifiedCount === 1 ? "" : "s"}.`,
      modifiedCount,
      matchedCount,
      assignedTo: targetAssignee,
    });
  } catch (error) {
    console.error("[LeadController] Error bulk assigning leads:", error);
    return res.status(500).json({
      success: false,
      message: `Failed to bulk assign leads: ${error.message}`,
    });
  }
};

// @desc    Process missed call automatically in background (puts into Today's Follow-up & dispatches WhatsApp welcome message)
// @route   POST /api/leads/missed-call
// @access  Protected
export const handleMissedCall = async (req, res) => {
  try {
    const {
      phone,
      number,
      name,
      callTimestamp,
      durationSeconds = 0,
      sendWhatsApp = true,
      service = "General Enquiry",
    } = req.body;

    console.log(`[Missed Call] Received POST /api/leads/missed-call:`, {
      caller: phone,
      receivedSim: number,
      name,
      simSlot: req.body.simSlot ?? req.body.slotIndex ?? req.body.simIndex ?? null,
      isDifferentSim: req.body.isDifferentSim ?? req.body.isDifferentNumber ?? null,
      user: req.user ? { id: req.user._id || req.user.id, role: req.user.role, phone: req.user.phone } : null,
    });

    if (!phone) {
      return res.status(400).json({
        success: false,
        message: "Phone number is required for missed call processing.",
      });
    }

    const androidCall = isAndroidCallEvent(req.body.callEventId);
    if (!androidCall && (!number || !String(number).trim())) {
      return res.status(400).json({
        success: false,
        message: "Received SIM phone number ('number') is required.",
      });
    }

    const {
      LeadModel,
      FollowupModel,
      MessageModel,
      UserModel,
      CallRecordModel,
      AnalyticsModel,
    } = getModels(req);

    let orgId = req.user?.organizationId
      ? req.user.organizationId.toString()
      : req.organization?._id
        ? req.organization._id.toString()
        : null;

    // Clean and normalize caller phone number
    const rawPhone = String(phone).trim();
    const cleanDigits = rawPhone.replace(/\D/g, "");
    const last10Digits =
      cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;
    let normalizedPhone = cleanDigits;
    if (normalizedPhone.length > 10 && normalizedPhone.startsWith("91")) {
      normalizedPhone = normalizedPhone.substring(2);
    }

    // Clean and normalize received SIM number
    const cleanReceived = String(number || "").replace(/\D/g, "");
    const receivedLast10 =
      cleanReceived.length >= 10 ? cleanReceived.slice(-10) : cleanReceived;

    // Build flexible phone query matching
    const orConditions = [];
    if (rawPhone) orConditions.push({ phone: rawPhone });
    if (cleanDigits) orConditions.push({ phone: cleanDigits });
    if (cleanDigits && !cleanDigits.startsWith("+")) orConditions.push({ phone: `+${cleanDigits}` });
    if (normalizedPhone) orConditions.push({ phone: normalizedPhone });
    if (last10Digits.length >= 7) {
      orConditions.push({ phoneNormalized: last10Digits });
      orConditions.push({ phone: new RegExp(last10Digits + "$") });
    }

    const orgTimezone = req.organization?.timezone || "Asia/Kolkata";
    let todayStr = (req.body?.clientDate && /^\d{4}-\d{2}-\d{2}$/.test(req.body.clientDate))
      ? req.body.clientDate
      : "";
    if (!todayStr) {
      try {
        todayStr = new Date().toLocaleDateString("en-CA", { timeZone: orgTimezone });
      } catch (err) {
        todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      }
    }
    const missedTime = callTimestamp ? new Date(callTimestamp) : new Date();
    const timeFormatted = missedTime.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });

    // Schedule follow-up 30 minutes after the missed call
    const followupDate = new Date(missedTime.getTime() + 30 * 60 * 1000);
    const followupTimeFormatted = followupDate.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });

    let lead = await LeadModel.findOne({ $or: orConditions });

    // ================================================================
    // SALES REP RESOLUTION
    // Resolve the receiving sales representative:
    // 1) Explicit rep ID in request body (salesRepId, salesPersonId, repId, userId)
    // 2) Received SIM phone matching UserModel phone
    // 3) Received SIM phone matching WhatsAppSession connectedPhone
    // 4) Auth token user (if role is sales person)
    // 5) Existing lead assignedTo (if assigned to a sales person)
    // ================================================================
    const normalizedUserRole = String(req.user?.role || "").toLowerCase().trim();
    const isRepUser =
      normalizedUserRole === "sales person" ||
      normalizedUserRole === "sales rep" ||
      normalizedUserRole === "sales representative" ||
      normalizedUserRole === "rep" ||
      Boolean(req.user?.isSalesPerson);

    let resolvedRep = null;
    if (isRepUser) {
      resolvedRep = req.user;
    }

    const canQueryUsers = Boolean(req?.tenantModels?.User || (mongoose.connection?.readyState === 1 && UserModel));

    const rawRepIdentifier = String(
      req.body.salesRepId ||
      req.body.salesrepId ||
      req.body.salesPersonId ||
      req.body.salespersonId ||
      req.body.salesRep ||
      req.body.repId ||
      ""
    ).trim();

    if (!resolvedRep && rawRepIdentifier && canQueryUsers) {
      if (mongoose.Types.ObjectId.isValid(rawRepIdentifier)) {
        resolvedRep = await UserModel.findById(rawRepIdentifier)
          .select("name email phone role status organizationId")
          .lean();
      }
      if (!resolvedRep) {
        resolvedRep = await UserModel.findOne({
          $or: [
            { name: new RegExp("^" + rawRepIdentifier + "$", "i") },
            { email: new RegExp("^" + rawRepIdentifier + "$", "i") },
          ],
        })
          .select("name email phone role status organizationId")
          .lean();
      }
    }

    if (!resolvedRep && receivedLast10 && canQueryUsers) {
      resolvedRep = await UserModel.findOne({
        phone: { $regex: receivedLast10 + "$" },
        role: { $in: ["sales person", "sales rep", "rep"] },
      })
        .select("name email phone role status organizationId")
        .lean();

      if (!resolvedRep) {
        const anyUser = await UserModel.findOne({
          phone: { $regex: receivedLast10 + "$" },
        })
          .select("name email phone role status organizationId")
          .lean();
        if (anyUser && !["super_admin", "admin", "sales manager"].includes(anyUser.role)) {
          resolvedRep = anyUser;
        }
      }
    }

    if (!resolvedRep && receivedLast10 && typeof getWhatsAppStatus === "function") {
      try {
        const memStatuses = getWhatsAppStatus(orgId) || [];
        const memMatch = memStatuses.find(
          (m) =>
            m.sessionId?.includes("_user_") &&
            String(m.connectedPhone || "").replace(/\D/g, "").endsWith(receivedLast10)
        );
        if (memMatch && memMatch.sessionId && canQueryUsers) {
          const repMatch = memMatch.sessionId.match(/_user_([a-fA-F0-9]{24})/);
          if (repMatch && UserModel) {
            resolvedRep = await UserModel.findById(repMatch[1])
              .select("name email phone role status organizationId")
              .lean();
          }
        }
      } catch (sessFindErr) {
        console.warn("[Missed Call] Error resolving rep from WhatsApp status:", sessFindErr.message);
      }
    }

    if (!resolvedRep && lead?.assignedTo && canQueryUsers) {
      if (mongoose.Types.ObjectId.isValid(lead.assignedTo)) {
        const assignedDoc = await UserModel.findById(lead.assignedTo)
          .select("name email phone role status organizationId")
          .lean();
        if (assignedDoc && ["sales person", "sales rep", "rep"].includes(assignedDoc.role)) {
          resolvedRep = assignedDoc;
        }
      }
    }

    if (resolvedRep?.role === "sales person" && !isAssignableSalesRep(req.organization, resolvedRep)) {
      return res.status(403).json({ success: false, message: "This sales representative is unavailable for lead assignment." });
    }
    if (!orgId && resolvedRep?.organizationId) {
      orgId = resolvedRep.organizationId.toString();
    }

    const resolvedRepId = resolvedRep ? (resolvedRep._id || resolvedRep.id)?.toString() : null;
    const resolvedRepName = resolvedRep?.name || null;
    const isRepOwnedMissedCall = Boolean(resolvedRep);

    let isNewLead = false;
    const assignedUserId =
      resolvedRepId ||
      (isRepUser ? (req.user._id || req.user.id)?.toString() : null);
    const effectiveRepName =
      resolvedRepName ||
      (isRepUser ? req.user?.name : "") ||
      "Unassigned";

    let callerName = name && name.trim() ? name.trim() : "";
    if (lead) {
      if (!callerName) callerName = lead.name || `Caller ${last10Digits.slice(-4)}`;
      // Existing Lead: Update notes and set status to Missed Call if not already in a terminal won/dnd category
      const isTerminal =
        String(lead.statusCategory || "").toLowerCase() === "won" ||
        String(lead.statusCategory || "").toLowerCase() === "dnd" ||
        String(lead.status || "").toLowerCase() === "converted";
      if (!isTerminal) {
        const missedResolved = await resolveLeadStatus(req.tenantModels, req.organization, "Missed Call");
        lead.status = missedResolved.status || "Missed Call";
        lead.statusKey = missedResolved.statusKey || "missed_call";
        lead.statusCategory = missedResolved.statusCategory || "followup";
      }
      if (assignedUserId && (!lead.assignedTo || lead.assignedTo === "Unassigned")) {
        lead.assignedTo = assignedUserId;
      }

      const missedNote = `[Missed Call] Received on ${missedTime.toLocaleDateString()} at ${timeFormatted}.`;
      if (!androidCall || !String(lead.notes || "").includes(missedNote)) {
        lead.notes = lead.notes ? `${missedNote}\n${lead.notes}` : missedNote;
      }
      await lead.save();
    } else {
      // New Lead: Create fresh lead directly into Missed Calls
      isNewLead = true;
      if (!callerName) callerName = `Caller ${last10Digits.slice(-4)}`;

      const missedLeadData = {
        name: callerName,
        phone: rawPhone.startsWith("+") ? rawPhone : `+91${last10Digits}`,
        source: "Call",
        service: service || "General Enquiry",
        status: "Missed Call",
        nextFollowUp: todayStr,
        followupTime: followupTimeFormatted,
        preferredContactMethod: "Call",
        priority: "High",
        assignedTo: assignedUserId || "Unassigned",
        joinedAt: missedTime,
        notes: `New lead created from missed call received on ${missedTime.toLocaleDateString()} at ${timeFormatted}.`,
      };
      await applyLeadDefaults({
        leadData: missedLeadData,
        tenantModels: req.tenantModels,
        organization: req.organization || orgId,
      });

      const savedLead = await createCallLead(LeadModel, missedLeadData, orgId);
      lead = savedLead.lead;
      isNewLead = savedLead.created;
    }

    if (orgId) {
      logLeadActivitySafe({
        tenantModels: req.tenantModels,
        organizationId: orgId,
        leadId: lead._id,
        eventType: "missed_call",
        title: "Missed Call Received",
        summary: `Missed call from ${rawPhone} at ${timeFormatted}. Follow-up scheduled for ${todayStr} ${followupTimeFormatted}.`,
        source: "call",
        actorName: effectiveRepName,
      }).catch(() => {});
      dispatchAutomationEvent({
        eventType: "missed_call",
        lead,
        tenantModels: req.tenantModels,
        organization: req.organization || orgId,
      }).catch(() => {});
    }

    const callPayload = {
      CallRecordModel, LeadModel, AnalyticsModel,
      organizationId: orgId, callEventId: req.body.callEventId || req.body.eventId || null,
      leadId: lead._id, salespersonId: assignedUserId, salespersonName: effectiveRepName,
      customerName: callerName, customerPhone: rawPhone, callType: "missed",
      callStatus: "missed", duration: durationSeconds, calledAt: missedTime,
      source: req.body.source || "Call", receivedSimNumber: number,
    };
    const callEventResult = androidCall
      ? await recordAndroidCall(callPayload)
      : await recordCallEvent(callPayload);
    if (callEventResult.updatedLead) lead = callEventResult.updatedLead;

    const followup = {
      leadId: lead._id, leadName: lead.name, type: "Call", date: todayStr,
      time: followupTimeFormatted, priority: "High", notes: `Missed call received at ${timeFormatted}.`,
      author: resolvedRepName || (isRepUser ? req.user?.name : "Mobile App") || "Mobile App", done: false,
    };
    let createdFollowup = true;
    if (androidCall) {
      const callFollowupKey = callEventResult.callRecord.callEventId;
      try {
        await FollowupModel.init?.();
        const result = await FollowupModel.updateOne({ callFollowupKey }, { $setOnInsert: followup }, { upsert: true });
        createdFollowup = result.upsertedCount === 1;
      } catch (error) {
        if (error.code !== 11000) throw error;
        createdFollowup = false;
      }
    } else {
      try {
        await FollowupModel.create(followup);
      } catch (error) {
        console.warn("[Missed Call] Note creating Followup entry:", error.message);
      }
    }

    // Broadcast lead update via Socket.IO
    const io = getIO();
    if (io) {
      const room = orgId ? `org_${orgId}` : null;
      if (room) {
        io.to(room).emit("lead_updated", { leadId: lead._id, lead });
      }
    }

    // Automated missed-call reply uses one selected, approved Meta template.
    let whatsappSent = false;
    let whatsappError = null;
    let dispatchedMessageText = "";

    if ((!androidCall || createdFollowup) && sendWhatsApp) {
      try {
        const recentMessage = await MessageModel.findOne({
          leadId: lead._id,
          direction: "outgoing",
          timestamp: { $gte: new Date(Date.now() - 5 * 60 * 1000) },
        });

        if (recentMessage) {
          console.log(`[Missed Call] Skipping duplicate WhatsApp message for lead ${lead._id}.`);
        } else if (lead.hasWhatsAppConsent === false) {
          whatsappError = "Customer has not provided WhatsApp consent.";
        } else {
          const { Organization } = getMasterModels();
          const orgDoc = orgId
            ? await Organization.findById(orgId).lean()
            : null;
          const automationSettings = orgDoc?.aiSettings || req.organization?.aiSettings || {};
          const selectedTemplate = String(automationSettings.missedCallTemplateName || "").trim();
          const [templateName, selectedLanguage] = selectedTemplate.split("::");

          if (!orgDoc || !isOrganizationSubscriptionActive(orgDoc) || !(await canUseChannel(orgDoc, req.tenantModels, "whatsapp"))) {
            whatsappError = "WhatsApp access is paused for this organization.";
          } else if (automationSettings.missedCallMessageEnabled === false) {
            console.log("[Missed Call] WhatsApp automation is disabled for this organization.");
          } else if (!templateName) {
            whatsappError = "Select an approved missed-call template in WhatsApp Automations.";
          } else {
            const waAccount = await (req.tenantModels?.WAAccount || WAAccount).findOne({
              organizationId: orgId,
              userId: null,
              status: { $in: ["connected", "syncing"] },
            });
            if (!waAccount?.accessTokenEncrypted) {
              whatsappError = "No active WhatsApp Cloud API connection found for this organization.";
            } else {
              const TemplateModel = req.tenantModels?.WhatsAppTemplate;
              const template = TemplateModel
                ? await TemplateModel.findOne({
                    name: templateName,
                    status: "APPROVED",
                    isActive: true,
                    ...(waAccount.wabaId ? { wabaId: waAccount.wabaId } : {}),
                    ...(selectedLanguage ? { language: selectedLanguage } : {}),
                  }).lean()
                : null;
              if (!template) {
                whatsappError = `The selected WhatsApp template '${templateName}' is not approved or synced for the active WhatsApp Business Account.`;
              } else {
                const payload = buildAutomationTemplatePayload(template, {
                  name: callerName || "there",
                  company: automationSettings.companyName || orgDoc?.name || "Our Team",
                  service: service || "General Enquiry",
                  callbackNumber: String(number || "").trim(),
                  headerMediaUrl: automationSettings.missedCallHeaderMediaUrl || "",
                });
                const sendRes = await sendTemplateMessage({
                  phoneNumberId: waAccount.phoneNumberId,
                  accessToken: decryptApiKey(waAccount.accessTokenEncrypted),
                  toPhone: cleanDigits,
                  templateName: template.name,
                  languageCode: template.language || "en_US",
                  components: payload.components,
                });
                dispatchedMessageText = payload.renderedBody;
                const senderName = resolvedRepName || req.user?.name || "Sales Team";
                await MessageModel.create({
                  messageId: sendRes.metaMessageId || `missed_call_${Date.now()}`,
                  wamid: sendRes.metaMessageId || null,
                  leadId: lead._id,
                  sender: senderName,
                  senderName,
                  direction: "outgoing",
                  messageType: "template",
                  text: dispatchedMessageText || template.name,
                  timestamp: new Date(),
                  source: "cloud_api",
                  status: "sent",
                  salesRepId: waAccount.userId || (req.user?.role === "sales person" ? req.user._id : null),
                });
                whatsappSent = true;
                console.log(`[Missed Call] Sent approved template '${template.name}' to ${cleanDigits}.`);
              }
            }
          }
        }
      } catch (waErr) {
        console.warn("[Missed Call] WhatsApp automation failed:", waErr.message);
        whatsappError = waErr.message;
      }
    }

    return res.status(200).json({
      success: true,
      message: "Missed call processed successfully. Lead is scheduled in Today's Follow-up.",
      data: {
        lead,
        isNewLead,
        todayFollowupDate: todayStr,
        whatsappSent,
        whatsappError,
        dispatchedMessageText,
        receivedSimNumber: number,
      },
    });
  } catch (error) {
    console.error("[Missed Call] Error processing missed call:", error);
    return res.status(error.status || 500).json({
      success: false,
      message: `Failed to process missed call: ${error.message}`,
    });
  }
};

// @desc    Assign sales rep to lead by phone number if he is not already the assigned sales rep
// @route   POST /api/leads/inbound-call
// @access  Protected
export const handleInboundCall = async (req, res) => {
  console.log("\n==================== [handleInboundCall] START ====================");
  console.log(`[handleInboundCall] [Step 1] Request received at ${new Date().toISOString()}`);
  console.log("[handleInboundCall] [Step 1] Request Body:", JSON.stringify(req.body, null, 2));
  console.log("[handleInboundCall] [Step 1] Auth User from Token:", req.user ? {
    id: req.user._id || req.user.id,
    name: req.user.name,
    email: req.user.email,
    role: req.user.role,
  } : "None");

  try {
    const { LeadModel, UserModel, NotificationModel, FollowupModel } = getModels(req);

    // 1. Extract phone number (accepts phone, number, or phoneNumber)
    const rawPhone = String(req.body.phone || req.body.number || req.body.phoneNumber || "").trim();

    if (!rawPhone) {
      console.warn("[handleInboundCall] [Step 1] REJECTED: Phone number is required.");
      console.log("==================== [handleInboundCall] FAILED ====================\n");
      return res.status(400).json({
        success: false,
        message: "Phone number (phone or number) is required.",
      });
    }

    // 2. Resolve target sales rep (supports salesRepId, salesPersonId, salesRep, repId, userId, id, name, email, or Bearer token)
    const rawRepIdentifier = String(
      req.body.salesRepId ||
      req.body.salesrepId ||
      req.body.salesPersonId ||
      req.body.salespersonId ||
      req.body.salesRep ||
      req.body.salesrep ||
      req.body.salesPerson ||
      req.body.salesperson ||
      req.body.repId ||
      req.body.userId ||
      req.body.id ||
      req.user?._id ||
      req.user?.id ||
      ""
    ).trim();

    if (!rawRepIdentifier) {
      console.warn("[handleInboundCall] [Step 1] REJECTED: Sales rep ID or Bearer token is required.");
      console.log("==================== [handleInboundCall] FAILED ====================\n");
      return res.status(400).json({
        success: false,
        message: "Sales rep identification is required (pass salesRepId/salesRep in body or Authorization token in header).",
      });
    }

    // Fetch user details for target sales rep by ID, Name, or Email
    let targetRepDoc = null;
    if (mongoose.Types.ObjectId.isValid(rawRepIdentifier)) {
      targetRepDoc = await UserModel.findById(rawRepIdentifier).select("name email role status");
    }
    if (!targetRepDoc) {
      targetRepDoc = await UserModel.findOne({
        $or: [
          { name: new RegExp("^" + rawRepIdentifier + "$", "i") },
          { email: new RegExp("^" + rawRepIdentifier + "$", "i") },
        ],
      }).select("name email role status");
    }
    if (!targetRepDoc && req.user) {
      targetRepDoc = req.user;
    }
    if (targetRepDoc?.role === "sales person" && !isAssignableSalesRep(req.organization, targetRepDoc)) {
      return res.status(403).json({ success: false, message: "This sales representative is unavailable for lead assignment." });
    }

    const targetRepId = targetRepDoc ? (targetRepDoc._id || targetRepDoc.id).toString() : rawRepIdentifier;
    const targetRepName = targetRepDoc?.name || "Sales Representative";

    console.log(`[handleInboundCall] [Step 2] Resolved Target Sales Rep: "${targetRepName}" (ID: ${targetRepId})`);

    // 3. Normalize phone number for search (match last 10 digits)
    const cleanDigits = rawPhone.replace(/\D/g, "");
    const last10Digits = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;
    let normalizedPhone = cleanDigits;
    if (normalizedPhone.length > 10 && normalizedPhone.startsWith("91")) {
      normalizedPhone = normalizedPhone.substring(2);
    }

    const orConditions = [];
    if (rawPhone) orConditions.push({ phone: rawPhone });
    if (cleanDigits) orConditions.push({ phone: cleanDigits });
    if (cleanDigits && !cleanDigits.startsWith("+")) orConditions.push({ phone: `+${cleanDigits}` });
    if (normalizedPhone) orConditions.push({ phone: normalizedPhone });
    if (last10Digits.length >= 7) {
      orConditions.push({ phone: new RegExp(last10Digits + "$") });
    }

    console.log(`[handleInboundCall] [Step 3] Looking up lead matching phone: "${rawPhone}" (clean10: "${last10Digits}")...`);
    let lead = await LeadModel.findOne({ $or: orConditions });

    if (!lead) {
      console.warn(`[handleInboundCall] [Step 3] NOT FOUND: No lead found with phone: ${rawPhone}`);
      console.log("==================== [handleInboundCall] NOT FOUND ====================\n");
      return res.status(404).json({
        success: false,
        message: `Lead not found with phone number ${rawPhone}.`,
      });
    }

    console.log("[handleInboundCall] [Step 4] Lead located:", {
      id: lead._id,
      name: lead.name,
      phone: lead.phone,
      currentAssignedTo: lead.assignedTo,
      status: lead.status,
    });

    const currentAssigneeRaw = String(lead.assignedTo || "").trim();

    // 4. Check if lead is ALREADY assigned to this sales rep
    const isAlreadyAssigned =
      currentAssigneeRaw === targetRepId ||
      (targetRepName && currentAssigneeRaw.toLowerCase() === targetRepName.toLowerCase());

    if (isAlreadyAssigned) {
      console.log(`[handleInboundCall] [Step 5] Lead is ALREADY assigned to ${targetRepName} (${targetRepId}). No reassignment needed.`);
      console.log("==================== [handleInboundCall] ALREADY ASSIGNED ====================\n");
      return res.status(200).json({
        success: true,
        isReassigned: false,
        previousAssignee: null,
        currentAssignee: {
          id: targetRepId,
          name: targetRepName,
        },
        message: `Lead is already assigned to ${targetRepName}.`,
        data: lead,
      });
    }

    // 5. Sales rep is NOT the current sales rep -> REASSIGN TO THIS SALES REP!
    console.log(`[handleInboundCall] [Step 5] Sales rep is NOT current assignee (${currentAssigneeRaw}). Reassigning to ${targetRepName} (${targetRepId})...`);

    let prevRepName = currentAssigneeRaw || "Unassigned";
    let prevRepId = currentAssigneeRaw;

    if (currentAssigneeRaw && currentAssigneeRaw !== "Unassigned") {
      if (mongoose.Types.ObjectId.isValid(currentAssigneeRaw)) {
        const prevUser = await UserModel.findById(currentAssigneeRaw).select("name");
        if (prevUser) {
          prevRepName = prevUser.name;
          prevRepId = prevUser._id.toString();
        }
      } else {
        const prevUser = await UserModel.findOne({ name: currentAssigneeRaw }).select("name");
        if (prevUser) {
          prevRepId = prevUser._id.toString();
        }
      }
    }

    // Format transfer note
    const now = new Date();
    const dateFormatted = now.toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
    const timeFormatted = now.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const transferNote = `[Inbound Call Reassignment] Lead reassigned from ${prevRepName} to ${targetRepName} on ${dateFormatted} at ${timeFormatted}.`;
    const updatedNotes = lead.notes ? `${transferNote}\n${lead.notes}` : transferNote;

    // Use direct atomic findByIdAndUpdate with $set to guarantee MongoDB Mixed type persistence
    const updatedLead = await LeadModel.findByIdAndUpdate(
      lead._id,
      {
        $set: {
          assignedTo: targetRepId,
          notes: updatedNotes,
        },
      },
      { returnDocument: 'after' }
    );

    console.log(`[handleInboundCall] [Step 5] Lead ${updatedLead._id} atomically updated in MongoDB: assignedTo = ${updatedLead.assignedTo}`);

    // Notify previous rep & sales managers
    try {
      const notifTargetUsers = [];
      if (mongoose.Types.ObjectId.isValid(prevRepId) && prevRepId !== targetRepId) {
        notifTargetUsers.push(prevRepId);
      }

      await NotificationModel.create({
        title: "Lead Reassigned (Customer Inbound Call)",
        message: `Lead ${updatedLead.name || updatedLead.phone} was reassigned to ${targetRepName}.`,
        type: "lead_reassigned",
        targetRoles: ["sales manager"],
        targetUsers: notifTargetUsers,
      });
      console.log(`[handleInboundCall] [Step 5] Notification dispatched for reassignment.`);
    } catch (nErr) {
      console.warn("[handleInboundCall] Notification warning:", nErr.message);
    }

    // Record activity in Followup timeline
    try {
      await FollowupModel.create({
        leadId: updatedLead._id,
        leadName: updatedLead.name,
        type: "Lead Reassigned",
        date: now.toISOString().split("T")[0],
        time: timeFormatted,
        priority: "Medium",
        notes: `Inbound touchpoint: Lead ownership reassigned from ${prevRepName} to ${targetRepName}.`,
        author: targetRepName,
        done: true,
      });
      console.log(`[handleInboundCall] [Step 5] Followup activity log recorded.`);
    } catch (fErr) {
      console.warn("[handleInboundCall] Followup log warning:", fErr.message);
    }

    // Broadcast real-time update via Socket.IO
    const io = getIO();
    if (io) {
      const orgId =
        req.user?.organizationId ||
        req.organization?._id ||
        updatedLead.organizationId ||
        updatedLead.organization;
      const payload = {
        leadId: updatedLead._id.toString(),
        newAssignee: targetRepId,
        newAssigneeName: targetRepName,
        previousAssignee: prevRepId,
        previousAssigneeName: prevRepName,
        lead: updatedLead,
      };
      if (orgId) {
        io.to(`org_${orgId}`).emit("lead_reassigned", payload);
        io.to(`org_${orgId}`).emit("lead_updated", { leadId: updatedLead._id, lead: updatedLead });
      } else {
        console.warn(
          `[handleInboundCall] Skipping un-scoped socket emits: no orgId found for lead ${updatedLead._id}`
        );
      }
      console.log("[handleInboundCall] [Step 5] Socket.IO broadcast emitted.");
    }

    console.log(`[handleInboundCall] [Step 6] Responding with HTTP 200 OK for reassigned lead ID: ${updatedLead._id}`);
    console.log("==================== [handleInboundCall] SUCCESS ====================\n");

    return res.status(200).json({
      success: true,
      isReassigned: true,
      previousAssignee: {
        id: prevRepId,
        name: prevRepName,
      },
      currentAssignee: {
        id: targetRepId,
        name: targetRepName,
      },
      message: `Lead ${updatedLead.name || updatedLead.phone} successfully reassigned from ${prevRepName} to ${targetRepName}.`,
      data: updatedLead,
    });
  } catch (error) {
    console.error("[handleInboundCall] [ERROR]:", error);
    console.log("==================== [handleInboundCall] FAILED ====================\n");
    return res.status(500).json({
      success: false,
      message: `Failed to process inbound call reassignment: ${error.message}`,
    });
  }
};

/**
 * @desc    Idempotently migrates legacy isOldLead: true leads to the tag/source-based flow
 * @route   POST /api/leads/migrate-old-leads
 * @access  Protected (Manager / Admin)
 */
export const migrateLegacyOldLeads = async (req, res) => {
  if (req.user?.role === "sales person" && !req.user?.isOrgOwner) {
    return res.status(403).json({
      success: false,
      message: "Access forbidden: Only managers and administrators can migrate legacy leads",
    });
  }

  try {
    const { LeadModel } = getModels(req);
    const legacyLeads = await LeadModel.find({ isOldLead: true }).select("_id tags source");

    if (legacyLeads.length === 0) {
      return res.status(200).json({
        success: true,
        migratedCount: 0,
        message: "No legacy isOldLead records found to migrate.",
      });
    }

    const bulkOps = legacyLeads.map((lead) => {
      const existingTags = Array.isArray(lead.tags) ? lead.tags.filter(Boolean) : [];
      const hasCustomBatch = existingTags.some(
        (t) => t !== EXCEL_IMPORT_MARKER_TAG && t !== "Excel Imports"
      );
      const nextTags = Array.from(
        new Set([
          EXCEL_IMPORT_MARKER_TAG,
          ...existingTags,
          ...(hasCustomBatch ? [] : ["Legacy-Import"]),
        ])
      );

      return {
        updateOne: {
          filter: { _id: lead._id },
          update: {
            $set: {
              isOldLead: false,
              tags: nextTags,
              source: lead.source || EXCEL_IMPORT_MARKER_TAG,
            },
          },
        },
      };
    });

    const result = await LeadModel.bulkWrite(bulkOps);
    return res.status(200).json({
      success: true,
      migratedCount: result.modifiedCount || legacyLeads.length,
      message: `Successfully migrated ${result.modifiedCount || legacyLeads.length} legacy leads to tag-based flow.`,
    });
  } catch (error) {
    console.error("[migrateLegacyOldLeads] Error:", error);
    return res.status(500).json({
      success: false,
      message: `Failed to migrate legacy leads: ${error.message}`,
    });
  }
};

