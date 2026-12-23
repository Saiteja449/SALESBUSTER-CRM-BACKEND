import { z } from "zod";
import { invokeOpenRouterJson } from "../ai/openrouterService.js";
import {
  checkWalletBalance,
  deductAiWalletUsage,
  extractTokenUsage,
  estimateTokensFromText,
} from "../aiWalletService.js";
import {
  DEFAULT_SALES_PLAYBOOK,
  calculateWeightedScore,
  scoreToRatingLabel,
} from "./defaultPlaybook.js";

const criterionResultZod = z.object({
  key: z.string(),
  status: z.enum(["hit", "partial", "missed", "not_applicable"]),
  score: z.number().min(0).max(100),
  evidenceQuote: z.string().optional().default(""),
  feedback: z.string().optional().default(""),
  suggestedQuestion: z.string().optional().default(""),
});

const missedOpportunityZod = z.object({
  category: z.string().optional().default("general"),
  severity: z.enum(["high", "medium", "low"]).optional().default("medium"),
  title: z.string(),
  explanation: z.string().optional().default(""),
  suggestedFollowUp: z.string().optional().default(""),
});

const nextBestActionZod = z.object({
  channel: z.enum(["whatsapp", "instagram", "call", "sms"]).optional().default("whatsapp"),
  label: z.string().optional().default("Follow up"),
  draftMessage: z.string(),
  language: z.string().optional().default("en"),
});

export const coachingOutputSchema = z.object({
  detectedLanguage: z.string().optional().default("en"),
  summary: z.string().min(1),
  strengths: z.array(z.string()).optional().default([]),
  criteriaResults: z.array(criterionResultZod).min(1),
  missedOpportunities: z.array(missedOpportunityZod).optional().default([]),
  nextBestActions: z.array(nextBestActionZod).optional().default([]),
});

/**
 * Resolves active playbook for an organization (falls back to built-in default BANT rubric).
 */
export async function resolveActivePlaybook({ tenantModels, organizationId, playbookId = null, channel = "all" }) {
  const PlaybookModel = tenantModels?.CoachingPlaybook;
  if (PlaybookModel && organizationId) {
    if (playbookId) {
      const custom = await PlaybookModel.findOne({ _id: playbookId, organizationId, isActive: true }).lean();
      if (custom && Array.isArray(custom.criteria) && custom.criteria.length > 0) {
        return custom;
      }
    }
    const orgDefault = await PlaybookModel.findOne({
      organizationId,
      isActive: true,
      isDefault: true,
      channel: { $in: ["all", channel] },
    }).lean();
    if (orgDefault && Array.isArray(orgDefault.criteria) && orgDefault.criteria.length > 0) {
      return orgDefault;
    }
  }
  return { _id: null, ...DEFAULT_SALES_PLAYBOOK };
}

/**
 * Builds transcript text from a Lead's call recording.
 */
export function buildCallTranscript(lead, recordingId) {
  const recordings = Array.isArray(lead?.recordings) ? lead.recordings : [];
  const rec = recordings.find(
    (r) => String(r._id || r.id || "") === String(recordingId) ||
           (r.callEventId && String(r.callEventId) === String(recordingId))
  );
  if (!rec) {
    return { ok: false, error: "Call recording not found for this lead." };
  }
  const transcript = String(rec.transcription || "").trim();
  if (!transcript || transcript.toLowerCase().includes("could not be transcribed")) {
    return { ok: false, error: "Call recording does not have a usable transcription yet." };
  }
  return {
    ok: true,
    transcript,
    sourceId: String(rec._id || rec.callEventId || recordingId),
    contactName: lead?.name || lead?.phone || "Customer",
    salespersonId: rec.salespersonId || lead?.assignedTo || null,
    salespersonName: rec.salespersonName || "Unassigned",
    messageCount: transcript.split("\n").filter(Boolean).length,
    defaultChannel: "whatsapp",
  };
}

/**
 * Builds transcript text from recent WhatsApp messages for a lead.
 */
