import { z } from "zod";
import { resolveOrgConfig } from "../utils/orgConfig.js";
import { GoogleGenAI } from "@google/genai";
import { QdrantClient } from "@qdrant/js-client-rest";
import { QdrantVectorStore } from "@langchain/qdrant";
import { GoogleGenerativeAIEmbeddings } from "@langchain/google-genai";
import { getOrgCollectionName } from "./knowledgeService.js";
import { retrieveSalesCoachMaterialContext } from "./salesCoachMaterialService.js";
import {
  DEFAULT_PASSING_SCORE,
  OBJECTION_TAGS,
  PERSONALITY_OPTIONS,
  LEVEL_CONFIGS,
  CALL_VARIATIONS,
  getLevelConfig,
  buildEvaluationPrompt,
  buildFiveDayInsightPrompt,
} from "../ai/salesCoach/salesCoachPrompts.js";

const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;

const evaluationZodSchema = z.object({
  overallScore: z.number().min(0).max(100),
  scores: z.object({
    communication: z.number().min(0).max(100),
    productExplanation: z.number().min(0).max(100),
    objectionHandling: z.number().min(0).max(100),
    closing: z.number().min(0).max(100),
  }),
  summary: z.string().default(""),
  strengths: z.array(z.string()).default([]),
  mistakes: z
    .array(
      z.object({
        category: z
          .enum(["communication", "product_explanation", "objection_handling", "closing"])
          .default("communication"),
        severity: z.enum(["low", "medium", "high"]).default("medium"),
        repSaid: z.string().default(""),
        issue: z.string().default(""),
        betterResponse: z.string().default(""),
      })
    )
    .default([]),
  objectionsBreakdown: z
    .array(
      z.object({
        objection: z.string().default(""),
        handledWell: z.boolean().default(false),
        feedback: z.string().default(""),
      })
    )
    .default([]),
  actionableTips: z.array(z.string()).default([]),
  leadOutcome: z
    .enum(["won_next_step", "callback_scheduled", "undecided", "lost"])
    .default("undecided"),
});

const fiveDayInsightZodSchema = z.object({
  summary: z.string().default(""),
  topWeaknesses: z
    .array(
      z.object({
        area: z.string().default(""),
        severity: z.enum(["low", "medium", "high"]).default("medium"),
        explanation: z.string().default(""),
        evidenceSnippet: z.string().default(""),
      })
    )
    .default([]),
  chatInsights: z
    .array(
      z.object({
        repSent: z.string().default(""),
        issue: z.string().default(""),
        betterReply: z.string().default(""),
        channel: z.string().default("whatsapp"),
      })
    )
    .default([]),
  recordingInsights: z
    .array(
      z.object({
        callSummarySnippet: z.string().default(""),
        issue: z.string().default(""),
        betterApproach: z.string().default(""),
      })
    )
    .default([]),
  recommendedLevel: z.number().int().min(1).max(3).default(1),
  recommendedPersona: z.string().default("Skeptical"),
  recommendedService: z.string().default(""),
  recommendedObjections: z.array(z.string()).default([]),
  suggestedScenarioBrief: z.string().default(""),
});

/**
 * Resolves the configured Gemini evaluation/analysis model strictly from env.
 * ZERO fallback models allowed per requirement.
 */
export const getRequiredCoachAnalysisModel = () => {
  const model = (process.env.GEMINI_CHAT_MODEL || "").trim();
  if (!model) {
    throw new Error(
      "GEMINI_CHAT_MODEL is not configured in environment. Sales Coach requires an explicit model with no fallback."
    );
  }
  return model;
};

/**
 * Strips markdown code fences if present and parses JSON safely.
 */
