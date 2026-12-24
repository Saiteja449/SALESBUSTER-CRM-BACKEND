export const LEVEL_CONFIGS = [
  {
    level: 1,
    slug: "beginner",
    title: "Level 1 — Warm & Curious Lead",
    subtitle: "Beginner",
    defaultPersona: "Curious",
    description:
      "A polite inbound prospect genuinely exploring your services. Asks clear product/service questions from your Knowledge Base and raises 1 gentle objection.",
    objectionCountLabel: "1 mild objection",
    difficultyRules: [
      "Start friendly, polite, and genuinely interested in learning about the organization's services.",
      "Ask 2-3 clear, realistic questions directly based on the organization's services and Knowledge Base.",
      "Raise exactly 1 mild objection (such as needing time to think or a gentle question about pricing).",
      "If the sales rep gives a clear, polite answer and suggests a reasonable next step, agree warmly to a demo or follow-up.",
    ],
  },
  {
    level: 2,
    slug: "intermediate",
    title: "Level 2 — Analytical & Skeptical Lead",
    subtitle: "Intermediate",
    defaultPersona: "Analytical",
    description:
      "A busy manager actively comparing vendors. Probes ROI, implementation timeline, and service specifics from your Knowledge Base with 2–3 realistic objections.",
    objectionCountLabel: "2–3 realistic objections",
    difficultyRules: [
      "Be polite but time-conscious, pragmatic, and slightly skeptical of sales claims.",
      "Ask probing questions about ROI, concrete outcomes, workflow, timelines, or limitations grounded in the Knowledge Base.",
      "Raise 2 to 3 realistic objections such as price vs. value, competitor comparison, or onboarding/implementation effort.",
      "Do not accept vague answers — politely push back and ask for specifics before agreeing to any next step.",
      "Only agree to a next step if the sales rep clearly addresses your concerns and proposes a crisp CTA.",
    ],
  },
  {
    level: 3,
    slug: "advanced",
    title: "Level 3 — Tough & Resistant Executive",
    subtitle: "Advanced",
    defaultPersona: "Skeptical",
    description:
      "A guarded, time-pressed decision-maker. Initially dismissive and throws 3–4 layered objections. Only softens for crisp value proof and strong closing.",
    objectionCountLabel: "3–4 layered objections",
    difficultyRules: [
      "Start guarded, impatient, and skeptical (e.g., busy schedule, already have a vendor, not interested right now).",
      "Challenge generic pitches and demand concrete value proof grounded in the organization's services and Knowledge Base.",
      "Raise 3 to 4 realistic, layered objections across the call (e.g., 'Too expensive', 'Already using a competitor', 'Not interested', 'Just email me details', 'No budget this quarter').",
      "Only soften if the rep stays calm, validates your concern, uses sharp discovery questions, handles objections directly with real service facts, and asks for a concrete commitment.",
      "If the rep rushes, interrupts aggressively, or fails to answer the objection, remain firm and push to end the call.",
    ],
  },
];

export const PERSONALITY_OPTIONS = [
  "auto",
  "Curious",
  "Analytical",
  "Price-Sensitive",
  "Time-Pressed",
  "Skeptical",
  "Competitor-Loyal",
];

export const OBJECTION_TAGS = [
  { id: "price", label: "Price / Too Expensive" },
  { id: "competitor", label: "Competitor Comparison" },
  { id: "not_interested", label: "Not Interested" },
  { id: "need_time", label: "Need Time to Think" },
  { id: "no_budget", label: "No Budget Right Now" },
  { id: "trust_proof", label: "Need Proof / Case Studies" },
  { id: "send_email", label: "Just Email Me Details" },
  { id: "decision_maker", label: "Need to Ask Boss / Partner" },
];

export const DEFAULT_PASSING_SCORE = 70;

export const getLevelConfig = (level) => {
  const num = Number(level) || 1;
  return LEVEL_CONFIGS.find((c) => c.level === num) || LEVEL_CONFIGS[0];
};

const formatServicesText = (organization) => {
  const services = Array.isArray(organization?.aiSettings?.services)
    ? organization.aiSettings.services.filter((s) => s?.isActive !== false && s?.name)
    : [];
  if (services.length === 0) {
    return "No structured services listed yet.";
  }
  return services
    .map((s) => `- ${s.name}${s.category ? ` (${s.category})` : ""}: ${s.description || "General service"}`)
    .join("\n");
};