export function buildWhatsAppTranscript({ lead, messages = [] }) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, error: "No WhatsApp messages found for this lead." };
  }
  const sorted = [...messages].sort(
    (a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime()
  );
  const lines = [];
  let humanRepTurns = 0;

  for (const msg of sorted) {
    const text = String(msg.text || "").trim();
    if (!text) continue;
    let role = "Customer";
    if (msg.direction === "outgoing") {
      if (msg.aiGenerated || msg.source === "ai_agent") {
        role = "AI Bot";
      } else {
        role = "Sales Rep";
        humanRepTurns += 1;
      }
    }
    const ts = msg.timestamp ? new Date(msg.timestamp).toISOString().slice(0, 16).replace("T", " ") : "";
    lines.push(`${role}${ts ? ` [${ts}]` : ""}: ${text}`);
  }

  if (lines.length === 0) {
    return { ok: false, error: "No text content found in WhatsApp messages." };
  }
  if (humanRepTurns === 0) {
    return {
      ok: false,
      error: "No human sales rep reply found in this WhatsApp thread to coach yet.",
    };
  }

  const lastHumanMsg = [...sorted].reverse().find(
    (m) => m.direction === "outgoing" && !m.aiGenerated && m.salesRepId
  );

  return {
    ok: true,
    transcript: lines.join("\n"),
    sourceId: `wa:${String(lead?._id || lead?.id || "")}`,
    contactName: lead?.name || lead?.phone || "WhatsApp Contact",
    salespersonId: lastHumanMsg?.salesRepId || lead?.assignedTo || null,
    salespersonName: lastHumanMsg?.senderName || "Unassigned",
    messageCount: lines.length,
    defaultChannel: "whatsapp",
  };
}

/**
 * Builds transcript text from Instagram DM messages.
 * Bot/auto-DM turns are clearly labeled for context; only human agent turns are scored.
 */
export function buildInstagramTranscript({ contact, lead = null, messages = [] }) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ok: false, error: "No Instagram messages found for this contact." };
  }
  const sorted = [...messages].sort(
    (a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime()
  );
  const lines = [];
  let humanRepTurns = 0;

  for (const msg of sorted) {
    const text = String(msg.text || "").trim();
    if (!text) continue;
    let role = "Customer";
    if (msg.direction === "outgoing") {
      if (msg.senderType === "ai_bot") {
        role = "AI Bot";
      } else if (msg.senderType === "auto_dm") {
        role = "Auto DM";
      } else {
        role = "Sales Rep";
        humanRepTurns += 1;
      }
    }
    const ts = msg.timestamp ? new Date(msg.timestamp).toISOString().slice(0, 16).replace("T", " ") : "";
    lines.push(`${role}${ts ? ` [${ts}]` : ""}: ${text}`);
  }

  if (lines.length === 0) {
    return { ok: false, error: "No text content found in Instagram messages." };
  }
  if (humanRepTurns === 0) {
    return {
      ok: false,
      error: "No human rep reply found in this Instagram thread to coach yet (only automated/bot replies).",
    };
  }

  return {
    ok: true,
    transcript: lines.join("\n"),
    sourceId: `ig:${String(contact?._id || contact?.id || "")}`,
    contactName: contact?.name || contact?.username || lead?.name || "Instagram Contact",
    salespersonId: lead?.assignedTo || null,
    salespersonName: "Unassigned",
    messageCount: lines.length,
    defaultChannel: "instagram",
  };
}

