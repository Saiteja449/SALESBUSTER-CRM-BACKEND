import mongoose from "mongoose";
import Lead from "../models/Lead.js";
import User from "../models/User.js";
import AssignmentState from "../models/AssignmentState.js";
import Followup from "../models/Followup.js";
import Notification from "../models/Notification.js";
import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";
import AILog from "../models/AILog.js";
import SystemSettings from "../models/SystemSettings.js";
import WhatsAppSession from "../models/WhatsAppSession.js";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";
import { getIO } from "../socket/socket.js";
import fs from "fs";
import path from "path";
import { processAudioUpload } from "../utils/audioConverter.js";
import { analyzeAudioFile } from "../services/audioAnalysisService.js";

import { recordAiUsage, checkAiQuotaAvailable, reserveAiQuota, releaseAiQuota } from "../services/aiUsageService.js";
import * as XLSX from "xlsx";
import { decryptApiKey } from "../utils/encryption.js";
import WAAccount from "../models/WhatsAppAccount.js";
import { sendTemplateMessage } from "../services/whatsappCloudService.js";
import { sendAutomatedLeadWhatsAppMessage } from "../services/leadWorkflowWorker.js";
import { recordLeadCallAtomic } from "../services/leadCallService.js";
import CallRecord from "../models/CallRecord.js";
import TelecallerAnalytics from "../models/TelecallerAnalytics.js";
import { recordCallEvent } from "../services/callEventService.js";
import { TRIAL_LIMITS } from "../middleware/trialLimitMiddleware.js";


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
  AILogModel: req?.tenantModels?.AILog || AILog,
  SystemSettingsModel: req?.tenantModels?.SystemSettings || SystemSettings,
  WhatsAppSessionModel: req?.tenantModels?.WhatsAppSession || WhatsAppSession,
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
    const result = await analyzeAudioFile(filePath, mimeType, orgApiKey);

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
        q.isOldLead = true;
        q.status = { $regex: new RegExp("^new$", "i") };
      } else if (tab === "New") {
        q.isOldLead = { $ne: true };
        q.$or = [
          { status: { $regex: new RegExp("^new$", "i") } },
          { folder: "New Leads" },
        ];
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
      } else if (tab === "NotAttended") {
        q.$or = [
          { status: { $regex: new RegExp("^not attended$", "i") } },
          { folder: "Not Attended" },
          { "sla.slaBreached": true },
        ];
      } else if (tab === "NotResponding") {
        q.$or = [
          { status: { $regex: new RegExp("^not responding$", "i") } },
          { folder: "Not Responding" },
          { "cadence.type": "Active_NotResponding" },
        ];
      } else if (tab === "PriceIssue") {
        q.$or = [
          { status: { $regex: new RegExp("^price issue$", "i") } },
          { folder: "Price Issue" },
        ];
      } else if (tab === "NotInterested") {
        q.$or = [
          { status: { $regex: new RegExp("^not interested$", "i") } },
          { folder: "Not Interested" },
        ];
      } else if (tab === "Jobs") {
        q.$or = [
          { status: { $in: [new RegExp("^job seeker$", "i"), new RegExp("^jobs?$", "i")] } },
          { folder: "Jobs" },
        ];
      } else if (tab === "FutureLeads") {
        q.$or = [
          { status: { $regex: new RegExp("^future leads?$", "i") } },
          { folder: "Future Leads" },
        ];
      } else if (tab === "Irrelevant") {
        q.$or = [
          { status: { $regex: new RegExp("^irrelevant", "i") } },
          { folder: "Irrelevant" },
        ];
      } else if (tab === "Collab") {
        q.$or = [
          { status: { $regex: new RegExp("^collab", "i") } },
          { folder: "Collab Opportunity" },
        ];
      } else if (tab === "InstalledApp") {
        q.$or = [
          { status: { $regex: new RegExp("^installed app$", "i") } },
          { folder: "Installed App" },
        ];
      } else if (tab === "JobPosted") {
        q.$or = [
          { status: { $regex: new RegExp("^job posted$", "i") } },
          { folder: "Job Posted" },
        ];
      } else if (tab === "DND") {
        q.$or = [
          { status: { $regex: new RegExp("^dnd$", "i") } },
          { folder: "DND" },
          { isOptedOut: true },
        ];
      } else if (tab === "Converted") {
        q.status = { $regex: new RegExp("^converted$", "i") };
      } else if (tab === "Lost") {
        q.status = {
          $in: [
            new RegExp("^price issue$", "i"),
            new RegExp("^not interested$", "i"),
          ],
        };
      } else if (tab === "MissedCalls") {
        q.status = { $regex: new RegExp("^missed call$", "i") };
      }
    };

    applyTabFilter(query, leadTypeTab);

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
            { $sort: { createdAt: -1, _id: -1 } },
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
                isOldLead: true,
                status: { $regex: new RegExp("^new$", "i") },
              },
            },
            { $count: "count" },
          ],
          New: [
            {
              $match: {
                isOldLead: { $ne: true },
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
          MissedCalls: [
            {
              $match: {
                status: { $regex: new RegExp("^missed call$", "i") },
              },
            },
            { $count: "count" },
          ],
          NotResponding: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^not responding$", "i") } },
                  { folder: "Not Responding" },
                  { "cadence.type": "Active_NotResponding" },
                ],
              },
            },
            { $count: "count" },
          ],
          PriceIssue: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^price issue$", "i") } },
                  { folder: "Price Issue" },
                ],
              },
            },
            { $count: "count" },
          ],
          NotInterested: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^not interested$", "i") } },
                  { folder: "Not Interested" },
                ],
              },
            },
            { $count: "count" },
          ],
          Jobs: [
            {
              $match: {
                $or: [
                  { status: { $in: [new RegExp("^job seeker$", "i"), new RegExp("^jobs?$", "i")] } },
                  { folder: "Jobs" },
                ],
              },
            },
            { $count: "count" },
          ],
          FutureLeads: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^future leads?$", "i") } },
                  { folder: "Future Leads" },
                ],
              },
            },
            { $count: "count" },
          ],
          Irrelevant: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^irrelevant", "i") } },
                  { folder: "Irrelevant" },
                ],
              },
            },
            { $count: "count" },
          ],
          Collab: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^collab", "i") } },
                  { folder: "Collab Opportunity" },
                ],
              },
            },
            { $count: "count" },
          ],
          InstalledApp: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^installed app$", "i") } },
                  { folder: "Installed App" },
                ],
              },
            },
            { $count: "count" },
          ],
          JobPosted: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^job posted$", "i") } },
                  { folder: "Job Posted" },
                ],
              },
            },
            { $count: "count" },
          ],
          DND: [
            {
              $match: {
                $or: [
                  { status: { $regex: new RegExp("^dnd$", "i") } },
                  { folder: "DND" },
                  { isOptedOut: true },
                ],
              },
            },
            { $count: "count" },
          ],
        },
      },
    ]);

    const leads = (leadResults.page || []).map((lead) => ({ ...lead, id: String(lead._id) }));
    const totalCount = leadResults.total?.[0]?.count || 0;

    const counts = {
      OldLeads: leadResults.OldLeads?.[0]?.count || 0,
      New: leadResults.New?.[0]?.count || 0,
      TodayFollowup: leadResults.TodayFollowup?.[0]?.count || 0,
      UpcomingFollowup: leadResults.UpcomingFollowup?.[0]?.count || 0,
      Converted: leadResults.Converted?.[0]?.count || 0,
      NotAttended: leadResults.NotAttended?.[0]?.count || 0,
      Lost: leadResults.Lost?.[0]?.count || 0,
      MissedCalls: leadResults.MissedCalls?.[0]?.count || 0,
      NotResponding: leadResults.NotResponding?.[0]?.count || 0,
      PriceIssue: leadResults.PriceIssue?.[0]?.count || 0,
      NotInterested: leadResults.NotInterested?.[0]?.count || 0,
      Jobs: leadResults.Jobs?.[0]?.count || 0,
      FutureLeads: leadResults.FutureLeads?.[0]?.count || 0,
      Irrelevant: leadResults.Irrelevant?.[0]?.count || 0,
      Collab: leadResults.Collab?.[0]?.count || 0,
      InstalledApp: leadResults.InstalledApp?.[0]?.count || 0,
      JobPosted: leadResults.JobPosted?.[0]?.count || 0,
      DND: leadResults.DND?.[0]?.count || 0,
    };

    res.json({
      success: true,
      leads,
      totalCount,
      totalPages: Math.ceil(totalCount / limitNum),
      currentPage: pageNum,
      tabCounts: counts,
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

    // Lead assignment logic
    console.log(`[createLead] [Step 5] Resolving lead assignment. User role: "${req.user?.role}", Requested assignedTo: "${leadData.assignedTo}"`);
    if (req.user?.role === "sales person") {
      leadData.assignedTo = (req.user._id || req.user.id).toString();
      console.log(`[createLead] [Step 5] Creator is sales person. Auto-assigned to self (${leadData.assignedTo})`);
    } else if (!leadData.assignedTo || leadData.assignedTo === "Unassigned") {
      console.log("[createLead] [Step 5] Lead assignedTo is empty or 'Unassigned'. Checking round-robin distribution...");
      const reps = await UserModel.find({ role: "sales person" }).sort({
        _id: 1,
      });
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
      const basePath = "/uploads/";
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
    console.log("[createLead] [Step 8] Saving new lead to database...");
    leadData.folder = leadData.folder || "New Leads";
    leadData.status = leadData.status || "New";
    if (!leadData.sla) {
      leadData.sla = {
        enteredNewAt: new Date(),
        firstActionAt: null,
        slaBreached: false,
      };
    }
    const lead = await LeadModel.create(leadData);
    console.log(`[createLead] [Step 8] Lead saved successfully. ID: ${lead._id}, Name: "${lead.name}", Status: "${lead.status}"`);

    // Auto Msg for New Leads (non-blocking)
    if (lead.status === "New" || lead.folder === "New Leads") {
      sendAutomatedLeadWhatsAppMessage({
        lead,
        org: req.organization,
        tenantModels: req.tenantModels,
        stage: "new_lead",
      }).catch(() => {});
    }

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

    if (isRepUser && !isLeadAssignedToRep(lead, req.user)) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to view this lead.",
      });
    }

    res.json({
      success: true,
      data: {
        ...lead,
        id: String(lead._id),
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
    const { LeadModel, NotificationModel } = getModels(req);
    const updateData = req.body || {};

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
      const basePath = "/uploads/";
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

    // Update first action SLA tracking
    if (!lead.sla) {
      lead.sla = { enteredNewAt: lead.createdAt || new Date() };
    }
    if (!lead.sla.firstActionAt) {
      lead.sla.firstActionAt = new Date();
    }

const STATUS_TO_FOLDER_MAP = {
  new: "New Leads",
  "missed call": "New Leads",
  "not attended": "Not Attended",
  "not responding": "Not Responding",
  "follow up": "Upcoming Followup",
  priority: "Priority",
  "job seeker": "Jobs",
  jobs: "Jobs",
  "collab opportunity": "Collab Opportunity",
  "not interested": "Not Interested",
  "price issue": "Price Issue",
  irrelevant: "Irrelevant",
  "installed app": "Installed App",
  "job posted": "Job Posted",
  dnd: "DND",
  "future leads": "Future Leads",
  converted: "Converted",
};

/**
 * Applies folder, priority/DND flags, and automated cadence state for a lead status change.
 */
const applyStatusToLeadFolderAndCadence = (lead, rawStatus, orgSettings = {}) => {
  if (!rawStatus) return;
  const s = String(rawStatus).trim().toLowerCase();
  const mappedFolder = STATUS_TO_FOLDER_MAP[s];
  if (mappedFolder) {
    lead.folder = mappedFolder;
  }

  if (s === "not responding") {
    const maxFollowups = orgSettings.notRespondingMaxFollowups || 5;
    const intervals = orgSettings.notRespondingIntervalDays || [1, 3, 6, 10, 15];
    const firstInterval = intervals[0] || 1;
    lead.cadence = {
      type: "Active_NotResponding",
      followupCount: 0,
      maxFollowups,
      cadenceStartDate: new Date(),
      lastCadenceSentAt: null,
      nextCadenceScheduledAt: new Date(Date.now() + firstInterval * 24 * 60 * 60 * 1000),
    };
  } else if (s === "future leads") {
    const dripDays = orgSettings.futureLeadsDripIntervalDays || 15;
    lead.cadence = {
      type: "Drip_FutureLeads",
      followupCount: 0,
      maxFollowups: 0,
      cadenceStartDate: new Date(),
      lastCadenceSentAt: null,
      nextCadenceScheduledAt: new Date(Date.now() + dripDays * 24 * 60 * 60 * 1000),
    };
  } else if (s === "dnd") {
    lead.isOptedOut = true;
  } else if (s === "priority") {
    lead.priorityLevel = "High";
  }
};

// Auto-folder mapping and cadence trigger on status changes
    if (updateData.status) {
      applyStatusToLeadFolderAndCadence(lead, updateData.status, req.organization?.workflowSettings || {});
    }

    const previousStatus = lead.status;
    console.log("[updateLead] [Step 6] Applying update fields to lead model:", updateData);
    lead.set(updateData);
    await lead.save();
    console.log(`[updateLead] [Step 6] Lead document saved to DB. ID: ${lead._id}, Previous Status: "${previousStatus}", Current Status: "${lead.status}"`);

    let finalLead = lead;
    let newRecording = null;
    if (recordingObj) {
      // Atomically add recording, increment callCount, increment repCallCounts, update lastCallAt
      const atomicallyUpdatedLead = await recordLeadCallAtomic({
        LeadModel,
        leadId: lead._id,
        salespersonId: uploaderId,
        salespersonName: uploaderName,
        callEventId: req.body.callEventId || req.body.eventId || null,
        recordingObj,
        duration: recordingObj.duration || 0,
        calledAt: req.body.callTimestamp ? new Date(req.body.callTimestamp) : (req.body.startTimestamp ? new Date(req.body.startTimestamp) : new Date()),
      });

      if (atomicallyUpdatedLead) {
        finalLead = atomicallyUpdatedLead;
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

    const statusMap = {
      "new": "New",
      "missed call": "Missed Call",
      "missed_call": "Missed Call",
      "follow up": "Follow Up",
      "followup": "Follow Up",
      "follow_up": "Follow Up",
      "not interested": "Not Interested",
      "not_interested": "Not Interested",
      "not attended": "Not Attended",
      "not_attended": "Not Attended",
      "not responding": "Not Responding",
      "not_responding": "Not Responding",
      "future leads": "Future Leads",
      "future_leads": "Future Leads",
      "price issue": "Price Issue",
      "price_issue": "Price Issue",
      "collab opportunity": "Collab Opportunity",
      "collab_opportunity": "Collab Opportunity",
      "job seeker": "Job Seeker",
      "job_seeker": "Job Seeker",
      "jobs": "Jobs",
      "irrelevant": "Irrelevant",
      "installed app": "Installed App",
      "installed_app": "Installed App",
      "job posted": "Job Posted",
      "job_posted": "Job Posted",
      "priority": "Priority",
      "dnd": "DND",
      "converted": "Converted",
    };

    const normalizedStatusKey = String(rawStatus).trim().toLowerCase();
    const targetStatus = statusMap[normalizedStatusKey];

    if (!targetStatus) {
      return res.status(400).json({
        success: false,
        message: "Invalid status provided.",
      });
    }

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

    // 6. STRICT UPDATE GUARD: Only the status field is updated!
    // Explicitly do not modify name, phone, email, assignedTo, notes, dealValue, etc.
    lead.status = targetStatus;
    applyStatusToLeadFolderAndCadence(lead, targetStatus, req.organization?.workflowSettings || {});
    await lead.save();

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

    let filename = recording.url.split("/uploads/")[1];
    if (!filename)
      return res
        .status(400)
        .json({ success: false, message: "Invalid recording URL" });

    try {
      filename = decodeURIComponent(filename);
    } catch (e) {
      // Ignored
    }

    const filePath = path.join(process.cwd(), "uploads", filename);

    if (!fs.existsSync(filePath)) {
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
    const { LeadModel } = getModels(req);
    const { id } = req.params;

    let lead = null;
    if (id && mongoose.Types.ObjectId.isValid(id)) {
      lead = await LeadModel.findById(id);
    }

    // Fallback: If id is a temp ID (e.g. temp-...) or invalid, try finding by phone from req.body or filename
    if (!lead && req.body?.phone) {
      const cleanPhone = String(req.body.phone).replace(/\D/g, "");
      const phoneSuffix = cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone;
      if (phoneSuffix.length >= 7) {
        lead = await LeadModel.findOne({ phone: { $regex: phoneSuffix + "$" } }).sort({ createdAt: -1 });
      }
    }

    if (!lead && req.file?.originalname) {
      const fileDigits = req.file.originalname.replace(/\D/g, "");
      if (fileDigits.length >= 10) {
        const potentialPhone = fileDigits.slice(-10);
        lead = await LeadModel.findOne({ phone: { $regex: potentialPhone + "$" } }).sort({ createdAt: -1 });
      }
    }

    if (!lead) {
      return res.status(404).json({
        success: false,
        message: "Lead not found",
      });
    }

    // If lead is unassigned and sales person uploads recording, auto-assign to them
    if (req.user?.role === "sales person" && (!lead.assignedTo || lead.assignedTo === "Unassigned")) {
      lead.assignedTo = (req.user._id || req.user.id).toString();
      await lead.save();
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "No audio file provided. Please attach a recording file.",
      });
    }

    await processAudioUpload(req.file);

    const host = req.get("host") || "";
    const basePath = "/uploads/";
    const protocol =
      req.headers["x-forwarded-proto"] ||
      (host && !host.includes("localhost") ? "https" : req.protocol);
    const fileUrl = `${protocol}://${host}${basePath}${req.file.filename}`;
    const recordingName =
      req.body.recordingName || req.file.originalname || `Recording_${Date.now()}`;

    const uploaderId = req.user?._id || req.user?.id || null;
    const uploaderName = req.user?.name || "Sales Representative";

    const recordingObj = {
      _id: new mongoose.Types.ObjectId(),
      name: recordingName,
      url: fileUrl,
      duration: parseInt(req.body.duration) || 0,
      salespersonId: uploaderId,
      salespersonName: uploaderName,
      analysisStatus: ENABLE_AI_AUDIO_ANALYSIS ? "pending" : "paused",
      uploadedAt: new Date(),
    };

    // Atomically increment callCount, increment repCallCounts, update lastCallAt, and push recording
    const updatedLead = await recordLeadCallAtomic({
      LeadModel,
      leadId: lead._id,
      salespersonId: uploaderId,
      salespersonName: uploaderName,
      callEventId: req.body.callEventId || req.body.eventId || null,
      recordingObj,
      duration: recordingObj.duration || 0,
      calledAt: req.body.callTimestamp ? new Date(req.body.callTimestamp) : (req.body.startTimestamp ? new Date(req.body.startTimestamp) : new Date()),
    });

    if (!updatedLead) {
      return res.status(404).json({ success: false, message: "Lead not found" });
    }

    const newRecording =
      (updatedLead.recordings && updatedLead.recordings.find(
        (r) => r._id && r._id.toString() === recordingObj._id.toString()
      )) ||
      (updatedLead.recordings && updatedLead.recordings[updatedLead.recordings.length - 1]) ||
      recordingObj;

    if (ENABLE_AI_AUDIO_ANALYSIS && newRecording) {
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
    if (io) {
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
    res.status(500).json({ success: false, message: error.message });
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

    if (rows.length > 500) {
      return res.status(400).json({
        success: false,
        message: `Maximum batch limit exceeded: Only up to 500 leads can be imported at once (found ${rows.length} rows). Please split your file and try again.`,
      });
    }

    const batchTag =
      req.body.batchTag?.trim() ||
      `Excel-Import-${new Date().toISOString().slice(0, 10)}`;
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

      const allowedSources = LeadModel.schema?.path("source")?.enumValues || [];
      const leadSource = allowedSources.includes("Excel Import") ? "Excel Import" : "Manual Entry";

      validDocs.push({
        name: rawName || `Lead ${formattedPhone.slice(-4)}`,
        phone: formattedPhone,
        email: rawEmail || undefined,
        service: rawService || defaultService,
        city: rawCity,
        company: rawCompany,
        notes: rawNotes,
        source: leadSource,
        status: "New",
        isOldLead: true, // Key requirement: added to Old Leads
        hasWhatsAppConsent: true,
        consentSource: "Excel Import",
        assignedTo: req.body.assignedTo || "Unassigned",
        tags: ["Excel Import", batchTag],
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
      const reps = await UserModel.find({ role: "sales person" }).sort({ _id: 1 });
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
        isOldLead: true,
      });
    }

    res.status(200).json({
      success: true,
      message: `Successfully imported ${insertedDocs.length} leads into Old Leads (${duplicateRows.length} duplicates skipped, ${invalidRows.length} invalid).`,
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
      customMessage,
      sendWhatsApp = true,
      service = "General Enquiry",
    } = req.body;

    console.log(`[Missed Call] Received POST /api/leads/missed-call:`, {
      caller: phone,
      receivedSim: number,
      name,
      simSlot: req.body.simSlot ?? req.body.slotIndex ?? req.body.simIndex ?? null,
      isDifferentSim: req.body.isDifferentSim ?? req.body.isDifferentNumber ?? null,
      hasCustomMessage: Boolean(customMessage && customMessage.trim()),
      user: req.user ? { id: req.user._id || req.user.id, role: req.user.role, phone: req.user.phone } : null,
    });

    if (!phone) {
      return res.status(400).json({
        success: false,
        message: "Phone number is required for missed call processing.",
      });
    }

    if (!number || !String(number).trim()) {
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
      WhatsAppSessionModel,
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
    const cleanReceived = String(number).replace(/\D/g, "");
    const receivedLast10 =
      cleanReceived.length >= 10 ? cleanReceived.slice(-10) : cleanReceived;

    // Build flexible phone query matching
    const orConditions = [];
    if (rawPhone) orConditions.push({ phone: rawPhone });
    if (cleanDigits) orConditions.push({ phone: cleanDigits });
    if (cleanDigits && !cleanDigits.startsWith("+")) orConditions.push({ phone: `+${cleanDigits}` });
    if (normalizedPhone) orConditions.push({ phone: normalizedPhone });
    if (last10Digits.length >= 7) {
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
    const canQuerySessions = Boolean(
      req?.tenantModels?.WhatsAppSession ||
      (mongoose.connection?.readyState === 1 && (WhatsAppSessionModel || WhatsAppSession))
    );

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
          .select("name email phone role organizationId")
          .lean();
      }
      if (!resolvedRep) {
        resolvedRep = await UserModel.findOne({
          $or: [
            { name: new RegExp("^" + rawRepIdentifier + "$", "i") },
            { email: new RegExp("^" + rawRepIdentifier + "$", "i") },
          ],
        })
          .select("name email phone role organizationId")
          .lean();
      }
    }

    if (!resolvedRep && receivedLast10 && canQueryUsers) {
      resolvedRep = await UserModel.findOne({
        phone: { $regex: receivedLast10 + "$" },
        role: { $in: ["sales person", "sales rep", "rep"] },
      })
        .select("name email phone role organizationId")
        .lean();

      if (!resolvedRep) {
        const anyUser = await UserModel.findOne({
          phone: { $regex: receivedLast10 + "$" },
        })
          .select("name email phone role organizationId")
          .lean();
        if (anyUser && !["super_admin", "admin", "sales manager"].includes(anyUser.role)) {
          resolvedRep = anyUser;
        }
      }
    }

    if (!resolvedRep && receivedLast10 && (canQuerySessions || typeof getWhatsAppStatus === "function")) {
      try {
        if (canQuerySessions) {
          const SessionModel =
            WhatsAppSessionModel ||
            req?.tenantModels?.WhatsAppSession ||
            (mongoose.connection?.readyState === 1 ? WhatsAppSession : null);
          if (SessionModel) {
            const matchingSession = await SessionModel.findOne({
              sessionId: { $regex: "_user_" },
              connectedPhone: { $regex: receivedLast10 + "$" },
            }).lean();
            if (matchingSession && matchingSession.sessionId && canQueryUsers) {
              const repMatch = matchingSession.sessionId.match(/_user_([a-fA-F0-9]{24})/);
              if (repMatch && UserModel) {
                resolvedRep = await UserModel.findById(repMatch[1])
                  .select("name email phone role organizationId")
                  .lean();
              }
            }
          }
        }
        if (!resolvedRep && typeof getWhatsAppStatus === "function") {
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
                .select("name email phone role organizationId")
                .lean();
            }
          }
        }
      } catch (sessFindErr) {
        console.warn("[Missed Call] Error resolving rep from WhatsAppSession:", sessFindErr.message);
      }
    }

    if (!resolvedRep && lead?.assignedTo && canQueryUsers) {
      if (mongoose.Types.ObjectId.isValid(lead.assignedTo)) {
        const assignedDoc = await UserModel.findById(lead.assignedTo)
          .select("name email phone role organizationId")
          .lean();
        if (assignedDoc && ["sales person", "sales rep", "rep"].includes(assignedDoc.role)) {
          resolvedRep = assignedDoc;
        }
      }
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
      // Existing Lead: Update notes and set status to Missed Call if not already converted
      if (lead.status !== "Converted") {
        lead.status = "Missed Call";
      }
      if (assignedUserId && (!lead.assignedTo || lead.assignedTo === "Unassigned")) {
        lead.assignedTo = assignedUserId;
      }

      const missedNote = `[Missed Call] Received on ${missedTime.toLocaleDateString()} at ${timeFormatted}.`;
      lead.notes = lead.notes ? `${missedNote}\n${lead.notes}` : missedNote;
      await lead.save();
    } else {
      // New Lead: Create fresh lead directly into Missed Calls
      isNewLead = true;
      if (!callerName) callerName = `Caller ${last10Digits.slice(-4)}`;

      lead = await LeadModel.create({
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
      });
    }

    // Upsert Followup record in Followup collection for reference
    try {
      await FollowupModel.create({
        leadId: lead._id,
        leadName: lead.name,
        type: "Call",
        date: todayStr,
        time: followupTimeFormatted,
        priority: "High",
        notes: `Missed call received at ${timeFormatted}.`,
        author: resolvedRepName || (isRepUser ? req.user?.name : "Mobile App") || "Mobile App",
        done: false,
      });
    } catch (fErr) {
      console.warn("[Missed Call] Note creating Followup entry:", fErr.message);
    }

    // Record individual call event idempotently across CallRecord, Lead.callHistory, and TelecallerAnalytics
    let callEventResult = null;
    try {
      callEventResult = await recordCallEvent({
        CallRecordModel,
        LeadModel,
        AnalyticsModel,
        organizationId: orgId,
        callEventId: req.body.callEventId || req.body.eventId || null,
        leadId: lead?._id,
        salespersonId: assignedUserId,
        salespersonName: effectiveRepName,
        customerName: callerName,
        customerPhone: rawPhone,
        callType: "missed",
        callStatus: "missed",
        duration: durationSeconds || 0,
        calledAt: missedTime,
        source: req.body.source || "Call",
        receivedSimNumber: number,
      });
      if (callEventResult?.updatedLead) {
        lead = callEventResult.updatedLead;
      }
    } catch (callEvtErr) {
      console.error("[Missed Call] Error recording call event:", callEvtErr);
    }

    // Broadcast lead update via Socket.IO
    const io = getIO();
    if (io) {
      const room = orgId ? `org_${orgId}` : null;
      if (room) {
        io.to(room).emit("lead_updated", { leadId: lead._id, lead });
      }
    }

    // Automated Background WhatsApp Welcome Message Dispatch
    let whatsappSent = false;
    let whatsappError = null;
    let dispatchedMessageText = "";
    let isSameNumberResult = null;
    let activeConnectedPhoneResult = "";

    if (sendWhatsApp) {
      try {
        // Anti-spam guard: Check if an outgoing WhatsApp message was sent to this lead within the last 5 minutes
        const recentMessage = await MessageModel.findOne({
          leadId: lead._id,
          direction: "outgoing",
          timestamp: { $gte: new Date(Date.now() - 5 * 60 * 1000) },
        });

        if (recentMessage) {
          console.log(
            `[Missed Call] Outgoing message was already sent to lead ${lead._id} in the last 5 minutes. Skipping duplicate WhatsApp welcome.`
          );
        } else {
          // Retrieve missed call configuration from tenant SystemSettings or Organization
          let missedCallEnabled = true;
          let sameNumberTemplate = "";
          let differentNumberTemplate = "";

          try {
            const SystemSettingsModel = req?.tenantModels?.SystemSettings;
            if (SystemSettingsModel || (mongoose.connection?.readyState === 1 && SystemSettings)) {
              const TargetSysModel = SystemSettingsModel || SystemSettings;
              const resSys = TargetSysModel.findOne();
              const sysSettings = typeof resSys?.lean === "function" ? await resSys.lean() : await resSys;
              if (sysSettings) {
                if (sysSettings.missedCallMessageEnabled !== undefined) {
                  missedCallEnabled = sysSettings.missedCallMessageEnabled;
                }
                if (sysSettings.missedCallMessageTemplate) {
                  sameNumberTemplate = sysSettings.missedCallMessageTemplate;
                }
                if (sysSettings.missedCallDifferentNumberTemplate) {
                  differentNumberTemplate = sysSettings.missedCallDifferentNumberTemplate;
                }
              }
            }
            if (orgId && mongoose.connection?.readyState === 1 && (!sameNumberTemplate || !differentNumberTemplate)) {
              const { Organization } = getMasterModels();
              const orgDoc = await Organization.findById(orgId).select("aiSettings name").lean();
              if (orgDoc?.aiSettings) {
                if (orgDoc.aiSettings.missedCallMessageEnabled !== undefined && sameNumberTemplate === "") {
                  missedCallEnabled = orgDoc.aiSettings.missedCallMessageEnabled;
                }
                if (!sameNumberTemplate && orgDoc.aiSettings.missedCallMessageTemplate) {
                  sameNumberTemplate = orgDoc.aiSettings.missedCallMessageTemplate;
                }
                if (!differentNumberTemplate && orgDoc.aiSettings.missedCallDifferentNumberTemplate) {
                  differentNumberTemplate = orgDoc.aiSettings.missedCallDifferentNumberTemplate;
                }
              }
            }
          } catch (sErr) {
            console.warn("[Missed Call] Error fetching missed call settings:", sErr.message);
          }

          if (!missedCallEnabled) {
            console.log(
              `[Missed Call] Automated missed call messages are disabled in organization settings. Skipping WhatsApp.`
            );
          } else {
            const senderName = resolvedRepName || req.user?.name || "Sales Team";

            // Target session determination:
            // If this call belongs to a Sales Rep, strictly route to rep's personal session!
            let targetSessionId = null;
            if (resolvedRepId) {
              targetSessionId = orgId ? `org_${orgId}_user_${resolvedRepId}` : `user_${resolvedRepId}`;
            } else if (isRepUser) {
              const uId = (req.user._id || req.user.id).toString();
              targetSessionId = orgId ? `org_${orgId}_user_${uId}` : `user_${uId}`;
            } else if (orgId) {
              targetSessionId = `org_${orgId}`;
            }

            // Determine active connected phone number for the target session
            let activeConnectedPhone = "";
            try {
              if (typeof getWhatsAppStatus === "function") {
                const memoryStatuses = getWhatsAppStatus(orgId) || [];
                const mem = memoryStatuses.find((m) => m.sessionId === targetSessionId);
                if (mem?.connectedPhone) {
                  activeConnectedPhone = mem.connectedPhone;
                }
              }
              if (!activeConnectedPhone && targetSessionId) {
                const SessionModel =
                  WhatsAppSessionModel ||
                  req.tenantModels?.WhatsAppSession ||
                  (mongoose.connection?.readyState === 1 ? WhatsAppSession : null);
                if (SessionModel) {
                  const q = SessionModel.findOne({ sessionId: targetSessionId });
                  const dbSession = typeof q?.lean === "function" ? await q.lean() : await q;
                  if (dbSession?.connectedPhone) {
                    activeConnectedPhone = dbSession.connectedPhone;
                  }
                }
              }
            } catch (pErr) {
              console.warn("[Missed Call] Error retrieving active WhatsApp connected phone:", pErr.message);
            }

            // Normalize both numbers to compare digits
            const cleanConnected = String(activeConnectedPhone || "").replace(/\D/g, "");
            const connectedLast10 = cleanConnected.length >= 10 ? cleanConnected.slice(-10) : cleanConnected;

            const simSlotVal = req.body.simSlot ?? req.body.slotIndex ?? req.body.simIndex ?? null;
            const isExplicitDifferentSim = Boolean(
              req.body.isDifferentNumber ||
              req.body.isDifferentSim ||
              req.body.differentSim ||
              (simSlotVal !== null && (Number(simSlotVal) === 2 || String(simSlotVal).toLowerCase() === "sim 2" || String(simSlotVal).toLowerCase() === "sim2"))
            );

            let isSameNumber = Boolean(receivedLast10 && connectedLast10 && receivedLast10 === connectedLast10);
            if (isExplicitDifferentSim) {
              isSameNumber = false;
            }
            isSameNumberResult = isSameNumber;
            activeConnectedPhoneResult = activeConnectedPhone;

            console.log(`[Missed Call Template Selection]`, {
              receivedSimInPayload: number,
              receivedLast10,
              whatsAppConnectedPhone: activeConnectedPhone,
              connectedLast10,
              simSlotVal,
              isExplicitDifferentSim,
              isSameNumber,
              hasCustomMessage: Boolean(customMessage && customMessage.trim()),
              templateChosen: (customMessage && customMessage.trim())
                ? "CUSTOM_MESSAGE"
                : (isSameNumber ? "SAME_NUMBER" : "DIFFERENT_NUMBER"),
            });

            let welcomeText = "";
            if (customMessage && customMessage.trim()) {
              welcomeText = customMessage.trim();
            } else if (isSameNumber) {
              // Same number: Do NOT include/attach the secondary number
              const rawTpl =
                sameNumberTemplate ||
                `Hello {{name}}! 👋 We have received your call, but we couldn't connect. We will call you back shortly. In the meantime, if you have any questions, you can ask right here! 💬`;
              welcomeText = rawTpl
                .replace(/\{\{\s*name\s*\}\}/gi, callerName || "there")
                .replace(/\{\{\s*company\s*\}\}/gi, req.organization?.name || "Our Team")
                .replace(/\{\{\s*service\s*\}\}/gi, service || "General Enquiry");
            } else {
              // Different number: Mention that the customer contacted this number and this is also my/our number
              const formattedNumber = String(number).trim().startsWith("+")
                ? String(number).trim()
                : (cleanReceived.length === 10 ? `+91 ${cleanReceived}` : String(number).trim());

              const rawTpl =
                differentNumberTemplate ||
                `Hello {{name}}! 👋 You have contacted {{number}}, this is also my number. We couldn't connect right now, but we will call you back shortly. Feel free to message us right here on WhatsApp! 💬`;
              welcomeText = rawTpl
                .replace(/\{\{\s*name\s*\}\}/gi, callerName || "there")
                .replace(/\{\{\s*number\s*\}\}/gi, formattedNumber)
                .replace(/\{\{\s*company\s*\}\}/gi, req.organization?.name || "Our Team")
                .replace(/\{\{\s*service\s*\}\}/gi, service || "General Enquiry");
            }

            dispatchedMessageText = welcomeText;

            // --------------------------------------------------------
            // Check for official Meta Cloud API Coexistence account
            // --------------------------------------------------------
            let waAccount = null;
            if (orgId) {
              if (req.user?.role === "sales person") {
                waAccount = await WAAccount.findOne({
                  organizationId: orgId,
                  userId: req.user._id,
                  status: { $in: ["connected", "syncing"] },
                });
              }
              if (!waAccount) {
                waAccount = await WAAccount.findOne({
                  organizationId: orgId,
                  userId: null,
                  status: { $in: ["connected", "syncing"] },
                });
              }
            }

            if (waAccount && waAccount.accessTokenEncrypted) {
              try {
                const accessToken = decryptApiKey(waAccount.accessTokenEncrypted);
                const templateName = isSameNumberResult
                  ? "missed_call_same_number"
                  : "missed_call_different_number";

                const components = [
                  {
                    type: "body",
                    parameters: isSameNumberResult
                      ? [
                          { type: "text", text: callerName || "there" },
                          { type: "text", text: req.organization?.name || "Our Team" },
                          { type: "text", text: service || "General Enquiry" },
                        ]
                      : [
                          { type: "text", text: callerName || "there" },
                          { type: "text", text: String(number).trim() },
                          { type: "text", text: req.organization?.name || "Our Team" },
                          { type: "text", text: service || "General Enquiry" },
                        ],
                  },
                ];

                const sendRes = await sendTemplateMessage({
                  phoneNumberId: waAccount.phoneNumberId,
                  accessToken,
                  toPhone: cleanDigits,
                  templateName,
                  languageCode: "en_US",
                  components,
                });

                await MessageModel.create({
                  messageId: sendRes.metaMessageId || `missed_call_${Date.now()}`,
                  wamid: sendRes.metaMessageId || null,
                  leadId: lead._id,
                  sender: senderName,
                  senderName,
                  direction: "outgoing",
                  messageType: "text",
                  text: welcomeText,
                  timestamp: new Date(),
                  source: "cloud_api",
                  status: "sent",
                  salesRepId: waAccount.userId || (req.user?.role === "sales person" ? req.user._id : null),
                });

                whatsappSent = true;
                console.log(`[Missed Call] Dispatched Meta Cloud API template '${templateName}' to ${cleanDigits}`);
              } catch (cloudErr) {
                console.warn(
                  `[Missed Call] Cloud API template failed: ${cloudErr.message}`
                );
                whatsappError = cloudErr.message;
                whatsappSent = false;
              }
            } else {
              whatsappError = "No active WhatsApp Cloud API connection found for this organization.";
              whatsappSent = false;
            }
          }
        }
      } catch (waErr) {
        console.warn(`[Missed Call] WhatsApp automated dispatch error:`, waErr.message);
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
        isSameNumber: isSameNumberResult,
        activeConnectedPhone: activeConnectedPhoneResult,
        receivedSimNumber: number,
        templateType: (customMessage && customMessage.trim()) ? "custom" : (isSameNumberResult ? "same_number" : "different_number"),
      },
    });
  } catch (error) {
    console.error("[Missed Call] Error processing missed call:", error);
    return res.status(500).json({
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
      targetRepDoc = await UserModel.findById(rawRepIdentifier).select("name email role");
    }
    if (!targetRepDoc) {
      targetRepDoc = await UserModel.findOne({
        $or: [
          { name: new RegExp("^" + rawRepIdentifier + "$", "i") },
          { email: new RegExp("^" + rawRepIdentifier + "$", "i") },
        ],
      }).select("name email role");
    }
    if (!targetRepDoc && req.user) {
      targetRepDoc = req.user;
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