export const parseStrictJson = (rawText) => {
  const cleaned = String(rawText || "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned);
};

/**
 * Checks whether a sales rep has an active call recording seat on the organization.
 */
export const hasActiveRecordingSeat = (organization, userId, now = new Date()) => {
  if (!organization || !userId) return false;
  const uid = String(userId?._id || userId?.id || userId);
  const assignedIds = Array.isArray(organization.callRecordingUserIds)
    ? organization.callRecordingUserIds.map(String)
    : [];
  if (!assignedIds.includes(uid)) return false;

  const expiresAt = organization.callRecordingAssignmentExpiresAt;
  if (!expiresAt) return true;
  const expiresMs = new Date(expiresAt).getTime();
  return !Number.isNaN(expiresMs) && expiresMs > now.getTime();
};

/**
 * Retrieves Sales Coach training material excerpts FIRST (tenant MongoDB, zero Qdrant).
 * Falls back to organization Knowledge Base (Qdrant + structured services) when fewer
 * than `limit` material excerpts are found or no Sales Coach materials exist.
 */
export const retrieveOrgKbContext = async ({
  organization,
  query = "products services pricing features benefits",
  limit = 5,
  tenantModels = null,
  materialIds = [],
  serviceName = "",
}) => {
  const snippets = [];

  // 1. Check Sales Coach-specific materials first (tenant MongoDB only — zero Qdrant)
  if (tenantModels?.SalesCoachMaterialChunk) {
    try {
      const materialSnippets = await retrieveSalesCoachMaterialContext({
        tenantModels,
        query,
        materialIds,
        serviceName,
        limit,
      });
      for (const s of materialSnippets) {
        snippets.push(s);
      }
    } catch (err) {
      console.warn("[SalesCoach] Material context retrieval warning:", err.message);
    }
  }

  // If attached scenario materials already filled the context window, return immediately
  if (snippets.length >= limit) {
    return snippets.slice(0, limit);
  }

  // 2. Fallback to existing org Qdrant Knowledge Base (only when more context is needed)
  const remaining = limit - snippets.length;
  const qdrantUrl = process.env.CLUSTER_ENDPOINT;
  const qdrantApiKey = process.env.QDRANT_API_KEY;
  const geminiApiKey = process.env.GEMINI_API_KEY;

  if (qdrantUrl && qdrantApiKey && geminiApiKey && organization?._id && remaining > 0) {
    try {
      const client = new QdrantClient({ url: qdrantUrl, apiKey: qdrantApiKey });
      const collectionName = getOrgCollectionName(organization);
      const collectionsRes = await client.getCollections();
      const exists = (collectionsRes.collections || []).some((c) => c.name === collectionName);

      if (exists) {
        const embeddings = new GoogleGenerativeAIEmbeddings({
          apiKey: geminiApiKey,
          model: "gemini-embedding-2",
        });
        const store = new QdrantVectorStore(embeddings, { client, collectionName });
        const docs = await store.similaritySearch(query, remaining);
        for (const doc of docs) {
          if (doc?.pageContent?.trim()) {
            snippets.push({
              source: doc.metadata?.docName || "Organization Knowledge Base",
              content: doc.pageContent.trim().slice(0, 700),
            });
          }
        }
      }
    } catch (err) {
      console.warn("[SalesCoach] Qdrant KB retrieval warning:", err.message);
    }
  }

  if (snippets.length === 0) {
    const desc = organization?.aiSettings?.businessDescription;
    if (desc) {
      snippets.push({
        source: "Organization Profile",
        content: String(desc).trim().slice(0, 700),
      });
    }
    const activeServices = (organization?.aiSettings?.services || []).filter(
      (s) => s?.isActive !== false && s?.name
    );
    for (const s of activeServices.slice(0, 4)) {
      snippets.push({
        source: `Service: ${s.name}`,
        content: `${s.name} — ${s.description || "Core organization offering."}`,
      });
    }
  }

  return snippets;
};

/**
 * Returns metadata needed by the Sales Coach hub UI.
 */
export const getCoachMeta = (organization) => {
  const services = (organization?.aiSettings?.services || [])
    .filter((s) => s?.isActive !== false && s?.name)
    .map((s) => ({
      name: s.name,
      category: s.category || "General",
      description: s.description || "",
    }));

  const knowledgeDocsCount = Array.isArray(organization?.aiSettings?.knowledgeDocs)
    ? organization.aiSettings.knowledgeDocs.filter((d) => d?.status === "indexed").length
    : 0;

  return {
    levels: LEVEL_CONFIGS,
    personalities: PERSONALITY_OPTIONS,
    objectionTags: OBJECTION_TAGS,
    services,
    knowledgeDocsCount,
    defaultPassingScore: DEFAULT_PASSING_SCORE,
    language: "en-IN",
    mode: "voice",
  };
};

/**
 * Creates a new voice-only SalesCoachSession and transitions any linked
 * assignment / 5-day insight to "in_progress".
 */
export const createCoachSession = async ({
  tenantModels,
  organization,
  user,
  payload = {},
}) => {
  const { SalesCoachSession, SalesCoachAssignment, SalesCoachInsight } = tenantModels;
  const userId = user?._id || user?.id;
  const userName = user?.name || "Sales Executive";

  let assignment = null;
  if (payload.assignmentId && SalesCoachAssignment) {
    assignment = await SalesCoachAssignment.findOne({
      _id: payload.assignmentId,
      assignedTo: userId,
    });
  }

  let insight = null;
  const resolvedInsightId = payload.insightId || assignment?.insightId || null;
  if (resolvedInsightId && SalesCoachInsight) {
    insight = await SalesCoachInsight.findOne({
      _id: resolvedInsightId,
      userId,
    });
  }

  const level = Math.min(3, Math.max(1, Number(assignment?.level || payload.level || 1)));
  const levelConfig = getLevelConfig(level);
  const persona = String(assignment?.persona || payload.persona || "auto").trim() || "auto";
  const targetService = String(assignment?.targetService || payload.targetService || "").trim();
  const objectionFocus = Array.isArray(assignment?.objectionFocus) && assignment.objectionFocus.length > 0
    ? assignment.objectionFocus
    : Array.isArray(payload.objectionFocus)
      ? payload.objectionFocus
      : [];
  const materialIds = Array.isArray(assignment?.materialIds) && assignment.materialIds.length > 0
    ? assignment.materialIds
    : Array.isArray(payload.materialIds)
      ? payload.materialIds
      : [];
  const customScenarioBrief = String(
    assignment?.description || payload.customScenarioBrief || insight?.suggestedScenarioBrief || ""
  ).trim();
  const voiceName = String(payload.voiceName || "Aoede").trim() || "Aoede";

  const hiddenFocusAreas = insight?.topWeaknesses
    ? insight.topWeaknesses.map((w) => `${w.area}: ${w.explanation}`).filter(Boolean).slice(0, 3)
    : [];

  const kbQuery = [targetService, customScenarioBrief, ...objectionFocus].filter(Boolean).join(" ") || "services pricing features";
  const kbSnippets = await retrieveOrgKbContext({
    organization,
    query: kbQuery,
    limit: 5,
    tenantModels,
    materialIds,
    serviceName: targetService,
  });
  const previousCallCount = await SalesCoachSession.countDocuments({ userId });

  const session = await SalesCoachSession.create({
    userId,
    userName,
    assignmentId: assignment?._id || null,
    insightId: insight?._id || null,
    level,
    persona: persona === "auto" ? levelConfig.defaultPersona : persona,
    targetService,
    objectionFocus,
    materialIds,
    customScenarioBrief,
    callVariationIndex: previousCallCount % CALL_VARIATIONS.length,
    hiddenFocusAreas,
    voiceName,
    language: "en-IN",
    status: "in_progress",
    startedAt: new Date(),
    kbContextUsed: kbSnippets.map((s) => `${s.source}: ${s.content.slice(0, 140)}`),
    transcript: [],
  });

  if (assignment && assignment.status === "pending") {
    assignment.status = "in_progress";
    await assignment.save();
  }
  if (insight && insight.status !== "completed") {
    insight.status = "in_progress";
    if (!insight.viewedAt) insight.viewedAt = new Date();
    await insight.save();
  }

  return session;
};

/**
 * Invokes the configured GEMINI_CHAT_MODEL (strictly no fallback) to produce raw text.
 */
const invokeCoachAnalysisModel = async ({ prompt, aiClient = null }) => {
  const modelName = getRequiredCoachAnalysisModel();
  const apiKey = process.env.GEMINI_API_KEY;
  if (!aiClient && !apiKey) {
    throw new Error("GEMINI_API_KEY is not configured in environment.");
  }
  const client = aiClient || new GoogleGenAI({ apiKey });
  const response = await client.models.generateContent({
    model: modelName,
    contents: prompt,
    config: {
      responseMimeType: "application/json",
      temperature: 0.3,
    },
  });
  return response?.text || response?.candidates?.[0]?.content?.parts?.[0]?.text || "";
};

/**
 * Evaluates a completed voice call session using GEMINI_CHAT_MODEL (no fallback, no wallet deduction),
 * saves the evaluation, and updates linked assignment & 5-day insight status.
 */
export const evaluateCoachSession = async ({
  tenantModels,
  organization,
  sessionId,
  transcriptOverride = null,
  durationSecondsOverride = null,
  aiClient = null,
  io = null,
}) => {
  const { SalesCoachSession, SalesCoachAssignment, SalesCoachInsight, Notification } = tenantModels;
  const session = await SalesCoachSession.findById(sessionId);
  if (!session) {
    throw new Error("Sales Coach session not found.");
  }

  if (Array.isArray(transcriptOverride) && transcriptOverride.length > 0) {
    session.transcript = transcriptOverride
      .filter((t) => t && (t.role === "user" || t.role === "assistant") && String(t.text || "").trim())
      .map((t) => ({
        role: t.role,
        text: String(t.text).trim(),
        timestamp: t.timestamp ? new Date(t.timestamp) : new Date(),
      }));
  }

  if (typeof durationSecondsOverride === "number" && durationSecondsOverride >= 0) {
    session.durationSeconds = Math.round(durationSecondsOverride);
  } else if (!session.durationSeconds && session.startedAt) {
    session.durationSeconds = Math.max(0, Math.round((Date.now() - new Date(session.startedAt).getTime()) / 1000));
  }

  session.endedAt = new Date();

  const kbSnippets = await retrieveOrgKbContext({
    organization,
    query: session.targetService || "services pricing features",
    limit: 5,
    tenantModels,
    materialIds: session.materialIds || [],
    serviceName: session.targetService || "",
  });

  if (!session.transcript || session.transcript.length === 0) {
    session.status = "abandoned";
    session.evaluationError = "No spoken conversation was recorded for evaluation.";
    await session.save();
    return session;
  }

  const prompt = buildEvaluationPrompt({ organization, session, kbContext: kbSnippets });
  let validated;
  try {
    const raw = await invokeCoachAnalysisModel({ prompt, aiClient });
    const parsed = parseStrictJson(raw);
    validated = evaluationZodSchema.parse(parsed);
  } catch (err) {
    session.status = "evaluation_failed";
    session.evaluationError = err.message || "Failed to evaluate conversation.";
    await session.save();
    throw err;
  }

  session.evaluation = {
    ...validated,
    overallScore: Math.round(validated.overallScore),
    scores: {
      communication: Math.round(validated.scores.communication),
      productExplanation: Math.round(validated.scores.productExplanation),
      objectionHandling: Math.round(validated.scores.objectionHandling),
      closing: Math.round(validated.scores.closing),
    },
    evaluatedAt: new Date(),
  };
  session.status = "completed";
  session.evaluationError = "";
  await session.save();

  // Update linked assignment if present
  if (session.assignmentId && SalesCoachAssignment) {
    const assignment = await SalesCoachAssignment.findById(session.assignmentId);
    if (assignment) {
      const score = session.evaluation.overallScore;
      const passed = score >= (assignment.minimumPassingScore ?? DEFAULT_PASSING_SCORE);
      assignment.status = "completed";
      assignment.passed = passed;
      assignment.completedSessionId = session._id;
      assignment.completedScore = score;
      assignment.completedAt = new Date();
      await assignment.save();

      // Notify manager if it was a manager-assigned drill
      if (assignment.assignedBy && Notification) {
        try {
          const notif = await Notification.create({
            userId: assignment.assignedBy,
            type: "sales_coach",
            title: `Coaching Drill Completed: ${session.userName}`,
            message: `${session.userName} completed "${assignment.title}" with score ${score}/100 (${passed ? "Passed" : "Needs Retry"}).`,
            read: false,
          });
          if (io) {
            io.to(`user_${String(assignment.assignedBy)}`).emit("notification", notif);
          }
        } catch (nErr) {
          console.warn("[SalesCoach] Manager notification warning:", nErr.message);
        }
      }
    }
  }

  // Update linked 5-day insight ONLY once the linked drill has been evaluated
  if (session.insightId && SalesCoachInsight) {
    const insight = await SalesCoachInsight.findById(session.insightId);
    if (insight && insight.status !== "completed") {
      insight.status = "completed";
      insight.completedAt = new Date();
      insight.completedSessionId = session._id;
      await insight.save();
    }
  }

  return session;
};

/**
 * Collects the latest 5 days of human chats (aiGenerated: false) and, ONLY when
 * the rep has an active call recording seat, recent call recording summaries.
 */
export const collectLastFiveDaysData = async ({
  tenantModels,
  organization,
  user,
  now = new Date(),
}) => {
  const { Conversation, Message, Lead, CallRecord } = tenantModels;
  const userId = user?._id || user?.id;
  const windowEnd = now;
  const windowStart = new Date(now.getTime() - FIVE_DAYS_MS);
  const recordingSeatActive = hasActiveRecordingSeat(organization, userId, now);

  let leadIds = [];
  if (Lead) {
    const repLeads = await Lead.find({
      $or: [{ assignedTo: userId }, { assignedTo: String(userId) }],
    })
      .select("_id")
      .lean();
    leadIds = repLeads.map((l) => l._id);
  }

  const chatQuery = leadIds.length > 0
    ? {
        lastMessageTime: { $gte: windowStart, $lte: windowEnd },
        leadId: { $in: leadIds },
      }
    : null;

  const chatConversations = chatQuery && Conversation
    ? await Conversation.find(chatQuery)
        .select("channel chatSummary lastMessage lastMessageTime leadId")
        .sort({ lastMessageTime: -1 })
        .limit(15)
        .lean()
    : [];

  let humanMessages = [];
  if (Message) {
    const msgFilter = {
      timestamp: { $gte: windowStart, $lte: windowEnd },
      aiGenerated: { $ne: true },
      $or: [
        { salesRepId: userId },
        ...(leadIds.length > 0 ? [{ leadId: { $in: leadIds } }] : []),
      ],
    };
    humanMessages = await Message.find(msgFilter)
      .select("direction text timestamp leadId")
      .sort({ timestamp: -1 })
      .limit(50)
      .lean();
  }

  let recordings = [];
  if (recordingSeatActive && CallRecord) {
    const rawRecs = await CallRecord.find({
      salespersonId: { $in: [userId, String(userId)] },
      calledAt: { $gte: windowStart, $lte: windowEnd },
      recordingUrl: { $type: "string", $ne: "" },
    })
      .select("duration calledAt leadId metadata recordingName")
      .sort({ calledAt: -1 })
      .limit(15)
      .lean();

    recordings = rawRecs.map((r) => ({
      duration: r.duration || 0,
      calledAt: r.calledAt,
      summary:
        r.metadata?.aiSummary ||
        r.metadata?.summary ||
        r.metadata?.transcript ||
        r.recordingName ||
        "Recorded call completed.",
    }));
  }

  return {
    windowStart,
    windowEnd,
    recordingSeatActive,
    chatConversations,
    humanMessages,
    recordings,
  };
};

/**
 * Generates a 5-day SalesCoachInsight + auto-creates a linked SalesCoachAssignment
 * that stays pinned in the rep's panel until they view it AND complete the voice call.
 */
export const generateFiveDayInsightForRep = async ({
  tenantModels,
  organization,
  user,
  aiClient = null,
  io = null,
  now = new Date(),
}) => {
  const { SalesCoachInsight, SalesCoachAssignment, Notification } = tenantModels;
  const userId = user?._id || user?.id;
  const userName = user?.name || "Sales Executive";

  // Never silently overwrite an existing uncompleted insight
  const existingOpen = await SalesCoachInsight.findOne({
    userId,
    status: { $ne: "completed" },
  }).lean();
  if (existingOpen) {
    return { skipped: true, reason: "open_insight_exists", insight: existingOpen };
  }

  const data = await collectLastFiveDaysData({ tenantModels, organization, user, now });
  const hasAnyData =
    data.humanMessages.length > 0 ||
    data.chatConversations.length > 0 ||
    data.recordings.length > 0;

  if (!hasAnyData) {
    return { skipped: true, reason: "no_recent_data" };
  }

  const prompt = buildFiveDayInsightPrompt({
    organization,
    repName: userName,
    chatConversations: data.chatConversations,
    humanMessages: data.humanMessages,
    recordings: data.recordings,
    recordingSeatActive: data.recordingSeatActive,
  });

  const raw = await invokeCoachAnalysisModel({ prompt, aiClient });
  const parsed = parseStrictJson(raw);
  const validated = fiveDayInsightZodSchema.parse(parsed);

  const validPersona = PERSONALITY_OPTIONS.includes(validated.recommendedPersona)
    ? validated.recommendedPersona
    : "Skeptical";
  const validObjections = (validated.recommendedObjections || []).filter((o) =>
    OBJECTION_TAGS.some((t) => t.id === o)
  );

  const insight = await SalesCoachInsight.create({
    userId,
    userName,
    windowStart: data.windowStart,
    windowEnd: data.windowEnd,
    sourcesSummary: {
      chatConversationsCount: data.chatConversations.length,
      humanMessagesCount: data.humanMessages.length,
      recordingSeatActive: data.recordingSeatActive,
      recordingsCount: data.recordings.length,
    },
    summary: validated.summary,
    topWeaknesses: validated.topWeaknesses,
    chatInsights: validated.chatInsights,
    recordingInsights: data.recordingSeatActive ? validated.recordingInsights : [],
    recommendedLevel: validated.recommendedLevel,
    recommendedPersona: validPersona,
    recommendedService: validated.recommendedService,
    recommendedObjections: validObjections,
    suggestedScenarioBrief: validated.suggestedScenarioBrief,
    status: "pending_review",
  });

  const topArea = validated.topWeaknesses?.[0]?.area || "Sales Conversation Skills";
  const assignment = await SalesCoachAssignment.create({
    title: `5-Day Focus Drill: ${topArea}`,
    description:
      validated.suggestedScenarioBrief ||
      `Auto-assigned from your latest 5 days of customer conversations to strengthen ${topArea}.`,
    source: "auto_5day_insight",
    insightId: insight._id,
    assignedBy: null,
    assignedByName: "AI Sales Coach (5-Day Review)",
    assignedTo: userId,
    assignedToName: userName,
    level: validated.recommendedLevel,
    persona: validPersona,
    targetService: validated.recommendedService,
    objectionFocus: validObjections,
    dueDate: new Date(now.getTime() + (resolveOrgConfig(organization).salesCoach.insightCadenceDays || 5) * 24 * 60 * 60 * 1000),
    minimumPassingScore: resolveOrgConfig(organization).salesCoach.passingScore || DEFAULT_PASSING_SCORE,
    status: "pending",
  });

  insight.assignmentId = assignment._id;
  await insight.save();

  if (Notification) {
    try {
      const notif = await Notification.create({
        userId,
        type: "sales_coach",
        title: "New 5-Day Sales Coach Insight Ready",
        message: `Your latest 5-day coaching review found focus areas in ${topArea}. Review it and complete your Level ${validated.recommendedLevel} voice drill.`,
        read: false,
      });
      if (io) {
        io.to(`user_${String(userId)}`).emit("notification", notif);
      }
    } catch (nErr) {
      console.warn("[SalesCoach] Rep insight notification warning:", nErr.message);
    }
  }

  return { skipped: false, insight, assignment };
};

/**
 * Computes personal progress & improvement delta for a single sales rep.
 */
export const getRepProgress = async ({ tenantModels, userId, startDate = null, endDate = null }) => {
  const { SalesCoachSession, SalesCoachAssignment } = tenantModels;
  const sessionFilter = {
    userId,
    status: "completed",
    evaluation: { $ne: null },
  };
  if (startDate || endDate) {
    sessionFilter.createdAt = {};
    if (startDate) {
      const start = new Date(String(startDate));
      if (!Number.isNaN(start.getTime())) {
        start.setHours(0, 0, 0, 0);
        sessionFilter.createdAt.$gte = start;
      }
    }
    if (endDate) {
      const end = new Date(String(endDate));
      if (!Number.isNaN(end.getTime())) {
        end.setHours(23, 59, 59, 999);
        sessionFilter.createdAt.$lte = end;
      }
    }
    if (Object.keys(sessionFilter.createdAt).length === 0) {
      delete sessionFilter.createdAt;
    }
  }
  const sessions = await SalesCoachSession.find(sessionFilter)
    .sort({ createdAt: 1 })
    .lean();

  const totalSessions = sessions.length;
  const scores = sessions.map((s) => s.evaluation?.overallScore || 0);
  const avgScore = totalSessions > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / totalSessions) : 0;
  const bestScore = totalSessions > 0 ? Math.max(...scores) : 0;

  let improvementDelta = 0;
  if (totalSessions >= 2) {
    const mid = Math.floor(totalSessions / 2);
    const firstHalf = scores.slice(0, mid);
    const secondHalf = scores.slice(mid);
    const firstAvg = firstHalf.reduce((a, b) => a + b, 0) / firstHalf.length;
    const secondAvg = secondHalf.reduce((a, b) => a + b, 0) / secondHalf.length;
    improvementDelta = Math.round(secondAvg - firstAvg);
  }

  const skillTotals = { communication: 0, productExplanation: 0, objectionHandling: 0, closing: 0 };
  for (const s of sessions) {
    skillTotals.communication += s.evaluation?.scores?.communication || 0;
    skillTotals.productExplanation += s.evaluation?.scores?.productExplanation || 0;
    skillTotals.objectionHandling += s.evaluation?.scores?.objectionHandling || 0;
    skillTotals.closing += s.evaluation?.scores?.closing || 0;
  }

  const skillAverages = totalSessions > 0
    ? {
        communication: Math.round(skillTotals.communication / totalSessions),
        productExplanation: Math.round(skillTotals.productExplanation / totalSessions),
        objectionHandling: Math.round(skillTotals.objectionHandling / totalSessions),
        closing: Math.round(skillTotals.closing / totalSessions),
      }
    : skillTotals;

  const levelBest = { 1: 0, 2: 0, 3: 0 };
  for (const s of sessions) {
    const lvl = s.level;
    const sc = s.evaluation?.overallScore || 0;
    if (lvl >= 1 && lvl <= 3 && sc > levelBest[lvl]) {
      levelBest[lvl] = sc;
    }
  }

  const trend = sessions.slice(-15).map((s) => ({
    date: new Date(s.createdAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }),
    score: s.evaluation?.overallScore || 0,
    level: s.level,
  }));

  const pendingAssignments = SalesCoachAssignment
    ? await SalesCoachAssignment.countDocuments({
        assignedTo: userId,
        status: { $in: ["pending", "in_progress"] },
      })
    : 0;

  return {
    totalSessions,
    avgScore,
    bestScore,
    improvementDelta,
    skillAverages,
    levelBest,
    masteredLevels: [1, 2, 3].filter((lvl) => levelBest[lvl] >= DEFAULT_PASSING_SCORE),
    pendingAssignments,
    trend,
  };
};