function buildCoachingPrompt({ transcript, sourceType, playbook, contactName, defaultChannel }) {
  const criteriaBlock = playbook.criteria
    .map(
      (c, i) =>
        `${i + 1}. key="${c.key}" | label="${c.label}" | weight=${c.weight}\n` +
        `   Check: ${c.description}\n` +
        `   hit: ${c.scoringGuide?.hit || "Clearly satisfied with evidence."}\n` +
        `   partial: ${c.scoringGuide?.partial || "Attempted but incomplete."}\n` +
        `   missed: ${c.scoringGuide?.missed || "Not done."}`
    )
    .join("\n");

  const channelLabel =
    sourceType === "call_recording"
      ? "phone call transcript"
      : sourceType === "instagram_thread"
      ? "Instagram DM conversation"
      : "WhatsApp chat conversation";

  return `You are an expert B2B/SMB AI Sales Coach evaluating a ${channelLabel} with customer "${contactName}".

CRITICAL RULES:
1. Only evaluate based on EXACT evidence in the conversation. Never invent facts or requirements.
2. If the transcript contains "AI Bot:" or "Auto DM:" lines, treat them as CONTEXT ONLY — do NOT score them as the human "Sales Rep:" performance.
3. For every criterion below, output status ("hit" | "partial" | "missed" | "not_applicable"), score (0-100), an EXACT short evidenceQuote (empty string if missed), concise English feedback, and a suggestedQuestion if partial/missed.
4. Mark "objection_handling" as "not_applicable" ONLY if the customer raised zero objections/concerns.
5. LANGUAGE RULE (STRICT):
   - ALWAYS write summary, strengths, feedback, and missedOpportunities.explanation in ENGLISH.
   - Detect the dominant conversation language ("en", "hi", "te", or "mixed").
   - Write suggestedQuestion, suggestedFollowUp, and nextBestActions[].draftMessage in the SAME language style as the conversation (use Roman transliteration for Hindi/Telugu/mixed so reps can paste directly into WhatsApp/Instagram).
6. Provide 1 to 3 practical, copy-ready "nextBestActions" drafts (default channel: "${defaultChannel}") targeting the biggest missed opportunities.

PLAYBOOK CRITERIA:
${criteriaBlock}

CONVERSATION TRANSCRIPT:
${transcript}

Respond ONLY with valid JSON matching this structure:
{
  "detectedLanguage": "en",
  "summary": "2 concise English sentences summarizing the conversation quality and biggest gap.",
  "strengths": ["Short strength 1"],
  "criteriaResults": [
    {
      "key": "opening",
      "status": "hit",
      "score": 90,
      "evidenceQuote": "exact line from transcript",
      "feedback": "English explanation",
      "suggestedQuestion": ""
    }
  ],
  "missedOpportunities": [
    {
      "category": "budget",
      "severity": "high",
      "title": "Budget not discussed",
      "explanation": "English explanation of why this matters.",
      "suggestedFollowUp": "Ready-to-use question in conversation language"
    }
  ],
  "nextBestActions": [
    {
      "channel": "${defaultChannel}",
      "label": "Short action label",
      "draftMessage": "Copy-ready message in conversation language",
      "language": "en"
    }
  ]
}`;
}

/**
 * Resolves the real sales rep name from User collection first,
 * falling back to senderName only if no User document matches.
 * (WhatsApp Message.senderName often holds the org/WABA display name like "Infasta Advisor".)
 */
async function resolveRepName(tenantModels, salespersonId, fallbackName) {
  if (salespersonId && tenantModels?.User && String(salespersonId) !== "Unassigned") {
    try {
      const idStr = String(salespersonId);
      if (/^[0-9a-fA-F]{24}$/.test(idStr)) {
        const user = await tenantModels.User.findById(idStr).select("name").lean();
        if (user?.name) return user.name;
      } else if (idStr.trim()) {
        // Lead.assignedTo can occasionally store the rep's name directly as a string
        return idStr.trim();
      }
    } catch {
      // Fall through to fallbackName
    }
  }
  return fallbackName || "Unassigned";
}

/**
 * Core coaching analyzer for call_recording, whatsapp_thread, and instagram_thread.
 */
