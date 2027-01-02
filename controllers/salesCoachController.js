import mongoose from "mongoose";
import { resolveOrgConfig } from "../utils/orgConfig.js";
import { getIO } from "../socket/socket.js";
import {
  getCoachMeta,
  createCoachSession,
  evaluateCoachSession,
  getRepProgress,
  getCoachingDashboardMetrics,
} from "../services/salesCoachService.js";
import { DEFAULT_PASSING_SCORE } from "../ai/salesCoach/salesCoachPrompts.js";

const isManagerRole = (user) => {
  const role = String(user?.role || "").toLowerCase().trim();
  return (
    role === "sales manager" ||
    role === "sales_manager" ||
    role === "super_admin" ||
    role === "super admin" ||
    role === "admin" ||
    role === "owner" ||
    Boolean(user?.isOrgOwner)
  );
};

export const getMeta = async (req, res) => {
  try {
    const meta = getCoachMeta(req.organization);
    return res.status(200).json({ success: true, data: meta });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const startSession = async (req, res) => {
  try {
    if (!req.tenantModels?.SalesCoachSession) {
      return res.status(400).json({ success: false, message: "Tenant context missing." });
    }
    const session = await createCoachSession({
      tenantModels: req.tenantModels,
      organization: req.organization,
      user: req.user,
      payload: req.body || {},
    });
    return res.status(201).json({ success: true, data: session });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const completeSession = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid session ID." });
    }
    const { SalesCoachSession } = req.tenantModels;
    const existing = await SalesCoachSession.findById(id).select("userId").lean();
    if (!existing) {
      return res.status(404).json({ success: false, message: "Session not found." });
    }
    if (!isManagerRole(req.user) && String(existing.userId) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ success: false, message: "Not authorized to complete this session." });
    }

    const updated = await evaluateCoachSession({
      tenantModels: req.tenantModels,
      organization: req.organization,
      sessionId: id,
      transcriptOverride: req.body?.transcript || null,
      durationSecondsOverride:
        typeof req.body?.durationSeconds === "number" ? req.body.durationSeconds : null,
      io: getIO(),
    });
    return res.status(200).json({ success: true, data: updated });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const listSessions = async (req, res) => {
  try {
    const { SalesCoachSession } = req.tenantModels;
    const manager = isManagerRole(req.user);
    const filter = {};

    if (!manager) {
      filter.userId = req.user._id || req.user.id;
    } else if (req.query.userId && mongoose.Types.ObjectId.isValid(req.query.userId)) {
      filter.userId = req.query.userId;
    }

    if (req.query.level && [1, 2, 3].includes(Number(req.query.level))) {
      filter.level = Number(req.query.level);
    }
    if (req.query.status) {
      filter.status = String(req.query.status);
    }
    if (req.query.startDate || req.query.endDate) {
      filter.createdAt = {};
      if (req.query.startDate) {
        const start = new Date(String(req.query.startDate));
        if (!Number.isNaN(start.getTime())) {
          start.setHours(0, 0, 0, 0);
          filter.createdAt.$gte = start;
        }
      }
      if (req.query.endDate) {
        const end = new Date(String(req.query.endDate));
        if (!Number.isNaN(end.getTime())) {
          end.setHours(23, 59, 59, 999);
          filter.createdAt.$lte = end;
        }
      }
      if (Object.keys(filter.createdAt).length === 0) {
        delete filter.createdAt;
      }
    }

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
    const skip = (page - 1) * limit;

    const [sessions, total] = await Promise.all([
      SalesCoachSession.find(filter)
        .select("-kbContextUsed")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      SalesCoachSession.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      data: sessions,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const getSessionById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid session ID." });
    }
    const { SalesCoachSession } = req.tenantModels;
    const session = await SalesCoachSession.findById(id).lean();
    if (!session) {
      return res.status(404).json({ success: false, message: "Session not found." });
    }
    if (!isManagerRole(req.user) && String(session.userId) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ success: false, message: "Access denied to this session." });
    }
    return res.status(200).json({ success: true, data: session });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const deleteSession = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid session ID." });
    }
    const { SalesCoachSession } = req.tenantModels;
    const session = await SalesCoachSession.findById(id);
    if (!session) {
      return res.status(404).json({ success: false, message: "Session not found." });
    }
    if (!isManagerRole(req.user) && String(session.userId) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ success: false, message: "Access denied." });
    }
    await SalesCoachSession.findByIdAndDelete(id);
    return res.status(200).json({ success: true, message: "Session deleted." });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const getMyProgress = async (req, res) => {
  try {
    const targetUserId =
      isManagerRole(req.user) && req.query.userId && mongoose.Types.ObjectId.isValid(req.query.userId)
        ? req.query.userId
        : req.user._id || req.user.id;

    const progress = await getRepProgress({
      tenantModels: req.tenantModels,
      userId: targetUserId,
      startDate: req.query.startDate || null,
      endDate: req.query.endDate || null,
    });
    return res.status(200).json({ success: true, data: progress });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const getActiveInsight = async (req, res) => {
  try {
    const { SalesCoachInsight } = req.tenantModels;
    const targetUserId =
      isManagerRole(req.user) && req.query.userId && mongoose.Types.ObjectId.isValid(req.query.userId)
        ? req.query.userId
        : req.user._id || req.user.id;

    // Pinned insight stays visible as long as status !== "completed"
    const activeInsight = await SalesCoachInsight.findOne({
      userId: targetUserId,
      status: { $ne: "completed" },
    })
      .sort({ createdAt: -1 })
      .lean();

    const history = await SalesCoachInsight.find({
      userId: targetUserId,
      status: "completed",
    })
      .sort({ completedAt: -1 })
      .limit(10)
      .lean();

    return res.status(200).json({
      success: true,
      data: {
        activeInsight,
        history,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const markInsightViewed = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid insight ID." });
    }
    const { SalesCoachInsight } = req.tenantModels;
    const insight = await SalesCoachInsight.findById(id);
    if (!insight) {
      return res.status(404).json({ success: false, message: "Insight not found." });
    }
    if (!isManagerRole(req.user) && String(insight.userId) !== String(req.user._id || req.user.id)) {
      return res.status(403).json({ success: false, message: "Access denied." });
    }
    if (insight.status === "pending_review") {
      insight.status = "viewed";
    }
    if (!insight.viewedAt) {
      insight.viewedAt = new Date();
    }
    await insight.save();
    return res.status(200).json({ success: true, data: insight });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const listAssignments = async (req, res) => {
  try {
    const { SalesCoachAssignment } = req.tenantModels;
    const filter = isManagerRole(req.user) ? {} : { assignedTo: req.user._id || req.user.id };
    if (req.query.status) {
      filter.status = String(req.query.status);
    }
    if (req.query.startDate || req.query.endDate) {
      filter.createdAt = {};
      if (req.query.startDate) {
        const start = new Date(String(req.query.startDate));
        if (!Number.isNaN(start.getTime())) {
          start.setHours(0, 0, 0, 0);
          filter.createdAt.$gte = start;
        }
      }
      if (req.query.endDate) {
        const end = new Date(String(req.query.endDate));
        if (!Number.isNaN(end.getTime())) {
          end.setHours(23, 59, 59, 999);
          filter.createdAt.$lte = end;
        }
      }
      if (Object.keys(filter.createdAt).length === 0) {
        delete filter.createdAt;
      }
    }
    const assignments = await SalesCoachAssignment.find(filter)
      .populate("materialIds", "title type serviceName filePath originalName mimeType videoUrl status")
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    const formatted = assignments.map((a) => ({
      ...a,
      materials: (Array.isArray(a.materialIds) ? a.materialIds : [])
        .filter((m) => m && typeof m === "object" && m._id)
        .map((m) => ({
          _id: m._id,
          title: m.title,
          type: m.type,
          serviceName: m.serviceName || "",
          hasFile: Boolean(m.filePath),
          originalName: m.originalName || "",
          mimeType: m.mimeType || "",
          videoUrl: m.videoUrl || "",
          status: m.status || "ready",
        })),
      materialIds: (Array.isArray(a.materialIds) ? a.materialIds : []).map((m) =>
        m && typeof m === "object" && m._id ? String(m._id) : String(m)
      ),
    }));
    return res.status(200).json({ success: true, data: formatted });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const createAssignments = async (req, res) => {
  try {
    const { SalesCoachAssignment, User, Notification } = req.tenantModels;
    const {
      title,
      description = "",
      userIds = [],
      level = 1,
      persona = "auto",
      targetService = "",
      objectionFocus = [],
      materialIds = [],
      dueDate = null,
      minimumPassingScore,
    } = req.body || {};
    const orgPassingScore = resolveOrgConfig(req.organization).salesCoach.passingScore;
    const effectivePassingScore =
      minimumPassingScore !== undefined && minimumPassingScore !== null && minimumPassingScore !== ""
        ? minimumPassingScore
        : orgPassingScore || DEFAULT_PASSING_SCORE;

    const validMaterialIds = Array.isArray(materialIds)
      ? materialIds.filter((id) => mongoose.Types.ObjectId.isValid(id))
      : [];

    if (!title || !String(title).trim()) {
      return res.status(400).json({ success: false, message: "Scenario title is required." });
    }
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ success: false, message: "Select at least one sales representative." });
    }

    const validIds = userIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
    if (validIds.length === 0) {
      return res.status(400).json({ success: false, message: "No valid user IDs provided." });
    }

    const users = await User.find({ _id: { $in: validIds } }).select("_id name email").lean();
    const io = getIO();
    const created = [];

    for (const u of users) {
      const assignment = await SalesCoachAssignment.create({
        title: String(title).trim(),
        description: String(description || "").trim(),
        source: "manager",
        assignedBy: req.user._id || req.user.id,
        assignedByName: req.user.name || "Sales Manager",
        assignedTo: u._id,
        assignedToName: u.name || u.email || "Sales Executive",
        level: Math.min(3, Math.max(1, Number(level) || 1)),
        persona: String(persona || "auto").trim(),
        targetService: String(targetService || "").trim(),
        objectionFocus: Array.isArray(objectionFocus) ? objectionFocus : [],
        materialIds: validMaterialIds,
        dueDate: dueDate ? new Date(dueDate) : null,
        minimumPassingScore: Math.min(100, Math.max(0, Number(effectivePassingScore) || DEFAULT_PASSING_SCORE)),
        status: "pending",
      });
      created.push(assignment);

      if (Notification) {
        try {
          const notif = await Notification.create({
            userId: u._id,
            type: "sales_coach",
            title: "New Sales Coach Scenario Assigned",
            message: `${req.user.name || "Your manager"} assigned "${assignment.title}" (Level ${assignment.level} voice call).`,
            read: false,
          });
          if (io) {
            io.to(`user_${String(u._id)}`).emit("notification", notif);
          }
        } catch (nErr) {
          console.warn("[SalesCoach] Assignment notification warning:", nErr.message);
        }
      }
    }

    return res.status(201).json({ success: true, data: created });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const deleteAssignment = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid assignment ID." });
    }
    const { SalesCoachAssignment } = req.tenantModels;
    const deleted = await SalesCoachAssignment.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Assignment not found." });
    }
    return res.status(200).json({ success: true, message: "Assignment removed." });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const getDashboard = async (req, res) => {
  try {
    const metrics = await getCoachingDashboardMetrics({
      tenantModels: req.tenantModels,
      filters: {
        level: req.query.level,
        days: req.query.days,
        userId: req.query.userId,
      },
    });
    return res.status(200).json({ success: true, data: metrics });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