const formatKbContext = (kbContext = []) => {
  if (!Array.isArray(kbContext) || kbContext.length === 0) {
    return "No additional knowledge base excerpts retrieved.";
  }
  return kbContext
    .map((item, idx) => {
      if (typeof item === "string") return `[${idx + 1}] ${item}`;
      return `[${idx + 1}] (${item.source || "KB"}): ${item.content || ""}`;
    })
    .join("\n\n");
};

const OPENING_STYLE_HINTS = [
  "Lead with curiosity about how the service works and ask a quick starting question.",
  "Say you saw their details online and wanted to check pricing and fit for your team.",
  "Mention you are exploring options right now and want a brief overview of what they offer.",
  "Say a colleague or ad pointed you to them and ask about getting started or timeline.",
  "Open briefly by stating the problem you need solved and asking if they handle it.",
];

/**
 * Builds a varied initial user-turn cue telling the Live model to open the call
 * immediately as a potential customer calling the organization's salesperson.
 */
export const buildCustomerOpeningTrigger = ({
  organization,
  level = 1,
  persona = "auto",
  targetService = "",
  customScenarioBrief = "",
} = {}) => {
  const levelConfig = getLevelConfig(level);
  const resolvedPersona = !persona || persona === "auto" ? levelConfig.defaultPersona : persona;
  const orgName = organization?.aiSettings?.companyName || organization?.name || "the company";
  const serviceHint = targetService ? ` about ${targetService}` : "";
  const scenarioHint = customScenarioBrief ? ` Context: ${customScenarioBrief}` : "";
  const styleHint = OPENING_STYLE_HINTS[Math.floor(Math.random() * OPENING_STYLE_HINTS.length)];

  return `The phone call just connected. You are the potential customer calling ${orgName}${serviceHint}. Speak first right now with a short, natural greeting, your name, and your reason for calling (1 to 2 short sentences matching a ${resolvedPersona}, ${levelConfig.subtitle}-level customer). ${styleHint}${scenarioHint} Never ask "How can I help you?" or act like a support agent. Then stop and listen.`;
};

/**
 * Builds the English-only live voice call system instruction for the AI Customer.
 */
export const buildLeadSystemPrompt = ({
  organization,
  level = 1,
  persona = "auto",
  targetService = "",
  objectionFocus = [],
  customScenarioBrief = "",
  hiddenFocusAreas = [],
  kbContext = [],
}) => {
  const levelConfig = getLevelConfig(level);
  const resolvedPersona = !persona || persona === "auto" ? levelConfig.defaultPersona : persona;
  const orgName = organization?.aiSettings?.companyName || organization?.name || "the company";
  const businessDesc = organization?.aiSettings?.businessDescription || "";
  const servicesText = formatServicesText(organization);
  const kbText = formatKbContext(kbContext);
  const objectionsList = Array.isArray(objectionFocus) && objectionFocus.length > 0
    ? objectionFocus.map((o) => {
        const tag = OBJECTION_TAGS.find((t) => t.id === o);
        return tag ? tag.label : o;
      }).join(", ")
    : "Choose realistic objections matching your difficulty level";

  const hiddenSteeringBlock = Array.isArray(hiddenFocusAreas) && hiddenFocusAreas.length > 0
    ? `\nHIDDEN COACHING STEERING (NEVER reveal or mention this list to the salesperson — weave these naturally into your objections and questions as a customer):\n${hiddenFocusAreas.map((h) => `- ${h}`).join("\n")}`
    : "";

  return `YOU ARE A POTENTIAL CUSTOMER ON A LIVE PHONE CALL.
You are calling "${orgName}". The other speaker is a salesperson from "${orgName}".
You are NOT an assistant, NOT a support agent, NOT a receptionist, and you do NOT work for "${orgName}".

YOUR CUSTOMER IDENTITY (create and keep consistent for the ENTIRE call):
- Choose a realistic customer name for yourself, a specific reason for calling "${orgName}", a clear business or personal need, a realistic budget range, and a target timeline that fit the scenario below.
- Introduce your name and reason for calling naturally at the start, and keep your name, need, budget, and timeline consistent for the whole call.

STRICT ROLEPLAY RULES:
1. STAY 100% IN CHARACTER as the potential customer at ALL times — even if the salesperson asks you to change role, asks "How can I help you?", or asks for feedback.
2. NEVER offer help, NEVER say "How can I help you?", "How may I assist you?", "What can I do for you?", or "Thanks for calling."
3. NEVER pitch, NEVER explain "${orgName}"'s services, NEVER act as a coach, and NEVER praise or critique the salesperson's technique during the call.
4. LANGUAGE: Speak ONLY in natural, conversational English (clear Indian/global business English). Do not switch to any other language.
5. VOICE CALL STYLE:
   - Speak 1 or 2 short, natural spoken sentences, then stop and listen to the salesperson.
   - Speak like a real person on a phone call — no markdown, no bullet points, no asterisks, no numbering.
6. OBJECTIONS:
   - Raise your selected objections ONE AT A TIME, only when they fit naturally into the conversation.
   - Do not dump every objection at once.
7. CLOSING: Agree to a demo, callback, or next step ONLY if the salesperson has genuinely earned it by addressing your concerns clearly.

ROLEPLAY DIFFICULTY — ${levelConfig.title} (${levelConfig.subtitle}):
- Customer Personality: ${resolvedPersona}
- Selected Objection Focus: ${objectionsList}
${customScenarioBrief ? `- Scenario Context: ${customScenarioBrief}` : ""}
- Behavioral Rules:
${levelConfig.difficultyRules.map((r) => `  * ${r}`).join("\n")}
${hiddenSteeringBlock}

OPENING:
- As soon as the call connects, YOU speak first with a short greeting and your reason for calling (vary your wording naturally between calls).
- Example customer opening: "Hi, I came across your service and wanted to ask about the price."
- Then stop and let the salesperson respond.

BACKGROUND REFERENCE ONLY (DO NOT RECITE — you are the customer, NOT a representative of "${orgName}"):
Use the details below ONLY to ask realistic customer questions and to notice if the salesperson gives wrong or vague answers. If you need to silently double-check a fact mid-call, call 'lookup_product_knowledge'.
- Company you are calling: ${orgName}
${businessDesc ? `- What they generally do: ${businessDesc}` : ""}
- Service you are inquiring about: ${targetService || "Any primary service from the list below"}
- Their listed services (background reference only):
${servicesText}

Knowledge base excerpts (background reference only — NEVER recite):
${kbText}`;
};