export async function analyzeConversationForCoaching({
  tenantModels,
  organizationId,
  sourceType,
  leadId = null,
  recordingId = null,
  contactId = null,
  playbookId = null,
}) {
  if (!["call_recording", "whatsapp_thread", "instagram_thread"].includes(sourceType)) {
    throw new Error(`Unsupported sourceType: ${sourceType}`);
  }

  let lead = null;
  let built = null;

  if (sourceType === "call_recording") {
    if (!leadId || !recordingId) {
      throw new Error("leadId and recordingId are required for call_recording coaching.");
    }
    lead = await tenantModels.Lead.findById(leadId).lean();
    if (!lead) throw new Error("Lead not found.");
    built = buildCallTranscript(lead, recordingId);
  } else if (sourceType === "whatsapp_thread") {
    if (!leadId) {
      throw new Error("leadId is required for whatsapp_thread coaching.");
    }
    lead = await tenantModels.Lead.findById(leadId).lean();
    if (!lead) throw new Error("Lead not found.");
    const messages = await tenantModels.Message.find({ leadId })
      .sort({ timestamp: -1 })
      .limit(40)
      .lean();
    built = buildWhatsAppTranscript({ lead, messages });
  } else if (sourceType === "instagram_thread") {
    if (!contactId && !leadId) {
      throw new Error("contactId or leadId is required for instagram_thread coaching.");
    }
    const contact = contactId
      ? await tenantModels.InstagramContact.findById(contactId).lean()
      : await tenantModels.InstagramContact.findOne({ leadId }).lean();
    if (!contact) throw new Error("Instagram contact not found.");
    if (contact.leadId) {
      lead = await tenantModels.Lead.findById(contact.leadId).lean();
    }
    const messages = await tenantModels.InstagramMessage.find({ contactId: contact._id })
      .sort({ timestamp: -1 })
      .limit(40)
      .lean();
    built = buildInstagramTranscript({ contact, lead, messages });
  }

  if (!built?.ok) {
    const err = new Error(built?.error || "Unable to build conversation transcript.");
    err.statusCode = 400;
    throw err;
  }

  if (organizationId) {
    const walletCheck = await checkWalletBalance(organizationId);
    if (!walletCheck.allowed) {
      const err = new Error(walletCheck.reason || "Insufficient AI wallet balance.");
      err.statusCode = 402;
      throw err;
    }
  }

  const playbook = await resolveActivePlaybook({
    tenantModels,
    organizationId,
    playbookId,
    channel:
      sourceType === "call_recording"
        ? "call"
        : sourceType === "instagram_thread"
        ? "instagram"
        : "whatsapp",
  });

  const prompt = buildCoachingPrompt({
    transcript: built.transcript,
    sourceType,
    playbook,
    contactName: built.contactName,
    defaultChannel: built.defaultChannel,
  });

  const res = await invokeOpenRouterJson({
    prompt,
    schema: coachingOutputSchema,
    temperature: 0.15,
    maxTokens: 4096,
  });

  const parsed = coachingOutputSchema.parse(res.parsed);
  const criteriaMeta = new Map((playbook.criteria || []).map((c) => [c.key, c]));

  const normalizedResults = parsed.criteriaResults.map((item) => {
    const def = criteriaMeta.get(item.key);
    return {
      key: item.key,
      label: def?.label || item.key,
      weight: Number(def?.weight) || 10,
      status: item.status,
      score: item.status === "not_applicable" ? 0 : Math.round(item.score),
      evidenceQuote: item.evidenceQuote || "",
      feedback: item.feedback || "",
      suggestedQuestion: item.suggestedQuestion || "",
    };
  });

  const overallScore = calculateWeightedScore(normalizedResults, playbook.criteria);
  const ratingLabel = scoreToRatingLabel(overallScore);

  if (organizationId) {
    const usage = extractTokenUsage(res.raw);
    const inTok = usage.inputTokens || estimateTokensFromText(prompt);
    const outTok = usage.outputTokens || estimateTokensFromText(res.rawText || "");
    await deductAiWalletUsage({
      organizationId,
      model: res.modelId || "unknown",
      feature: "sales_coach_review",
      inputTokens: inTok,
      outputTokens: outTok,
      metadata: { sourceType, sourceId: built.sourceId },
    });
  }

  const salespersonName = await resolveRepName(
    tenantModels,
    built.salespersonId,
    built.salespersonName
  );

  const reviewDoc = await tenantModels.CoachingReview.findOneAndUpdate(
    {
      organizationId,
      sourceType,
      sourceId: built.sourceId,
    },
    {
      $set: {
        organizationId,
        leadId: lead?._id || leadId || null,
        contactName: built.contactName,
        salespersonId: built.salespersonId,
        salespersonName,
        sourceType,
        sourceId: built.sourceId,
        detectedLanguage: parsed.detectedLanguage || "en",
        playbookId: playbook._id || null,
        playbookName: playbook.name || DEFAULT_SALES_PLAYBOOK.name,
        overallScore,
        ratingLabel,
        summary: parsed.summary,
        strengths: parsed.strengths || [],
        criteriaResults: normalizedResults,
        missedOpportunities: parsed.missedOpportunities || [],
        nextBestActions: parsed.nextBestActions || [],
        transcriptPreview: built.transcript.slice(0, 600),
        messageCount: built.messageCount,
        modelUsed: res.modelId || "",
        status: "completed",
        error: "",
        analyzedAt: new Date(),
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return reviewDoc;
}

/**
 * Generates quick on-demand "What to Say Next" suggestions without creating a full review.
 */
export async function generateNextReplySuggestion({
  tenantModels,
  organizationId,
  sourceType = "whatsapp_thread",
  leadId = null,
  contactId = null,
  goal = "",
}) {
  let transcript = "";
  let defaultChannel = "whatsapp";
  let contactName = "Customer";

  if (sourceType === "instagram_thread" && (contactId || leadId)) {
    const contact = contactId
      ? await tenantModels.InstagramContact.findById(contactId).lean()
      : await tenantModels.InstagramContact.findOne({ leadId }).lean();
    if (!contact) throw new Error("Instagram contact not found.");
    const messages = await tenantModels.InstagramMessage.find({ contactId: contact._id })
      .sort({ timestamp: -1 })
      .limit(15)
      .lean();
    const built = buildInstagramTranscript({ contact, messages });
    if (!built.ok && !messages.length) throw new Error("No Instagram messages found.");
    transcript = built.transcript || messages.map((m) => `${m.direction === "outgoing" ? "Rep" : "Customer"}: ${m.text}`).join("\n");
    defaultChannel = "instagram";
    contactName = contact.name || contact.username || "Customer";
  } else if (leadId) {
    const lead = await tenantModels.Lead.findById(leadId).lean();
    if (!lead) throw new Error("Lead not found.");
    const messages = await tenantModels.Message.find({ leadId })
      .sort({ timestamp: -1 })
      .limit(15)
      .lean();
    transcript = messages
      .sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0))
      .map((m) => `${m.direction === "outgoing" ? "Sales Rep" : "Customer"}: ${m.text || ""}`)
      .filter(Boolean)
      .join("\n");
    contactName = lead.name || lead.phone || "Customer";
  }

  if (!transcript.trim()) {
    const err = new Error("No conversation messages found to suggest a reply.");
    err.statusCode = 400;
    throw err;
  }

  if (organizationId) {
    const walletCheck = await checkWalletBalance(organizationId);
    if (!walletCheck.allowed) {
      const err = new Error(walletCheck.reason || "Insufficient AI wallet balance.");
      err.statusCode = 402;
      throw err;
    }
  }

  const prompt = `You are an AI Sales Coach suggesting the best next reply for a salesperson talking to "${contactName}".
${goal ? `Coaching Goal: ${goal}` : "Identify the biggest missing qualification step (budget, need, timeline, decision maker, or clear next step) and address it politely."}

RULES:
- Match the exact language/style of the conversation (English, Hindi, Telugu, or mixed Roman transliteration).
- Return ONLY valid JSON with 2 concise, copy-ready reply drafts.

CONVERSATION:
${transcript}

JSON FORMAT:
{
  "detectedLanguage": "en",
  "suggestions": [
    {
      "channel": "${defaultChannel}",
      "label": "Short label",
      "draftMessage": "Copy-ready message",
      "language": "en"
    }
  ]
}`;

  const res = await invokeOpenRouterJson({
    prompt,
    temperature: 0.3,
    maxTokens: 1024,
  });

  if (organizationId) {
    const usage = extractTokenUsage(res.raw);
    await deductAiWalletUsage({
      organizationId,
      model: res.modelId || "unknown",
      feature: "sales_coach_suggestion",
      inputTokens: usage.inputTokens || estimateTokensFromText(prompt),
      outputTokens: usage.outputTokens || estimateTokensFromText(res.rawText || ""),
    });
  }

  return {
    detectedLanguage: res.parsed?.detectedLanguage || "en",
    suggestions: Array.isArray(res.parsed?.suggestions) ? res.parsed.suggestions : [],
  };
}