/**
 * Computes team-wide coaching dashboard metrics for managers/owners/super admins.
 */
export const getCoachingDashboardMetrics = async ({ tenantModels, filters = {} }) => {
  const { SalesCoachSession, SalesCoachAssignment, SalesCoachInsight, User } = tenantModels;
  const query = { status: "completed", evaluation: { $ne: null } };

  if (filters.level && [1, 2, 3].includes(Number(filters.level))) {
    query.level = Number(filters.level);
  }
  if (filters.days && Number(filters.days) > 0) {
    query.createdAt = { $gte: new Date(Date.now() - Number(filters.days) * 24 * 60 * 60 * 1000) };
  }
  if (filters.userId && String(filters.userId).trim()) {
    query.userId = filters.userId;
  }

  const sessions = await SalesCoachSession.find(query).sort({ createdAt: 1 }).lean();
  const totalSessions = sessions.length;

  const avgTeamScore = totalSessions > 0
    ? Math.round(sessions.reduce((sum, s) => sum + (s.evaluation?.overallScore || 0), 0) / totalSessions)
    : 0;

  let teamImprovementDelta = 0;
  if (totalSessions >= 2) {
    const mid = Math.floor(totalSessions / 2);
    const firstAvg = sessions.slice(0, mid).reduce((sum, s) => sum + (s.evaluation?.overallScore || 0), 0) / mid;
    const secondAvg = sessions.slice(mid).reduce((sum, s) => sum + (s.evaluation?.overallScore || 0), 0) / (totalSessions - mid);
    teamImprovementDelta = Math.round(secondAvg - firstAvg);
  }

  const skillTotals = { communication: 0, productExplanation: 0, objectionHandling: 0, closing: 0 };
  const levelDistribution = { 1: 0, 2: 0, 3: 0 };
  const repMap = new Map();
  const dailyMap = new Map();

  for (const s of sessions) {
    const score = s.evaluation?.overallScore || 0;
    skillTotals.communication += s.evaluation?.scores?.communication || 0;
    skillTotals.productExplanation += s.evaluation?.scores?.productExplanation || 0;
    skillTotals.objectionHandling += s.evaluation?.scores?.objectionHandling || 0;
    skillTotals.closing += s.evaluation?.scores?.closing || 0;
    if (levelDistribution[s.level] !== undefined) levelDistribution[s.level]++;

    const uid = String(s.userId);
    if (!repMap.has(uid)) {
      repMap.set(uid, {
        userId: uid,
        userName: s.userName || "Sales Executive",
        scores: [],
        lastPracticedAt: s.createdAt,
        bestScore: 0,
      });
    }
    const entry = repMap.get(uid);
    entry.scores.push(score);
    if (score > entry.bestScore) entry.bestScore = score;
    if (new Date(s.createdAt) > new Date(entry.lastPracticedAt)) {
      entry.lastPracticedAt = s.createdAt;
    }

    const dayKey = new Date(s.createdAt).toISOString().slice(0, 10);
    if (!dailyMap.has(dayKey)) dailyMap.set(dayKey, []);
    dailyMap.get(dayKey).push(score);
  }

  const skillAverages = totalSessions > 0
    ? {
        communication: Math.round(skillTotals.communication / totalSessions),
        productExplanation: Math.round(skillTotals.productExplanation / totalSessions),
        objectionHandling: Math.round(skillTotals.objectionHandling / totalSessions),
        closing: Math.round(skillTotals.closing / totalSessions),
      }
    : skillTotals;

  const latestInsights = SalesCoachInsight
    ? await SalesCoachInsight.find().sort({ createdAt: -1 }).lean()
    : [];
  const insightByUser = new Map();
  for (const ins of latestInsights) {
    const uid = String(ins.userId);
    if (!insightByUser.has(uid)) insightByUser.set(uid, ins);
  }

  const allReps = User
    ? await User.find({ status: "active" }).select("_id name role email").lean()
    : [];
  for (const r of allReps) {
    const uid = String(r._id);
    if (!repMap.has(uid) && String(r.role || "").toLowerCase() === "sales person") {
      repMap.set(uid, {
        userId: uid,
        userName: r.name || r.email || "Sales Executive",
        scores: [],
        lastPracticedAt: null,
        bestScore: 0,
      });
    }
  }

  const leaderboard = Array.from(repMap.values())
    .map((entry) => {
      const count = entry.scores.length;
      const avg = count > 0 ? Math.round(entry.scores.reduce((a, b) => a + b, 0) / count) : 0;
      const latest = count > 0 ? entry.scores[count - 1] : 0;
      let delta = 0;
      if (count >= 2) {
        const mid = Math.floor(count / 2);
        const fAvg = entry.scores.slice(0, mid).reduce((a, b) => a + b, 0) / mid;
        const sAvg = entry.scores.slice(mid).reduce((a, b) => a + b, 0) / (count - mid);
        delta = Math.round(sAvg - fAvg);
      }
      const insight = insightByUser.get(entry.userId);
      return {
        userId: entry.userId,
        userName: entry.userName,
        totalSessions: count,
        avgScore: avg,
        latestScore: latest,
        bestScore: entry.bestScore,
        improvementDelta: delta,
        lastPracticedAt: entry.lastPracticedAt,
        latestFocusArea: insight?.topWeaknesses?.[0]?.area || null,
        latestInsightStatus: insight?.status || null,
        recommendedLevel: insight?.recommendedLevel || null,
        recommendedObjections: insight?.recommendedObjections || [],
      };
    })
    .sort((a, b) => b.avgScore - a.avgScore || b.totalSessions - a.totalSessions);

  const trend = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dateKey, arr]) => ({
      date: new Date(dateKey).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }),
      avgScore: Math.round(arr.reduce((x, y) => x + y, 0) / arr.length),
      sessions: arr.length,
    }));

  const assignmentFilter = filters.userId && String(filters.userId).trim()
    ? { assignedTo: filters.userId }
    : {};
  const pendingAssignments = SalesCoachAssignment
    ? await SalesCoachAssignment.countDocuments({ ...assignmentFilter, status: { $in: ["pending", "in_progress"] } })
    : 0;
  const completedAssignments = SalesCoachAssignment
    ? await SalesCoachAssignment.countDocuments({ ...assignmentFilter, status: "completed" })
    : 0;

  // Always return full list of active sales reps so dropdown filters never lose options
  const reps = allReps
    .filter((r) => String(r.role || "").toLowerCase() === "sales person")
    .map((r) => ({
      userId: String(r._id),
      userName: r.name || r.email || "Sales Executive",
    }));

  return {
    summary: {
      totalSessions,
      avgTeamScore,
      teamImprovementDelta,
      activeReps: leaderboard.filter((r) => r.totalSessions > 0).length,
      pendingAssignments,
      completedAssignments,
    },
    skillAverages,
    levelDistribution: [
      { level: "Level 1", count: levelDistribution[1] },
      { level: "Level 2", count: levelDistribution[2] },
      { level: "Level 3", count: levelDistribution[3] },
    ],
    trend,
    leaderboard,
    reps,
  };
};