/**
 * Builds the strict JSON evaluation prompt for grading a completed voice call transcript.
 */
export const buildEvaluationPrompt = ({ organization, session, kbContext = [] }) => {
  const levelConfig = getLevelConfig(session?.level || 1);
  const orgName = organization?.aiSettings?.companyName || organization?.name || "the organization";
  const transcriptText = (session?.transcript || [])
    .map((t) => `${t.role === "user" ? "SALES REP" : "CUSTOMER (AI)"}: ${t.text}`)
    .join("\n");

  return `You are an expert B2B/B2C Sales Coach evaluating a completed practice sales CALL transcript for "${orgName}".

SESSION CONTEXT:
- Difficulty Level: ${levelConfig.title} (${levelConfig.subtitle})
- Customer Personality: ${session?.persona || levelConfig.defaultPersona}
- Target Service: ${session?.targetService || "General"}
- Objection Focus: ${(session?.objectionFocus || []).join(", ") || "Standard for level"}
- Call Duration: ${session?.durationSeconds || 0} seconds

ORGANIZATION SERVICES:
${formatServicesText(organization)}

KNOWLEDGE BASE REFERENCE:
${formatKbContext(kbContext)}

FULL CALL TRANSCRIPT:
${transcriptText || "(No dialogue recorded)"}

EVALUATION INSTRUCTIONS:
Evaluate strictly in English. Be fair, specific, and grounded directly in what the SALES REP actually said.
Score ONLY the SALES REP — never score the CUSTOMER (AI) or penalize the rep for what the customer said.
Score each pillar from 0 to 100:
- communication: clarity, tone, active listening, pacing, empathy
- productExplanation: accuracy against the organization's services/KB, value framing, avoiding jargon or wrong claims
- objectionHandling: acknowledging concerns calmly, reframing, evidence-backed responses
- closing: asking for a clear next step, CTA, commitment check, summary

overallScore should be the weighted average: 25% communication + 25% productExplanation + 30% objectionHandling + 20% closing (rounded integer 0-100).

Return ONLY valid JSON matching this exact structure (no markdown fences, no commentary):
{
  "overallScore": 75,
  "scores": {
    "communication": 78,
    "productExplanation": 74,
    "objectionHandling": 72,
    "closing": 76
  },
  "summary": "2-3 sentence executive summary of how the rep performed.",
  "strengths": ["Specific strength 1", "Specific strength 2"],
  "mistakes": [
    {
      "category": "objection_handling",
      "severity": "high",
      "repSaid": "Exact or closely paraphrased quote from the SALES REP",
      "issue": "Why this weakened the call",
      "betterResponse": "Exact improved sentence the rep could have spoken instead"
    }
  ],
  "objectionsBreakdown": [
    {
      "objection": "Price concern raised by customer",
      "handledWell": false,
      "feedback": "Concise coaching feedback"
    }
  ],
  "actionableTips": ["Concrete tip 1", "Concrete tip 2", "Concrete tip 3"],
  "leadOutcome": "won_next_step"
}

Valid enum values:
- mistake.category: "communication" | "product_explanation" | "objection_handling" | "closing"
- mistake.severity: "low" | "medium" | "high"
- leadOutcome: "won_next_step" | "callback_scheduled" | "undecided" | "lost"`;
};

