import { isAndroidCallEvent, recordAndroidCall } from "../services/callEventService.js";
import mongoose from "mongoose";
import TelecallerAnalytics from "../models/TelecallerAnalytics.js";
import AILimit from "../models/AILimit.js";
import Lead from "../models/Lead.js";
import Followup from "../models/Followup.js";
import User from "../models/User.js";
import CallRecord from "../models/CallRecord.js";
import { getIO } from "../socket/socket.js";
import { recordLeadCallAtomic } from "../services/leadCallService.js";
import { getISTDateString } from "../ai/assistant/dateUtils.js";
import { computeRootCauseAnalytics } from "../services/rootCauseAnalyticsService.js";

const subtractDaysFromDateStr = (dateStr, days) => {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - days);
  return dt.toISOString().split("T")[0];
};

const canQueryModel = (model) => {
  if (!model) return false;
  if (model.prototype instanceof mongoose.Model || model.schema) {
    const readyState = model.db?.readyState ?? mongoose.connection?.readyState;
    return readyState === 1;
  }
  return true;
};

const SUM_FIELDS = [
  "totalCalls",
  "talkTime",
  "incoming",
  "outgoing",
  "missed",
  "connected",
  "rejected",
  "notConnected",
];

/**
 * Merges duplicate TelecallerAnalytics documents that share the same key
 * (e.g. same date for a rep, or same rep for today) into single aggregated entries.
 */
const mergeAnalyticsDocs = (docs, keyFn) => {
  const map = new Map();
  for (const doc of docs || []) {
    const plain = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
    const key = keyFn(plain);
    if (!map.has(key)) {
      map.set(key, { ...plain });
    } else {
      const acc = map.get(key);
      for (const field of SUM_FIELDS) {
        acc[field] = (acc[field] || 0) + (plain[field] || 0);
      }
      acc.longestCall = Math.max(acc.longestCall || 0, plain.longestCall || 0);
      if (!acc.salesperson && plain.salesperson) acc.salesperson = plain.salesperson;
      if (!acc.salespersonId && plain.salespersonId) acc.salespersonId = plain.salespersonId;
    }
  }
  return Array.from(map.values());
};

const getModels = (req) => ({
  AnalyticsModel: req.tenantModels?.TelecallerAnalytics || TelecallerAnalytics,
  AILimitModel: req.tenantModels?.AILimit || AILimit,
  LeadModel: req.tenantModels?.Lead || Lead,
  FollowupModel: req.tenantModels?.Followup || Followup,
  UserModel: req.tenantModels?.User || User,
  CallRecordModel: req.tenantModels?.CallRecord || (mongoose.models.CallRecord || CallRecord),
});

