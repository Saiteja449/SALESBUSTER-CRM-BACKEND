import { getCoachingCapabilities } from "../services/coaching/coachingCapabilitiesService.js";
import {
  analyzeConversationForCoaching,
  generateNextReplySuggestion,
} from "../services/coaching/coachingAnalysisService.js";
import {
  getCoachingQueue,
  getTeamCoachingOverview,
} from "../services/coaching/coachingAnalyticsService.js";
import { DEFAULT_SALES_PLAYBOOK } from "../services/coaching/defaultPlaybook.js";
import { isAddonActive } from "../services/addonEntitlementService.js";

function resolveOrgId(req) {
  return req.organization?._id || req.user?.organizationId || req.organizationId || null;
}

function isSalesRepUser(user) {
  return String(user?.role || "").trim().toLowerCase() === "sales person";
}

function resolveUserId(user) {
  return user?._id || user?.id || null;
}

export async function getCapabilities(req, res) {
  try {
    const capabilities = await getCoachingCapabilities({ org: req.organization, req });
    res.set("Cache-Control", "no-store");
    return res.json({ success: true, capabilities });
  } catch (error) {
    console.error("[coachingController.getCapabilities]", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to load coaching capabilities." });
  }
}

export async function listPlaybooks(req, res) {
  try {
    const organizationId = resolveOrgId(req);
    const playbooks = await req.tenantModels.CoachingPlaybook.find({
      organizationId,
      isActive: true,
    })
      .sort({ isDefault: -1, createdAt: -1 })
      .lean();

    if (!playbooks.length) {
      return res.json({
        success: true,
        playbooks: [{ id: "default", isVirtualDefault: true, ...DEFAULT_SALES_PLAYBOOK }],
      });
    }
    return res.json({
      success: true,
      playbooks: playbooks.map((p) => ({ ...p, id: String(p._id) })),
    });
  } catch (error) {
    console.error("[coachingController.listPlaybooks]", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to load playbooks." });
  }
}

export async function upsertPlaybook(req, res) {
  try {
    if (isSalesRepUser(req.user)) {
      return res.status(403).json({ success: false, message: "Only managers or owners can update playbooks." });
    }
    const organizationId = resolveOrgId(req);
    const { id } = req.params;
    const {
      name,
      description = "",
      channel = "all",
      isDefault = true,
      autoAnalyzeCalls = false,
      autoAnalyzeChats = false,
      criteria = [],
    } = req.body || {};

    if (!Array.isArray(criteria) || criteria.length === 0) {
      return res.status(400).json({ success: false, message: "Playbook must contain at least one criterion." });
    }

    const payload = {
      organizationId,
      name: String(name || DEFAULT_SALES_PLAYBOOK.name).trim(),
      description: String(description || "").trim(),
      channel,
      isDefault: Boolean(isDefault),
      isActive: true,
      autoAnalyzeCalls: Boolean(autoAnalyzeCalls),
      autoAnalyzeChats: Boolean(autoAnalyzeChats),
      criteria,
    };

    if (payload.isDefault) {
      await req.tenantModels.CoachingPlaybook.updateMany(
        { organizationId, channel },
        { $set: { isDefault: false } }
      );
    }

    let doc;
    if (id && id !== "default" && id !== "new") {
      doc = await req.tenantModels.CoachingPlaybook.findOneAndUpdate(
        { _id: id, organizationId },
        { $set: payload },
        { new: true }
      );
    } else {
      doc = await req.tenantModels.CoachingPlaybook.create(payload);
    }

    return res.json({ success: true, playbook: doc });
  } catch (error) {
    console.error("[coachingController.upsertPlaybook]", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to save playbook." });
  }
}

export async function analyzeConversation(req, res) {
  try {
    const organizationId = resolveOrgId(req);
    const { sourceType, leadId, recordingId, contactId, playbookId } = req.body || {};

    if (sourceType === "instagram_thread" && !isAddonActive(req.organization, "instagramAutomation")) {
      return res.status(403).json({
        success: false,
        addonRequired: "instagramAutomation",
        message: "Instagram Automation add-on is required to coach Instagram DM threads.",
      });
    }

    const review = await analyzeConversationForCoaching({
      tenantModels: req.tenantModels,
      organizationId,
      sourceType,
      leadId,
      recordingId,
      contactId,
      playbookId,
    });

    return res.json({ success: true, review });
  } catch (error) {
    const status = error.statusCode || 500;
    console.error("[coachingController.analyzeConversation]", error);
    return res.status(status).json({
      success: false,
      message: error.message || "Failed to analyze conversation for coaching.",
    });
  }
}

export async function listReviews(req, res) {
  try {
    const organizationId = resolveOrgId(req);
    const {
      startDate,
      endDate,
      salespersonId,
      sourceType,
      leadId,
      reviewStatus,
      missedCriterion,
      maxScore,
      page = 1,
      limit = 20,
    } = req.query || {};

    const scopedSalespersonId = isSalesRepUser(req.user)
      ? resolveUserId(req.user)
      : salespersonId;

    const result = await getCoachingQueue({
      tenantModels: req.tenantModels,
      organizationId,
      filters: {
        startDate,
        endDate,
        salespersonId: scopedSalespersonId,
        sourceType,
        leadId,
        reviewStatus,
        missedCriterion,
        maxScore,
      },
      page,
      limit,
    });

    return res.json({ success: true, ...result });
  } catch (error) {
    console.error("[coachingController.listReviews]", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to load coaching reviews." });
  }
}

export async function getReviewById(req, res) {
  try {
    const organizationId = resolveOrgId(req);
    const review = await req.tenantModels.CoachingReview.findOne({
      _id: req.params.id,
      organizationId,
    }).lean();

    if (!review) {
      return res.status(404).json({ success: false, message: "Coaching review not found." });
    }
    if (isSalesRepUser(req.user) && String(review.salespersonId || "") !== String(resolveUserId(req.user) || "")) {
      return res.status(403).json({ success: false, message: "You can only view your own coaching reviews." });
    }
    return res.json({ success: true, review: { ...review, id: String(review._id) } });
  } catch (error) {
    console.error("[coachingController.getReviewById]", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to load coaching review." });
  }
}

export async function updateReviewFeedback(req, res) {
  try {
    const organizationId = resolveOrgId(req);
    const { status, note = "" } = req.body || {};

    if (isSalesRepUser(req.user)) {
      if (status !== "acknowledged") {
        return res.status(403).json({
          success: false,
          message: "Sales reps can only acknowledge coaching feedback on their own reviews.",
        });
      }
      const ownReview = await req.tenantModels.CoachingReview.findOne({
        _id: req.params.id,
        organizationId,
      });
      if (!ownReview) {
        return res.status(404).json({ success: false, message: "Coaching review not found." });
      }
      if (String(ownReview.salespersonId || "") !== String(resolveUserId(req.user) || "")) {
        return res.status(403).json({ success: false, message: "You can only acknowledge your own coaching reviews." });
      }
      ownReview.managerFeedback.status = "acknowledged";
      await ownReview.save();
      return res.json({ success: true, review: ownReview });
    }

    const allowed = ["unreviewed", "needs_coaching", "good_example", "acknowledged"];
    if (!allowed.includes(status)) {
      return res.status(400).json({ success: false, message: "Invalid feedback status." });
    }

    const updated = await req.tenantModels.CoachingReview.findOneAndUpdate(
      { _id: req.params.id, organizationId },
      {
        $set: {
          "managerFeedback.status": status,
          "managerFeedback.note": String(note || "").trim(),
          "managerFeedback.reviewedBy": req.user?._id || req.user?.id || null,
          "managerFeedback.reviewedByName": req.user?.name || "Manager",
          "managerFeedback.reviewedAt": new Date(),
        },
      },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ success: false, message: "Coaching review not found." });
    }
    return res.json({ success: true, review: updated });
  } catch (error) {
    console.error("[coachingController.updateReviewFeedback]", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to save manager feedback." });
  }
}

export async function getTeamOverview(req, res) {
  try {
    const organizationId = resolveOrgId(req);
    const { startDate, endDate, salespersonId, sourceType } = req.query || {};
    const capabilities = await getCoachingCapabilities({ org: req.organization, req });

    const scopedSalespersonId = isSalesRepUser(req.user)
      ? resolveUserId(req.user)
      : salespersonId;

    const overview = await getTeamCoachingOverview({
      tenantModels: req.tenantModels,
      organizationId,
      startDate,
      endDate,
      salespersonId: scopedSalespersonId,
      sourceType,
      assignedRecordingUserIds: capabilities.calls.assignedUserIds,
    });

    return res.json({ success: true, capabilities, overview });
  } catch (error) {
    console.error("[coachingController.getTeamOverview]", error);
    return res.status(500).json({ success: false, message: error.message || "Failed to load team coaching overview." });
  }
}

export async function suggestReply(req, res) {
  try {
    const organizationId = resolveOrgId(req);
    const { sourceType = "whatsapp_thread", leadId, contactId, goal = "" } = req.body || {};

    if (sourceType === "instagram_thread" && !isAddonActive(req.organization, "instagramAutomation")) {
      return res.status(403).json({
        success: false,
        addonRequired: "instagramAutomation",
        message: "Instagram Automation add-on is required to suggest Instagram replies.",
      });
    }

    const result = await generateNextReplySuggestion({
      tenantModels: req.tenantModels,
      organizationId,
      sourceType,
      leadId,
      contactId,
      goal,
    });

    return res.json({ success: true, ...result });
  } catch (error) {
    const status = error.statusCode || 500;
    console.error("[coachingController.suggestReply]", error);
    return res.status(status).json({
      success: false,
      message: error.message || "Failed to generate reply suggestion.",
    });
  }
}