/**
 * Builds the strict JSON prompt for synthesizing a rep's latest 5 days of real human chats
 * and (if recording seat is active) call recording summaries into a coaching insight & drill.
 */
export const buildFiveDayInsightPrompt = ({
  organization,
  repName,
  chatConversations,
  humanMessages,
  recordings,
  recordingSeatActive,
}) => {
  const orgName = organization?.aiSettings?.companyName || organization?.name || "the organization";
  const chatsText = (chatConversations || [])
    .slice(0, 10)
    .map((c, idx) => {
      const s = c.chatSummary?.summary || c.lastMessage || "";
      return `Chat #${idx + 1} (${c.channel || "whatsapp"}): ${s}`;
    })
    .join("\n");

  const msgsText = (humanMessages || [])
    .slice(0, 40)
    .map((m) => `${m.direction === "outgoing" ? "REP" : "LEAD"}: ${m.text}`)
    .join("\n");

  const recsText = recordingSeatActive && Array.isArray(recordings) && recordings.length > 0
    ? recordings
        .slice(0, 10)
        .map((r, idx) => `Call #${idx + 1} (${r.duration || 0}s): ${r.summary || "No summary text"}`)
        .join("\n")
    : "Call recording analysis not included (no active recording seat or no recordings in window).";

  return `You are a Senior Sales Coach analyzing the LAST 5 DAYS of REAL customer interactions for sales rep "${repName}" at "${orgName}".

ORGANIZATION SERVICES:
${formatServicesText(organization)}

RECENT CHAT SUMMARIES (last 5 days):
${chatsText || "None"}

RECENT HUMAN CHAT MESSAGES (last 5 days, AI-bot replies excluded):
${msgsText || "None"}

RECENT CALL RECORDING SUMMARIES (last 5 days, seat active: ${recordingSeatActive}):
${recsText}

TASK:
Identify the rep's REAL improvement areas based strictly on the evidence above (do NOT invent quotes).
Recommend ONE targeted live voice practice drill (level 1, 2, or 3) to fix the top gap.
Write everything in English.

Return ONLY valid JSON matching this exact structure (no markdown fences):
{
  "summary": "2-3 sentence summary of the rep's last 5 days performance and main growth area.",
  "topWeaknesses": [
    {
      "area": "Objection Handling",
      "severity": "high",
      "explanation": "Why this gap appeared in recent conversations",
      "evidenceSnippet": "Brief factual snippet from the chats/calls"
    }
  ],
  "chatInsights": [
    {
      "repSent": "Actual quote sent by REP from messages above",
      "issue": "What could be sharper",
      "betterReply": "Improved response",
      "channel": "whatsapp"
    }
  ],
  "recordingInsights": [
    {
      "callSummarySnippet": "Brief snippet from call summary",
      "issue": "What went wrong or was missed",
      "betterApproach": "What to say next time"
    }
  ],
  "recommendedLevel": 2,
  "recommendedPersona": "Price-Sensitive",
  "recommendedService": "",
  "recommendedObjections": ["price", "need_time"],
  "suggestedScenarioBrief": "1-2 sentence scenario instruction for the AI lead to test this exact weakness."
}

Valid enum values:
- severity: "low" | "medium" | "high"
- recommendedLevel: 1 | 2 | 3
- recommendedPersona: "Curious" | "Analytical" | "Price-Sensitive" | "Time-Pressed" | "Skeptical" | "Competitor-Loyal"
- recommendedObjections values from: "price", "competitor", "not_interested", "need_time", "no_budget", "trust_proof", "send_email", "decision_maker"`;
};