// Logs a single call and increments daily analytics
export const logCall = async (req, res) => {
  try {
    let {
      salesperson,
      salespersonId,
      date,
      timestamp,
      calledAt,
      duration,
      callType,
      status,
      leadId,
      phone,
      callEventId,
      eventId,
    } = req.body;

    // Strict identity enforcement: if caller is authenticated, bind to verified identity
    if (req.user?.role === "sales person") {
      salespersonId = (req.user._id || req.user.id).toString();
      salesperson = req.user.name || "Sales Representative";
    } else if (req.user) {
      if (!salespersonId) {
        salespersonId = (req.user._id || req.user.id)?.toString();
      }
      if (!salesperson) {
        salesperson = req.user.name || "Sales Representative";
      }
    }

    const repIdentifier = salespersonId || salesperson;

    if (!repIdentifier || !date) {
      return res.status(400).json({
        success: false,
        message: "Salesperson ID/Name and date are required.",
      });
    }

    const { AnalyticsModel, LeadModel } = getModels(req);

    if (isAndroidCallEvent(callEventId)) {
      const linkedLead = leadId && mongoose.Types.ObjectId.isValid(leadId)
        ? await LeadModel.findOne({ _id: leadId, phoneNormalized: normalizePhoneLast10(phone) })
        : null;
      const result = await recordAndroidCall({
        CallRecordModel: getModels(req).CallRecordModel, LeadModel, AnalyticsModel,
        organizationId: req.organization?._id || req.user?.organizationId,
        callEventId, salespersonId: req.user?._id || req.user?.id,
        salespersonName: req.user?.name, customerPhone: phone, leadId: linkedLead?._id,
        callType, callStatus: status, duration, calledAt: timestamp ?? calledAt,
      });
      const lead = result.updatedLead;
      const orgId = req.organization?._id || req.user?.organizationId;
      if (lead && orgId) {
        getIO()?.to(`org_${orgId}`).emit("lead_updated", { leadId: lead._id, lead });
      }
      return res.status(200).json({ success: true, data: result.updatedAnalytics, lead });
    }

    // If leadId or phone is provided, atomically update lead call counters first
    let updatedLead = null;
    if (leadId || phone) {
      updatedLead = await recordLeadCallAtomic({
        LeadModel,
        leadId,
        phone,
        salespersonId,
        salespersonName: salesperson,
        callEventId: callEventId || eventId || null,
        callType,
        status,
        duration,
        calledAt: timestamp ? new Date(timestamp) : (calledAt ? new Date(calledAt) : new Date()),
      });

      // If an explicit leadId was provided without phone and no lead was found, abort and report 404
      if (leadId && !phone && !updatedLead) {
        return res.status(404).json({
          success: false,
          message: `Lead not found for leadId: ${leadId}. Call log aborted to preserve counter integrity.`,
        });
      }

      if (updatedLead) {
        const io = getIO();
        if (io) {
          const orgId = req.organization?._id || req.user?.organizationId;
          if (orgId) {
            const payload = {
              leadId: updatedLead._id.toString(),
              callCount: updatedLead.callCount,
              repCallCounts: updatedLead.repCallCounts,
              callHistory: updatedLead.callHistory,
              lastCallAt: updatedLead.lastCallAt,
            };
            io.to(`org_${orgId}`).emit("lead_call_updated", payload);
            io.to(`org_${orgId}`).emit("lead_updated", {
              leadId: updatedLead._id,
              lead: updatedLead,
            });
          }
        }
      }
    }

    const durationNum = parseInt(duration) || 0;

    const update = {
      $inc: {
        totalCalls: 1,
        talkTime: durationNum,
      },
      $max: {
        longestCall: durationNum,
      },
    };

    if (callType === "incoming") update.$inc.incoming = 1;
    if (callType === "outgoing") update.$inc.outgoing = 1;

    if (status === "missed") update.$inc.missed = 1;
    if (status === "connected") update.$inc.connected = 1;
    if (status === "rejected") update.$inc.rejected = 1;
    if (status === "not-connected") update.$inc.notConnected = 1;

    let queryFilter = {};
    if (salespersonId) {
      queryFilter = { salespersonId, date };
      update.$setOnInsert = { salesperson: salesperson || "" };
    } else if (mongoose.Types.ObjectId.isValid(repIdentifier)) {
      queryFilter = { salespersonId: repIdentifier, date };
      update.$setOnInsert = { salesperson: salesperson || "" };
    } else {
      queryFilter = { salesperson: repIdentifier, date };
    }

    // Use upsert to create the document if it doesn't exist; retry on E11000 race
    let analytics;
    try {
      analytics = await AnalyticsModel.findOneAndUpdate(
        queryFilter,
        update,
        { returnDocument: "after", upsert: true },
      );
    } catch (upsertErr) {
      if (upsertErr?.code === 11000) {
        analytics = await AnalyticsModel.findOneAndUpdate(
          queryFilter,
          update,
          { returnDocument: "after" },
        );
      } else {
        throw upsertErr;
      }
    }

    // Save individual call record if CallRecordModel is available and call is linked to a lead or phone
    const { CallRecordModel } = getModels(req);
    const resolvedLeadId =
      updatedLead?._id || (leadId && mongoose.Types.ObjectId.isValid(leadId) ? leadId : null);
    const resolvedPhone = String(phone || updatedLead?.phone || "").trim();
    if (
      (resolvedLeadId || (resolvedPhone && resolvedPhone.toLowerCase() !== "unknown")) &&
      canQueryModel(CallRecordModel) &&
      typeof CallRecordModel.findOneAndUpdate === "function"
    ) {
      try {
        const cleanCallEventId =
          callEventId ||
          eventId ||
          `evt_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
        const callTime = timestamp
          ? new Date(timestamp)
          : calledAt
          ? new Date(calledAt)
          : /^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))
          ? new Date(`${date}T12:00:00.000+05:30`)
          : new Date();
        const orgId = req.organization?._id || req.user?.organizationId;
        await CallRecordModel.findOneAndUpdate(
          { callEventId: cleanCallEventId },
          {
            $set: {
              organizationId: orgId,
              leadId: resolvedLeadId,
              salespersonId: salespersonId || null,
              salespersonName: salesperson || "Unassigned",
              customerName: updatedLead?.name || "",
              customerPhone: resolvedPhone,
              customerPhoneNormalized: normalizePhoneLast10(resolvedPhone),
              callType: callType || "outgoing",
              callStatus: status || "connected",
              duration: durationNum,
              calledAt: callTime,
              source: "Call",
            },
          },
          { upsert: true, returnDocument: "after" }
        );
      } catch (crErr) {
        console.warn("[logCall] Note updating CallRecord:", crErr.message);
      }
    }

    res.status(200).json({
      success: true,
      data: analytics,
      lead: updatedLead
        ? {
            id: updatedLead._id,
            callCount: updatedLead.callCount,
            repCallCounts: updatedLead.repCallCounts,
            callHistory: updatedLead.callHistory,
            lastCallAt: updatedLead.lastCallAt,
          }
        : null,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Gets daily analytics for a salesperson
export const getAnalyticsBySalesperson = async (req, res) => {
  try {
    const { salesperson, id, salespersonId } = req.params;
    const target = id || salespersonId || salesperson;

    // Role check: sales reps can only view their own analytics
    if (req.user?.role === "sales person") {
      const repId = (req.user._id || req.user.id).toString();
      const repName = req.user.name ? req.user.name.toLowerCase() : "";
      const targetStr = String(target).toLowerCase();

      const isOwn =
        targetStr === repId.toLowerCase() ||
        (repName && targetStr === repName);

      if (!isOwn) {
        return res.status(403).json({
          success: false,
          message: "Access forbidden: You can only view your own analytics",
        });
      }
    }

    const { AnalyticsModel, LeadModel, UserModel, CallRecordModel } = getModels(req);
    const rangeParam = String(req.query?.range || "7d").toLowerCase().trim();
    const todayStr = getISTDateString(new Date());
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    const customFromRaw = String(req.query?.from || "").trim();
    const customToRaw = String(req.query?.to || "").trim();
    const isCustomRange =
      rangeParam === "custom" && dateRe.test(customFromRaw) && dateRe.test(customToRaw);
    const customStartStr = isCustomRange
      ? customFromRaw <= customToRaw
        ? customFromRaw
        : customToRaw
      : null;
    const customEndStr = isCustomRange
      ? customFromRaw <= customToRaw
        ? customToRaw
        : customFromRaw
      : null;
    const startStr = isCustomRange
      ? customStartStr
      : rangeParam === "today"
      ? todayStr
      : rangeParam === "30d"
      ? subtractDaysFromDateStr(todayStr, 29)
      : rangeParam === "all"
      ? null
      : subtractDaysFromDateStr(todayStr, 6);
    const endStr = isCustomRange ? customEndStr : todayStr;

    // Derive the IST summary from Lead + valid CallRecord entries so
    // Daily Reports totals always match the expanded Leads Called dropdown
    // and exclude anonymous Unknown pings (both historical and future).
    if (canQueryModel(LeadModel) && typeof LeadModel.find === "function") {
      const rangeStart = startStr
        ? new Date(`${startStr}T00:00:00.000+05:30`)
        : new Date(0);
      const rangeEnd = new Date(`${endStr}T23:59:59.999+05:30`);

      const { groups } = await collectSalespersonLeadCallsInRange({
        LeadModel,
        UserModel,
        CallRecordModel,
        target,
        rangeStart,
        rangeEnd,
      });

      const byDate = new Map();
      for (const group of groups) {
        for (const call of group.calls) {
          if (!call.calledAt) continue;
          const dateStr = getISTDateString(new Date(call.calledAt));
          if ((startStr && dateStr < startStr) || dateStr > endStr) continue;

          if (!byDate.has(dateStr)) {
            byDate.set(dateStr, {
              date: dateStr,
              salesperson: target,
              totalCalls: 0,
              talkTime: 0,
              incoming: 0,
              outgoing: 0,
              missed: 0,
              connected: 0,
              rejected: 0,
              notConnected: 0,
              longestCall: 0,
            });
          }

          const dayRow = byDate.get(dateStr);
          const dur = Number(call.duration) || 0;
          const isConnected = call.status === "connected" || dur > 0;
          const isMissed = call.status === "missed" || call.callType === "missed";

          dayRow.totalCalls += 1;
          dayRow.talkTime += dur;
          if (dur > dayRow.longestCall) dayRow.longestCall = dur;
          if (call.callType === "incoming") dayRow.incoming += 1;
          if (call.callType === "outgoing") dayRow.outgoing += 1;
          if (isMissed) dayRow.missed += 1;
          else if (isConnected) dayRow.connected += 1;
          else if (call.status === "rejected") dayRow.rejected += 1;
          else if (call.status === "not-connected") dayRow.notConnected += 1;
        }
      }

      const sortedAnalytics = Array.from(byDate.values()).sort((a, b) =>
        String(b.date || "").localeCompare(String(a.date || ""))
      );
      const analytics =
        rangeParam === "all" || isCustomRange
          ? sortedAnalytics
          : sortedAnalytics.slice(
              0,
              rangeParam === "today" ? 1 : rangeParam === "30d" ? 30 : 7
            );

      return res.status(200).json({ success: true, data: analytics });
    }

    const orConditions = [{ salesperson: target }];
    if (mongoose.Types.ObjectId.isValid(target)) {
      orConditions.push({ salespersonId: target });
      orConditions.push({ salespersonId: new mongoose.Types.ObjectId(target) });
    }

    // Fallback when LeadModel is unavailable (e.g. isolated unit tests)
    const fallbackLimit =
      rangeParam === "today"
        ? 1
        : rangeParam === "30d"
        ? 30
        : rangeParam === "all" || isCustomRange
        ? 365
        : 7;
    const rawAnalytics = await AnalyticsModel.find({
      $or: orConditions,
      ...(startStr ? { date: { $gte: startStr, $lte: endStr } } : {}),
    })
      .sort({ date: -1 })
      .limit(fallbackLimit)
      .lean();

    const analytics = mergeAnalyticsDocs(rawAnalytics, (d) => d.date || String(d._id))
      .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
      .slice(0, fallbackLimit);

    res.status(200).json({ success: true, data: analytics });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Gets today's analytics for all salespeople (restricted to managers and admins)
export const getTodayAnalyticsForAll = async (req, res) => {
  try {
    if (req.user?.role === "sales person") {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: Team-wide analytics are restricted to managers and administrators",
      });
    }

    const today = new Date().toISOString().split("T")[0];
    const { AnalyticsModel } = getModels(req);
    const rawAnalytics = await AnalyticsModel.find({ date: today }).lean();
    const analytics = mergeAnalyticsDocs(
      rawAnalytics,
      (d) =>
        (d.salespersonId ? String(d.salespersonId) : (d.salesperson || String(d._id)).trim().toLowerCase())
    );
    res.status(200).json({ success: true, data: analytics });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getRangeMetadata = (rangeParam, clientDate, fromParam, toParam) => {
  const normalized = String(rangeParam || "all").toLowerCase().trim();
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (normalized === "custom" && dateRe.test(String(fromParam || "")) && dateRe.test(String(toParam || ""))) {
    const startDateStr = fromParam <= toParam ? fromParam : toParam;
    const endDateStr = fromParam <= toParam ? toParam : fromParam;
    return {
      range: "custom",
      periodLabel: `${startDateStr} to ${endDateStr}`,
      startDateStr,
      endDateStr,
      startDateObj: new Date(`${startDateStr}T00:00:00.000Z`),
      endDateObj: new Date(`${endDateStr}T23:59:59.999Z`),
    };
  }
  if (normalized === "today") {
    return {
      range: "today",
      periodLabel: "Today",
      startDateStr: clientDate,
      endDateStr: clientDate,
      startDateObj: new Date(`${clientDate}T00:00:00.000Z`),
      endDateObj: null,
    };
  }
  if (normalized === "7d") {
    const startStr = subtractDaysFromDateStr(clientDate, 6);
    return {
      range: "7d",
      periodLabel: "Last 7 Days",
      startDateStr: startStr,
      endDateStr: clientDate,
      startDateObj: new Date(`${startStr}T00:00:00.000Z`),
      endDateObj: null,
    };
  }
  if (normalized === "30d") {
    const startStr = subtractDaysFromDateStr(clientDate, 29);
    return {
      range: "30d",
      periodLabel: "Last 30 Days",
      startDateStr: startStr,
      endDateStr: clientDate,
      startDateObj: new Date(`${startStr}T00:00:00.000Z`),
      endDateObj: null,
    };
  }
  return {
    range: "all",
    periodLabel: "All Time",
    startDateStr: null,
    endDateStr: clientDate,
    startDateObj: null,
    endDateObj: null,
  };
};

// Gets dedicated, high-performance aggregated summary for Dashboard view
export const getDashboardSummary = async (req, res) => {
  try {
    const { LeadModel, FollowupModel, UserModel, AnalyticsModel } = getModels(req);

    // Build role-based lead filtering
    let leadFilter = {};
    const normalizedRole = String(req.user?.role || "").toLowerCase().trim();
    const isSalesPerson = [
      "sales person",
      "sales representative",
      "sales_person",
    ].includes(normalizedRole);
    let repIdStr = "";
    let repNameStr = "";
    let repMatchConditions = [];

    if (isSalesPerson && req.user) {
      repIdStr = (req.user._id || req.user.id || "").toString();
      repNameStr = (req.user.name || "").trim();
      if (repIdStr) repMatchConditions.push(repIdStr);
      if (repIdStr && mongoose.Types.ObjectId.isValid(repIdStr)) {
        repMatchConditions.push(new mongoose.Types.ObjectId(repIdStr));
      }
      if (repNameStr) {
        repMatchConditions.push(new RegExp("^" + repNameStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i"));
      }
      if (repMatchConditions.length > 0) {
        leadFilter.assignedTo = { $in: repMatchConditions };
      }
    }

    const clientDate = req.query.clientDate || new Date().toISOString().split("T")[0];
    const {
      range,
      periodLabel,
      startDateStr,
      endDateStr,
      startDateObj,
      endDateObj,
    } = getRangeMetadata(
      req.query.range,
      clientDate,
      req.query.from,
      req.query.to
    );

    // Build salesperson-scoped followup filter when caller is a sales representative
    let followupScopeMatch = {};
    if (isSalesPerson && req.user) {
      let assignedLeadIds = [];
      if (LeadModel && typeof LeadModel.find === "function") {
        const assignedLeads = await LeadModel.find(leadFilter).select("_id").lean();
        assignedLeads.forEach((l) => {
          if (l?._id) {
            assignedLeadIds.push(l._id);
            assignedLeadIds.push(l._id.toString());
          }
        });
      }
      const authorMatchers = [];
      if (repIdStr) authorMatchers.push(repIdStr);
      if (repNameStr) {
        authorMatchers.push(
          new RegExp("^" + repNameStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i")
        );
      }
      const orClauses = [{ leadId: { $in: assignedLeadIds } }];
      if (authorMatchers.length > 0) {
        orClauses.push({ author: { $in: authorMatchers } });
      }
      followupScopeMatch = { $or: orClauses };
    }

    const periodLeadMatch = startDateObj
      ? {
          ...leadFilter,
          createdAt: endDateObj
            ? { $gte: startDateObj, $lte: endDateObj }
            : { $gte: startDateObj },
        }
      : leadFilter;

    const analyticsFilter = startDateStr
      ? { date: { $gte: startDateStr, $lte: endDateStr || clientDate } }
      : {};
    if (isSalesPerson && repMatchConditions.length > 0) {
      const repAnalyticsOr = [];
      if (repIdStr) repAnalyticsOr.push({ salespersonId: repIdStr });
      if (repIdStr && mongoose.Types.ObjectId.isValid(repIdStr)) {
        repAnalyticsOr.push({ salespersonId: new mongoose.Types.ObjectId(repIdStr) });
      }
      if (repNameStr) {
        repAnalyticsOr.push({
          salesperson: new RegExp(
            "^" + repNameStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$",
            "i"
          ),
        });
      }
      if (repAnalyticsOr.length > 0) {
        analyticsFilter.$or = repAnalyticsOr;
      }
    }

    const followupPipeline = [];
    if (Object.keys(followupScopeMatch).length > 0) {
      followupPipeline.push({ $match: followupScopeMatch });
    }
    followupPipeline.push({
      $facet: {
        todayPending: [
          { $match: { date: clientDate, done: false } },
          { $count: "count" },
        ],
        overdue: [
          { $match: { date: { $lt: clientDate }, done: false } },
          { $count: "count" },
        ],
        completedInPeriod: [
          {
            $match: {
              done: true,
              ...(startDateStr ? { date: { $gte: startDateStr, $lte: endDateStr || clientDate } } : {}),
            },
          },
          { $count: "count" },
        ],
        dueFollowups: [
          { $match: { done: false, date: { $lte: clientDate } } },
          { $sort: { date: 1, time: 1, createdAt: 1 } },
          { $limit: 10 },
          {
            $project: {
              id: "$_id",
              leadId: 1,
              leadName: 1,
              type: 1,
              date: 1,
              time: 1,
              priority: 1,
              notes: 1,
              author: 1,
              done: 1,
            },
          },
        ],
        recentActivities: [
          { $match: { done: true } },
          { $sort: { updatedAt: -1, createdAt: -1 } },
          { $limit: 10 },
          {
            $project: {
              id: "$_id",
              leadId: 1,
              leadName: 1,
              type: 1,
              date: 1,
              time: 1,
              priority: 1,
              notes: 1,
              author: 1,
              done: 1,
              updatedAt: 1,
            },
          },
        ],
        byAuthorCompleted: [
          {
            $match: {
              done: true,
              ...(startDateStr ? { date: { $gte: startDateStr, $lte: endDateStr || clientDate } } : {}),
            },
          },
          { $group: { _id: "$author", count: { $sum: 1 } } },
        ],
      },
    });

    // Concurrently aggregate Lead KPIs, Followup KPIs, Users, and Call Analytics
    const [
      leadAggResult,
      periodLeadAggResult,
      followupAggResult,
      salesUsers,
      todayAnalytics,
      periodAnalytics,
    ] = await Promise.all([
      LeadModel.aggregate([
        { $match: leadFilter },
        {
          $facet: {
            overall: [
              {
                $group: {
                  _id: null,
                  total: { $sum: 1 },
                  converted: {
                    $sum: {
                      $cond: [
                        {
                          $or: [
                            { $eq: ["$statusCategory", "won"] },
                            { $eq: ["$status", "Converted"] },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                  unassigned: {
                    $sum: {
                      $cond: [
                        {
                          $or: [
                            { $eq: ["$assignedTo", "Unassigned"] },
                            { $eq: ["$assignedTo", ""] },
                            { $eq: ["$assignedTo", null] },
                            { $not: ["$assignedTo"] },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                  activePipeline: {
                    $sum: {
                      $cond: [
                        {
                          $not: {
                            $or: [
                              { $in: ["$statusCategory", ["won", "lost"]] },
                              { $in: ["$status", ["Converted", "Lost", "Not Interested"]] },
                            ],
                          },
                        },
                        1,
                        0,
                      ],
                    },
                  },
                },
              },
            ],
            byStatusAll: [
              {
                $group: {
                  _id: { $ifNull: ["$status", "New"] },
                  count: { $sum: 1 },
                },
              },
            ],
            byService: [
              {
                $group: {
                  _id: { $ifNull: ["$service", "General Enquiry"] },
                  count: { $sum: 1 },
                  won: {
                    $sum: {
                      $cond: [
                        {
                          $or: [
                            { $eq: ["$statusCategory", "won"] },
                            { $eq: ["$status", "Converted"] },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                },
              },
            ],
            bySource: [
              {
                $group: {
                  _id: { $ifNull: ["$source", "Manual Entry"] },
                  count: { $sum: 1 },
                },
              },
            ],
            byAssignedTo: [
              {
                $group: {
                  _id: "$assignedTo",
                  assigned: { $sum: 1 },
                  won: {
                    $sum: {
                      $cond: [
                        {
                          $or: [
                            { $eq: ["$statusCategory", "won"] },
                            { $eq: ["$status", "Converted"] },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                },
              },
            ],
            newLeadsList: [
              { $match: { status: "New" } },
              { $sort: { createdAt: -1 } },
              { $limit: 8 },
              {
                $project: {
                  id: "$_id",
                  name: 1,
                  phone: 1,
                  service: 1,
                  source: 1,
                  status: 1,
                  callCount: 1,
                  assignedTo: 1,
                  createdAt: 1,
                },
              },
            ],
            ...(isSalesPerson
              ? {}
              : {
                  unassignedLeadsList: [
                    {
                      $match: {
                        $or: [
                          { assignedTo: "Unassigned" },
                          { assignedTo: "" },
                          { assignedTo: null },
                          { assignedTo: { $exists: false } },
                        ],
                      },
                    },
                    { $sort: { createdAt: -1 } },
                    { $limit: 8 },
                    {
                      $project: {
                        id: "$_id",
                        name: 1,
                        phone: 1,
                        service: 1,
                        source: 1,
                        status: 1,
                        createdAt: 1,
                      },
                    },
                  ],
                }),
          },
        },
      ]),
      LeadModel.aggregate([
        { $match: periodLeadMatch },
        {
          $facet: {
            overall: [
              {
                $group: {
                  _id: null,
                  total: { $sum: 1 },
                  converted: {
                    $sum: {
                      $cond: [
                        {
                          $or: [
                            { $eq: ["$statusCategory", "won"] },
                            { $eq: ["$status", "Converted"] },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                  newInquiries: {
                    $sum: { $cond: [{ $eq: ["$status", "New"] }, 1, 0] },
                  },
                },
              },
            ],
            byStatus: [
              {
                $group: {
                  _id: { $ifNull: ["$status", "New"] },
                  count: { $sum: 1 },
                },
              },
            ],
            bySource: [
              {
                $group: {
                  _id: { $ifNull: ["$source", "Manual Entry"] },
                  count: { $sum: 1 },
                },
              },
            ],
            byAssignedToPeriod: [
              {
                $group: {
                  _id: "$assignedTo",
                  assigned: { $sum: 1 },
                  won: {
                    $sum: {
                      $cond: [
                        {
                          $or: [
                            { $eq: ["$statusCategory", "won"] },
                            { $eq: ["$status", "Converted"] },
                          ],
                        },
                        1,
                        0,
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      ]),
      FollowupModel && typeof FollowupModel.aggregate === "function"
        ? FollowupModel.aggregate(followupPipeline)
        : Promise.resolve([]),
      isSalesPerson
        ? Promise.resolve([])
        : UserModel.find({
            role: { $in: ["sales person", "Sales Representative"] },
            status: { $ne: "inactive" },
          })
            .select("_id name email phone role")
            .lean(),
      AnalyticsModel.find({ date: clientDate }).lean(),
      AnalyticsModel.find(analyticsFilter).lean(),
    ]);

    const leadFacet = leadAggResult?.[0] || {};
    const overall = leadFacet.overall?.[0] || {
      total: 0,
      converted: 0,
      unassigned: 0,
      activePipeline: 0,
    };

    const totalLeads = overall.total || 0;
    const totalWonCount = overall.converted || 0;
    const convertedCount = totalWonCount;
    const conversionRate = totalLeads > 0 ? Math.round((totalWonCount / totalLeads) * 100) : 0;
    const unassignedCount = isSalesPerson ? 0 : overall.unassigned || 0;
    const activePipelineCount = overall.activePipeline || 0;

    // Period Lead Trends
    const periodFacet = periodLeadAggResult?.[0] || {};
    const periodOverall = periodFacet.overall?.[0] || { total: 0, converted: 0 };
    const periodTotalLeads = periodOverall.total || 0;
    const periodConvertedCount = periodOverall.converted || 0;
    const periodConversionRate =
      periodTotalLeads > 0 ? Math.round((periodConvertedCount / periodTotalLeads) * 100) : 0;
    const periodNewStatusCount = (periodFacet.byStatus || []).find(
      (item) => String(item?._id || "").toLowerCase() === "new"
    )?.count;
    const periodNewInquiriesCount =
      typeof periodOverall.newInquiries === "number"
        ? periodOverall.newInquiries
        : periodNewStatusCount || 0;

    const statusBreakdown = (periodFacet.byStatus || leadFacet.byStatusAll || []).map((item) => ({
      name: item._id || "New",
      value: item.count || 0,
    }));

    const allTimeStatusBreakdown = (leadFacet.byStatusAll || []).map((item) => ({
      name: item._id || "New",
      value: item.count || 0,
    }));

    // Service Breakdown formatting
    const leadsByServiceData = (leadFacet.byService || []).map((item) => ({
      name: item._id || "Other",
      value: item.count || 0,
    }));

    const wonLeadsByServiceData = (leadFacet.byService || []).map((item) => ({
      name: item._id || "Other",
      pipeline: item.count || 0,
      won: item.won || 0,
    }));

    // Source Breakdown formatting (period-scoped when range !== "all")
    const leadSourceData = (periodFacet.bySource || leadFacet.bySource || []).map((item) => ({
      name: item._id || "Other",
      value: item.count || 0,
    }));

    const newLeadsList = (leadFacet.newLeadsList || []).map((l) => ({
      ...l,
      id: l._id ? l._id.toString() : l.id,
    }));

    const unassignedLeadsList = isSalesPerson
      ? []
      : (leadFacet.unassignedLeadsList || []).map((l) => ({
          ...l,
          id: l._id ? l._id.toString() : l.id,
        }));

    // Follow-up statistics (properly scoped for sales reps)
    const followupFacet = followupAggResult?.[0] || {};
    const todaysFollowupsCount = followupFacet.todayPending?.[0]?.count || 0;
    const overdueFollowupsCount = followupFacet.overdue?.[0]?.count || 0;
    const completedFollowupsCount = followupFacet.completedInPeriod?.[0]?.count || 0;
    const dueFollowups = (followupFacet.dueFollowups || []).map((f) => ({
      ...f,
      id: f._id ? f._id.toString() : f.id,
      leadId: f.leadId ? f.leadId.toString() : f.leadId,
      isOverdue: Boolean(f.date && f.date < clientDate),
    }));
    const recentActivities = (followupFacet.recentActivities || []).map((a) => ({
      ...a,
      id: a._id ? a._id.toString() : a.id,
      leadId: a.leadId ? a.leadId.toString() : a.leadId,
    }));

    // Calls summary for the selected period
    const callsSummary = (periodAnalytics || []).reduce(
      (acc, rec) => {
        acc.totalCalls += rec.totalCalls || 0;
        acc.connected += rec.connected || 0;
        acc.missed += rec.missed || 0;
        acc.talkTime += rec.talkTime || 0;
        return acc;
      },
      { totalCalls: 0, connected: 0, missed: 0, talkTime: 0 }
    );

    // Optional org customization models for Collections / Payment-driven insights
    const ActivityModel = req.tenantModels?.CrmLeadActivity || null;
    const FieldDefModel = req.tenantModels?.CrmFieldDefinition || null;
    const FieldValModel = req.tenantModels?.CrmFieldValue || null;
    const orgId = req.organization?._id || req.user?.organizationId || null;

    let isCollectionsOrg = false;
    let collectionsSummary = null;
    let repCollectionsMap = new Map();
    let paymentCountByRep = new Map();

    if (ActivityModel && orgId) {
      const [allPaymentActivities, collectionsFieldDef] = await Promise.all([
        ActivityModel.find({
          organizationId: orgId,
          eventType: "payment_collected",
        })
          .select("leadId actorId actorName metadata occurredAt")
          .lean()
          .catch(() => []),
        FieldDefModel
          ? FieldDefModel.findOne({
              organizationId: orgId,
              key: { $in: ["final_outstanding", "total_collected", "oldest_bill_date"] },
              status: { $ne: "archived" },
            })
              .select("_id")
              .lean()
              .catch(() => null)
          : Promise.resolve(null),
      ]);

      isCollectionsOrg =
        (Array.isArray(allPaymentActivities) && allPaymentActivities.length > 0) ||
        Boolean(collectionsFieldDef);

      if (isCollectionsOrg && LeadModel && typeof LeadModel.find === "function") {
        const allOrgLeads = await LeadModel.find(leadFilter)
          .select("_id assignedTo dealValue status statusCategory")
          .lean()
          .catch(() => []);

        const leadById = new Map();
        const leadIds = [];
        for (const l of allOrgLeads) {
          const lid = String(l._id);
          leadById.set(lid, l);
          leadIds.push(l._id);
        }

        // Load live final_outstanding custom field values if present
        const outstandingByLead = new Map();
        if (FieldValModel && leadIds.length > 0) {
          const cfDocs = await FieldValModel.find({
            organizationId: orgId,
            recordId: { $in: leadIds },
            fieldKey: "final_outstanding",
          })
            .select("recordId value")
            .lean()
            .catch(() => []);
          for (const d of cfDocs) {
            const num = Number(d.value);
            if (Number.isFinite(num)) {
              outstandingByLead.set(String(d.recordId), num);
            }
          }
        }

        const normalizeKey = (v) => String(v || "").trim().toLowerCase();
        const ensureRepBucket = (key) => {
          const k = normalizeKey(key);
          if (!k) return null;
          if (!repCollectionsMap.has(k)) {
            repCollectionsMap.set(k, {
              collectedPeriod: 0,
              collectedAllTime: 0,
              paymentsCountPeriod: 0,
              outstanding: 0,
            });
          }
          return repCollectionsMap.get(k);
        };

        let totalOutstanding = 0;
        for (const l of allOrgLeads) {
          const isWon =
            l.statusCategory === "won" || String(l.status || "").toLowerCase() === "converted";
          const isLost =
            l.statusCategory === "lost" ||
            ["lost", "not interested"].includes(String(l.status || "").toLowerCase());
          const bal = Math.max(
            0,
            Number(
              outstandingByLead.has(String(l._id))
                ? outstandingByLead.get(String(l._id))
                : l.dealValue ?? 0
            ) || 0
          );
          if (!isWon && !isLost) {
            totalOutstanding += bal;
            const b = ensureRepBucket(l.assignedTo);
            if (b) b.outstanding += bal;
          }
        }

        let totalCollectedPeriod = 0;
        let totalCollectedAllTime = 0;
        let paymentsCountPeriod = 0;

        for (const act of allPaymentActivities) {
          const amt = Math.max(0, Number(act?.metadata?.amount) || 0);
          if (amt <= 0) continue;
          const actDateObj = act?.metadata?.collectedAt
            ? new Date(act.metadata.collectedAt)
            : act?.occurredAt
            ? new Date(act.occurredAt)
            : null;
          const inPeriod =
            !startDateObj ||
            (actDateObj &&
              actDateObj >= startDateObj &&
              (!endDateObj || actDateObj <= endDateObj));

          const leadDoc = act.leadId ? leadById.get(String(act.leadId)) : null;
          // If scoped to a salesperson and lead isn't in their scope, skip
          if (isSalesPerson && !leadDoc) continue;

          totalCollectedAllTime += amt;
          if (inPeriod) {
            totalCollectedPeriod += amt;
            paymentsCountPeriod += 1;
          }

          const ownerKey =
            (leadDoc && leadDoc.assignedTo && leadDoc.assignedTo !== "Unassigned"
              ? leadDoc.assignedTo
              : act.actorId || act.actorName) || "";
          const b = ensureRepBucket(ownerKey);
          if (b) {
            b.collectedAllTime += amt;
            if (inPeriod) {
              b.collectedPeriod += amt;
              b.paymentsCountPeriod += 1;
            }
          }
        }

        const totalBook = totalCollectedPeriod + totalOutstanding;
        const collectionRate =
          totalBook > 0 ? Math.round((totalCollectedPeriod / totalBook) * 100) : 0;

        collectionsSummary = {
          totalCollected: Math.round(totalCollectedPeriod * 100) / 100,
          totalCollectedAllTime: Math.round(totalCollectedAllTime * 100) / 100,
          paymentsCount: paymentsCountPeriod,
          totalOutstanding: Math.round(totalOutstanding * 100) / 100,
          completedAccounts: totalWonCount,
          collectionRate,
        };
      }
    }

    const insightsConfig = {
      mode: isCollectionsOrg ? "collections" : "sales",
      ratingWeights: isCollectionsOrg
        ? { payments: 60, completed: 40 }
        : { conversion: 70, calls: 30 },
      labels: isCollectionsOrg
        ? {
            pageTitle: "Collections Insights",
            wonColumn: "Completed",
            wonKpi: "Completed Accounts",
            winRateKpi: "Completion Rate",
            collectedKpi: "Payments Collected",
            outstandingKpi: "Outstanding Due",
            ratingColumn: "Review",
            ratingBasis: "Based on payments collected (60%) & completed accounts (40%)",
          }
        : {
            pageTitle: "Performance & Reports",
            wonColumn: "Deals Won",
            wonKpi: "Deals Won",
            winRateKpi: "Win Rate",
            collectedKpi: "Revenue",
            outstandingKpi: "Open Pipeline",
            ratingColumn: "Rating",
            ratingBasis: "Based on conversion rate (70%) & call activity (30%)",
          },
    };

    const getReviewLabel = (scoreOutOf5) => {
      if (scoreOutOf5 >= 4.0) return "Top Performer";
      if (scoreOutOf5 >= 3.0) return "Strong";
      if (scoreOutOf5 >= 2.0) return "On Track";
      if (scoreOutOf5 >= 1.0) return "Needs Push";
      return "Low Activity";
    };

    // Build Performers Leaderboard (Manager/Admin only — never returned to sales reps)
    let performersList = [];
    if (!isSalesPerson) {
      const assignedMap = {};
      (periodFacet.byAssignedToPeriod || leadFacet.byAssignedTo || []).forEach((item) => {
        if (item._id) {
          assignedMap[String(item._id)] = {
            assigned: item.assigned || 0,
            won: item.won || 0,
          };
        }
      });

      const completedByAuthorMap = {};
      (followupFacet.byAuthorCompleted || []).forEach((item) => {
        if (item._id) {
          completedByAuthorMap[String(item._id).trim().toLowerCase()] = item.count || 0;
        }
      });

      performersList = (salesUsers || [])
        .map((user) => {
          const uId = user._id.toString();
          const uName = (user.name || "").trim().toLowerCase();

          // Match metrics by user ID or user name
          let repAssigned = 0;
          let repWon = 0;
          for (const [key, val] of Object.entries(assignedMap)) {
            if (key === uId || (uName && key.trim().toLowerCase() === uName)) {
              repAssigned += val.assigned || 0;
              repWon += val.won || 0;
            }
          }

          const matchingAnalytics = (todayAnalytics || []).filter(
            (a) =>
              (a.salespersonId && String(a.salespersonId) === uId) ||
              (a.salesperson && a.salesperson.trim().toLowerCase() === uName)
          );

          const repPeriodAnalytics = (periodAnalytics || []).filter(
            (a) =>
              (a.salespersonId && String(a.salespersonId) === uId) ||
              (a.salesperson && a.salesperson.trim().toLowerCase() === uName)
          );

          const callsPeriod = repPeriodAnalytics.reduce(
            (sum, rec) => sum + (rec.totalCalls || 0),
            0
          );

          const completedFollowups =
            (uName && completedByAuthorMap[uName]) ||
            completedByAuthorMap[uId] ||
            0;

          const convPct = repAssigned > 0 ? Math.round((repWon / repAssigned) * 100) : 0;
          const callsCount = matchingAnalytics.reduce((sum, a) => sum + (a.totalCalls || 0), 0);

          // Collections attribution (match by user id or name)
          const byIdBucket = repCollectionsMap.get(uId.toLowerCase()) || null;
          const byNameBucket = uName ? repCollectionsMap.get(uName) || null : null;
          const collectedAmount = Math.round(
            ((byIdBucket?.collectedPeriod || 0) +
              (byNameBucket && byNameBucket !== byIdBucket ? byNameBucket.collectedPeriod || 0 : 0)) *
              100
          ) / 100;
          const totalCollectedAllTime = Math.round(
            ((byIdBucket?.collectedAllTime || 0) +
              (byNameBucket && byNameBucket !== byIdBucket
                ? byNameBucket.collectedAllTime || 0
                : 0)) *
              100
          ) / 100;
          const outstandingAmount = Math.round(
            ((byIdBucket?.outstanding || 0) +
              (byNameBucket && byNameBucket !== byIdBucket ? byNameBucket.outstanding || 0 : 0)) *
              100
          ) / 100;
          const paymentsCount =
            (byIdBucket?.paymentsCountPeriod || 0) +
            (byNameBucket && byNameBucket !== byIdBucket
              ? byNameBucket.paymentsCountPeriod || 0
              : 0);

          let activityScore;
          let reviewBreakdown;
          if (isCollectionsOrg) {
            const repBook = collectedAmount + outstandingAmount;
            const collectionPct =
              repBook > 0
                ? Math.min(100, Math.round((collectedAmount / repBook) * 100))
                : repWon > 0
                ? 100
                : 0;
            const weighted = Math.min(100, Math.round(collectionPct * 0.6 + convPct * 0.4));
            activityScore = Number((weighted / 20).toFixed(1));
            reviewBreakdown = {
              collectionPct,
              completionPct: convPct,
              basis: "60% Payments Collected + 40% Completed Accounts",
            };
          } else {
            activityScore = Number(
              (
                Math.min(
                  100,
                  Math.round(convPct * 0.7 + Math.min(callsPeriod * 2, 30))
                ) / 20
              ).toFixed(1)
            );
            reviewBreakdown = {
              conversionPct: convPct,
              callsScore: Math.min(callsPeriod * 2, 30),
              basis: "70% Conversion Rate + 30% Call Activity",
            };
          }

          return {
            id: uId,
            name: user.name,
            email: user.email,
            phone: user.phone || "",
            role: "Sales Representative",
            assigned: repAssigned,
            won: repWon,
            callsMade: callsCount,
            callsMadePeriod: callsPeriod,
            completedFollowups,
            conversionRate: convPct,
            collectedAmount,
            totalCollectedAllTime,
            outstandingAmount,
            paymentsCount,
            activityScore,
            reviewLabel: getReviewLabel(activityScore),
            reviewBreakdown,
          };
        })
        .sort((a, b) =>
          isCollectionsOrg
            ? b.collectedAmount - a.collectedAmount || b.won - a.won
            : b.won - a.won
        );
    }

    res.status(200).json({
      success: true,
      data: {
        range,
        periodLabel,
        clientDate,
        totalLeads,
        totalWonCount,
        convertedCount,
        conversionRate,
        jobsAssignedCount: convertedCount,
        unassignedCount,
        activePipelineCount,
        periodTotalLeads,
        periodConvertedCount,
        periodConversionRate,
        periodNewInquiriesCount,
        statusBreakdown,
        allTimeStatusBreakdown,
        leadsByServiceData,
        wonLeadsByServiceData,
        leadSourceData,
        todaysFollowupsCount,
        overdueFollowupsCount,
        completedFollowupsCount,
        dueFollowups,
        newLeadsList,
        unassignedLeadsList,
        recentActivities,
        callsSummary,
        insightsConfig,
        collectionsSummary,
        performersList,
        todayAnalytics: isSalesPerson
          ? []
          : mergeAnalyticsDocs(
              todayAnalytics || [],
              (d) =>
                (d.salespersonId ? String(d.salespersonId) : (d.salesperson || String(d._id)).trim().toLowerCase())
            ),
      },
    });
  } catch (error) {
    console.error("[getDashboardSummary] Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Gets current AI (Groq) rate limits from database
export const getAILimits = async (req, res) => {
  try {
    const { AILimitModel } = getModels(req);
    const limit = await AILimitModel.findOne().sort({ lastUpdated: -1 });
    if (!limit) {
      return res.status(200).json({
        success: true,
        data: {
          remainingRequests: "N/A",
          remainingTokens: "N/A",
          resetRequests: "N/A",
          resetTokens: "N/A",
        },
      });
    }
    res.status(200).json({ success: true, data: limit });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Fetches limits from API, saves to MongoDB, and returns them (restricted to managers and admins)
export const refreshAILimits = async (req, res) => {
  try {
    if (req.user?.role === "sales person") {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: AI rate limit refresh is restricted to managers and administrators",
      });
    }

    const orgId = req.user?.organizationId || req.organization?._id;
    const groqApiKey = process.env.GROQ_API_KEY;
    if (!groqApiKey) {
      return res
        .status(200)
        .json({ success: false, message: "No Groq API Key found" });
    }

    if (orgId) {
      const { checkWalletBalance } = await import("../services/aiWalletService.js");
      const walletCheck = await checkWalletBalance(orgId);
      if (!walletCheck.allowed) {
        return res.status(402).json({
          success: false,
          code: walletCheck.code,
          message: walletCheck.reason,
        });
      }
    }

    // Call the Groq API to get headers
    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${groqApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "llama-3.3-70b-versatile",
          messages: [{ role: "user", content: "hi" }],
          max_tokens: 1,
        }),
      },
    );

    if (!response.ok) {
      const errText = await response.text();
      return res.status(500).json({
        success: false,
        message: `Failed to fetch limits: ${response.status} ${errText}`,
      });
    }

    const remainingRequests =
      response.headers.get("x-ratelimit-remaining-requests") || "N/A";
    const remainingTokens =
      response.headers.get("x-ratelimit-remaining-tokens") || "N/A";
    const resetRequests =
      response.headers.get("x-ratelimit-reset-requests") || "N/A";
    const resetTokens =
      response.headers.get("x-ratelimit-reset-tokens") || "N/A";

    if (orgId) {
      const bodyJson = await response.json().catch(() => null);
      const { deductAiWalletUsage, extractTokenUsage } = await import(
        "../services/aiWalletService.js"
      );
      const usage = extractTokenUsage(bodyJson);
      await deductAiWalletUsage({
        organizationId: orgId,
        model: "llama-3.3-70b-versatile",
        feature: "marketing_roi",
        inputTokens: usage.inputTokens || 2,
        outputTokens: usage.outputTokens || 1,
        totalTokens: usage.totalTokens || 3,
      });
    }

    const { AILimitModel } = getModels(req);
    let limit = await AILimitModel.findOne();
    if (!limit) {
      limit = new AILimitModel();
    }

    limit.remainingRequests = remainingRequests;
    limit.remainingTokens = remainingTokens;
    limit.resetRequests = resetRequests;
    limit.resetTokens = resetTokens;
    limit.lastUpdated = new Date();

    await limit.save();

    res.status(200).json({
      success: true,
      data: limit,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const normalizePhoneLast10 = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
};

const isWithinDayRange = (dt, dayStartMs, dayEndMs) => {
  if (!dt) return false;
  const ms = new Date(dt).getTime();
  return !Number.isNaN(ms) && ms >= dayStartMs && ms <= dayEndMs;
};

const matchesRepIdentity = (entry, repIdSet, repNameLower) => {
  if (!entry) return false;
  if (entry.salespersonId && repIdSet.size) {
    return repIdSet.has(String(entry.salespersonId).trim());
  }
  if (
    repNameLower &&
    entry.salespersonName &&
    String(entry.salespersonName).trim().toLowerCase() === repNameLower
  ) {
    return true;
  }
  return false;
};

const isSameRecordingEntry = (a, b) => {
  if (!a || !b) return false;
  const aId = a._id || a.id || a.recordingId;
  const bId = b._id || b.id || b.recordingId;
  if (aId && bId && String(aId) === String(bId)) return true;
  if (a.callEventId && b.callEventId) return String(a.callEventId) === String(b.callEventId);

  const aUrl = a.url || a.recordingUrl;
  const bUrl = b.url || b.recordingUrl;
  if (aUrl && bUrl && (aUrl === bUrl || aUrl.includes(bUrl) || bUrl.includes(aUrl))) return true;

  const aName = a.name || a.recordingName;
  const bName = b.name || b.recordingName;
  if (aName && bName && aName === bName) {
    if (!a.salespersonId || !b.salespersonId || String(a.salespersonId) === String(b.salespersonId)) {
      return true;
    }
  }
  return false;
};

const collectSalespersonLeadCallsInRange = async ({
  LeadModel,
  UserModel,
  CallRecordModel,
  target,
  rangeStart,
  rangeEnd,
}) => {
  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();

  // Resolve both ID and name for the salesperson so we match all stored shapes
  const repIdSet = new Set();
  let repName = "";
  const targetStr = String(target || "").trim();
  if (mongoose.Types.ObjectId.isValid(targetStr)) {
    repIdSet.add(targetStr);
    if (canQueryModel(UserModel) && typeof UserModel.findById === "function") {
      const userDoc = await UserModel.findById(targetStr).select("_id name").lean();
      if (userDoc?.name) repName = userDoc.name.trim();
    }
  } else if (targetStr) {
    repName = targetStr;
    if (canQueryModel(UserModel) && typeof UserModel.findOne === "function") {
      const escaped = targetStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const userDoc = await UserModel.findOne({
        name: new RegExp(`^${escaped}$`, "i"),
      })
        .select("_id name")
        .lean();
      if (userDoc?._id) repIdSet.add(String(userDoc._id));
      if (userDoc?.name) repName = userDoc.name.trim();
    }
  }

  const repNameLower = repName ? repName.toLowerCase() : "";

  const repOrClauses = [];
  for (const rid of repIdSet) {
    repOrClauses.push({ salespersonId: rid });
    if (mongoose.Types.ObjectId.isValid(rid)) {
      repOrClauses.push({ salespersonId: new mongoose.Types.ObjectId(rid) });
    }
  }
  if (repName) {
    const escaped = repName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    repOrClauses.push({
      salespersonName: new RegExp(`^${escaped}$`, "i"),
      ...(repIdSet.size ? { salespersonId: null } : {}),
    });
  }

  const leadGroups = new Map();

  const getOrCreateGroup = ({ key, leadId, leadName, leadPhone, leadStatus }) => {
    if (!leadGroups.has(key)) {
      leadGroups.set(key, {
        leadId: leadId ? String(leadId) : null,
        isCrmLead: Boolean(leadId),
        leadName: leadName || leadPhone || "Unknown Lead",
        leadPhone: leadPhone || "",
        leadStatus: leadStatus || (leadId ? "New" : "Not in CRM"),
        callsCount: 0,
        connectedCount: 0,
        missedCount: 0,
        totalDuration: 0,
        lastCalledAt: null,
        calls: [],
        recordings: [],
      });
    }
    return leadGroups.get(key);
  };

  const appendCallToGroup = (group, call) => {
    group.calls.push(call);
    group.callsCount += 1;
    const isConnected = call.status === "connected" || (call.duration || 0) > 0;
    const isMissed = call.status === "missed" || call.callType === "missed";
    if (isConnected) group.connectedCount += 1;
    else if (isMissed) group.missedCount += 1;
    group.totalDuration += Number(call.duration) || 0;
    if (
      call.calledAt &&
      (!group.lastCalledAt || new Date(call.calledAt) > new Date(group.lastCalledAt))
    ) {
      group.lastCalledAt = call.calledAt;
    }
  };

  // 1. Query Lead.callHistory & Lead.recordings for this range
  if (canQueryModel(LeadModel) && typeof LeadModel.find === "function") {
    const leads = await LeadModel.find({
      $or: [
        { "callHistory.calledAt": { $gte: rangeStart, $lte: rangeEnd } },
        { "recordings.uploadedAt": { $gte: rangeStart, $lte: rangeEnd } },
      ],
    })
      .select("_id name phone phoneNormalized status callHistory recordings")
      .lean();

    for (const lead of leads) {
      const rangeCalls = (lead.callHistory || []).filter(
        (ch) =>
          isWithinDayRange(ch.calledAt, rangeStartMs, rangeEndMs) &&
          matchesRepIdentity(ch, repIdSet, repNameLower)
      );

      const callsById = new Map((lead.callHistory || []).filter(call => call.callEventId)
        .map(call => [call.callEventId, call]));
      const rangeRecs = (lead.recordings || []).filter(
        (r) =>
          isWithinDayRange(callsById.get(r.callEventId)?.calledAt || r.uploadedAt || r.createdAt, rangeStartMs, rangeEndMs) &&
          matchesRepIdentity(r, repIdSet, repNameLower)
      );

      if (rangeCalls.length === 0 && rangeRecs.length === 0) continue;

      const group = getOrCreateGroup({
        key: String(lead._id),
        leadId: lead._id,
        leadName: lead.name,
        leadPhone: lead.phone,
        leadStatus: lead.status,
      });

      for (const rec of rangeRecs) {
        if (!group.recordings.some((existing) => isSameRecordingEntry(existing, rec))) {
          group.recordings.push({
            _id: rec._id ? String(rec._id) : null,
            callEventId: rec.callEventId || null,
            name: rec.name || "Call Recording",
            url: rec.url || null,
            duration: Number(rec.duration) || 0,
            salespersonId: rec.salespersonId ? String(rec.salespersonId) : null,
            salespersonName: rec.salespersonName || repName || "Sales Representative",
            uploadedAt: rec.uploadedAt || rec.createdAt || null,
            analysisStatus: rec.analysisStatus || null,
            analysisError: rec.analysisError || "",
            transcription: rec.transcription || "",
            analysis: rec.analysis || "",
          });
        }
      }

      for (const ch of rangeCalls) {
        if (ch.recordingUrl || ch.recordingId) {
          const existingRec = group.recordings.find((r) => isSameRecordingEntry(r, ch));
          if (!existingRec) {
            group.recordings.push({
              _id: ch.recordingId ? String(ch.recordingId) : null,
              callEventId: ch.callEventId || null,
              name: ch.recordingName || "Call Recording",
              url: ch.recordingUrl || null,
              duration: Number(ch.duration) || 0,
              salespersonId: ch.salespersonId ? String(ch.salespersonId) : null,
              salespersonName: ch.salespersonName || repName || "Sales Representative",
              uploadedAt: ch.calledAt || null,
              analysisStatus: null,
            });
          }
        }

        const linkedRec = group.recordings.find((r) => isSameRecordingEntry(r, ch)) || null;
        appendCallToGroup(group, {
          _id: ch._id ? String(ch._id) : null,
          callEventId: ch.callEventId || null,
          callType: ch.callType || "outgoing",
          status: ch.status || (ch.duration > 0 ? "connected" : "not-connected"),
          duration: Number(ch.duration) || 0,
          calledAt: ch.calledAt || null,
          recordingUrl: linkedRec?.url || ch.recordingUrl || null,
          recordingName: linkedRec?.name || ch.recordingName || null,
          recordingId: linkedRec?._id || (ch.recordingId ? String(ch.recordingId) : null),
        });
      }

      for (const rec of group.recordings) {
        const alreadyInCalls = group.calls.some((c) => isSameRecordingEntry(rec, c));
        if (!alreadyInCalls) {
          appendCallToGroup(group, {
            _id: rec._id,
            callEventId: rec.callEventId || null,
            callType: "outgoing",
            status: "connected",
            duration: rec.duration || 0,
            calledAt: rec.uploadedAt || null,
            recordingUrl: rec.url || null,
            recordingName: rec.name || null,
            recordingId: rec._id || null,
          });
        }
      }
    }
  }

  // 2. Merge valid unlinked CallRecord entries (skipping anonymous Unknown rows)
  if (
    repOrClauses.length > 0 &&
    canQueryModel(CallRecordModel) &&
    typeof CallRecordModel.find === "function"
  ) {
    const callRecords = await CallRecordModel.find({
      calledAt: { $gte: rangeStart, $lte: rangeEnd },
      $or: repOrClauses,
    }).lean();

    for (const cr of callRecords) {
      const crLeadId = cr.leadId ? String(cr.leadId) : null;
      const crPhoneNorm = cr.customerPhoneNormalized || normalizePhoneLast10(cr.customerPhone);
      const knownPhone = crPhoneNorm && crPhoneNorm.length >= 7;
      const androidCall = isAndroidCallEvent(String(cr.callEventId || "").split(":").slice(1).join(":"));
      if (!crLeadId && !knownPhone && !androidCall) {
        continue;
      }

      let existingGroup = crLeadId ? leadGroups.get(crLeadId) : null;
      if (!existingGroup && knownPhone) {
        existingGroup = Array.from(leadGroups.values()).find(
          (g) => normalizePhoneLast10(g.leadPhone) === crPhoneNorm
        );
      }
      const groupKey = existingGroup?.leadId || crLeadId ||
        (knownPhone ? `phone:${crPhoneNorm}` : `call:${cr.callEventId}`);

      if (existingGroup) {
        const crMs = cr.calledAt ? new Date(cr.calledAt).getTime() : 0;
        const isDup = existingGroup.calls.some(
          (c) =>
            cr.callEventId && c.callEventId
              ? String(c.callEventId) === String(cr.callEventId)
              : (crMs && c.calledAt && Math.abs(new Date(c.calledAt).getTime() - crMs) <= 5000)
        );
        if (isDup) continue;
      }

      const group = getOrCreateGroup({
        key: groupKey,
        leadId: crLeadId,
        leadName: cr.customerName || cr.customerPhone || "Unknown Caller",
        leadPhone: cr.customerPhone || "",
        leadStatus: cr.callStatus === "missed" ? "Missed Call" : "Not in CRM",
      });

      if (cr.recordingUrl && !group.recordings.some((r) => isSameRecordingEntry(r, cr))) {
        group.recordings.push({
          _id: cr.recordingId ? String(cr.recordingId) : null,
          callEventId: cr.callEventId || null,
          name: cr.recordingName || "Call Recording",
          url: cr.recordingUrl,
          duration: Number(cr.duration) || 0,
          salespersonId: cr.salespersonId ? String(cr.salespersonId) : null,
          salespersonName: cr.salespersonName || repName || "Sales Representative",
          uploadedAt: cr.calledAt || null,
          analysisStatus: null,
        });
      }

      appendCallToGroup(group, {
        _id: cr._id ? String(cr._id) : null,
        callEventId: cr.callEventId || null,
        callType: cr.callType || "outgoing",
        status: cr.callStatus || "connected",
        duration: Number(cr.duration) || 0,
        calledAt: cr.calledAt || null,
        recordingUrl: cr.recordingUrl || null,
        recordingName: cr.recordingName || null,
        recordingId: cr.recordingId ? String(cr.recordingId) : null,
      });
    }
  }

  return { groups: Array.from(leadGroups.values()) };
};

// Gets per-lead call counts and recordings for a salesperson on a specific IST date (YYYY-MM-DD)
export const getSalespersonDailyLeadCalls = async (req, res) => {
  try {
    const { salesperson, id, salespersonId } = req.params;
    const target = id || salespersonId || salesperson;
    const date = String(req.query.date || "").trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        success: false,
        message: "A valid date query parameter (YYYY-MM-DD) is required.",
      });
    }

    // Role check: sales reps can only view their own daily lead calls
    if (req.user?.role === "sales person") {
      const repId = (req.user._id || req.user.id).toString();
      const repName = req.user.name ? req.user.name.toLowerCase() : "";
      const targetStr = String(target).toLowerCase();

      const isOwn =
        targetStr === repId.toLowerCase() ||
        (repName && targetStr === repName);

      if (!isOwn) {
        return res.status(403).json({
          success: false,
          message: "Access forbidden: You can only view your own analytics",
        });
      }
    }

    const dayStart = new Date(`${date}T00:00:00.000+05:30`);
    const dayEnd = new Date(`${date}T23:59:59.999+05:30`);

    const { LeadModel, UserModel, CallRecordModel } = getModels(req);
    const { groups } = await collectSalespersonLeadCallsInRange({
      LeadModel,
      UserModel,
      CallRecordModel,
      target,
      rangeStart: dayStart,
      rangeEnd: dayEnd,
    });

    const result = groups
      .map((g) => ({
        ...g,
        calls: g.calls.sort((a, b) => new Date(b.calledAt || 0) - new Date(a.calledAt || 0)),
        recordings: g.recordings.sort(
          (a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0)
        ),
      }))
      .sort((a, b) => new Date(b.lastCalledAt || 0) - new Date(a.lastCalledAt || 0));

    const totalCalls = result.reduce((sum, item) => sum + item.callsCount, 0);
    const totalRecordings = result.reduce((sum, item) => sum + item.recordings.length, 0);

    res.status(200).json({
      success: true,
      date,
      totalLeads: result.length,
      totalCalls,
      totalRecordings,
      data: result,
    });
  } catch (error) {
    console.error("[getSalespersonDailyLeadCalls] Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Gets manager-only root cause analytics & diagnostic insights
export const getRootCauseAnalytics = async (req, res) => {
  try {
    const normalizedRole = String(req.user?.role || "").toLowerCase().trim();
    const isSalesPerson = [
      "sales person",
      "sales representative",
      "sales_person",
    ].includes(normalizedRole);

    if (isSalesPerson) {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: Root cause analytics is restricted to managers and admins.",
      });
    }

    const { LeadModel, CallRecordModel, FollowupModel, UserModel } = getModels(req);
    const clientDate = req.query.clientDate || new Date().toISOString().split("T")[0];
    const {
      range,
      periodLabel,
      startDateObj,
      endDateObj,
    } = getRangeMetadata(
      req.query.range,
      clientDate,
      req.query.from,
      req.query.to,
    );

    const data = await computeRootCauseAnalytics({
      LeadModel,
      CallRecordModel,
      FollowupModel,
      UserModel,
      clientDate,
      startDateObj,
      endDateObj,
    });

    return res.status(200).json({
      success: true,
      data: {
        range,
        periodLabel,
        ...data,
      },
    });
  } catch (error) {
    console.error("[getRootCauseAnalytics] Error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};
