import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildLeadSystemPrompt,
  buildCustomerOpeningTrigger,
  buildEvaluationPrompt,
  buildFiveDayInsightPrompt,
  buildPostCallCoachSystemPrompt,
  buildPostCallCoachOpeningTrigger,
  LEVEL_CONFIGS,
  CALL_VARIATIONS,
} from "../ai/salesCoach/salesCoachPrompts.js";
import {
  getRequiredCoachAnalysisModel,
  hasActiveRecordingSeat,
  parseStrictJson,
  evaluateCoachSession,
  generateFiveDayInsightForRep,
} from "../services/salesCoachService.js";
import { getRequiredLiveVoiceModel } from "../ai/salesCoach/salesCoachLiveGateway.js";

const mockOrg = {
  _id: "65f000000000000000000001",
  name: "Acme Solutions",
  aiSettings: {
    companyName: "Acme Solutions",
    businessDescription: "Cloud CRM and sales automation software for growing teams.",
    services: [
      { name: "CRM Suite", category: "SaaS", description: "Lead tracking and automation", isActive: true },
      { name: "Call Analytics", category: "Add-on", description: "Recording summaries", isActive: true },
    ],
  },
  callRecordingUserIds: ["rep-with-seat"],
  callRecordingAssignmentExpiresAt: new Date(Date.now() + 86400000),
};

describe("Sales Coach — Prompts & Level Configs", () => {
  it("defines exactly 3 distinct difficulty levels", () => {
    assert.equal(LEVEL_CONFIGS.length, 3);
    assert.deepEqual(
      LEVEL_CONFIGS.map((l) => l.level),
      [1, 2, 3]
    );
  });

  it("locks English-only, injects org services & KB, and includes hidden steering without breaking character", () => {
    const l1 = buildLeadSystemPrompt({
      organization: mockOrg,
      level: 1,
      targetService: "CRM Suite",
      kbContext: [{ source: "FAQ", content: "Setup takes 2 days." }],
    });
    const l3 = buildLeadSystemPrompt({
      organization: mockOrg,
      level: 3,
      persona: "Skeptical",
      objectionFocus: ["price", "competitor"],
      hiddenFocusAreas: ["Objection Handling: struggles with price pushback"],
      kbContext: [{ source: "Pricing", content: "Starts at $49/seat/mo." }],
    });

    assert.match(l1, /ONLY in natural, conversational English/i);
    assert.match(l1, /STAY 100% IN CHARACTER/i);
    assert.match(l1, /CRM Suite/);
    assert.match(l1, /Setup takes 2 days/);
    assert.match(l3, /Level 3/);
    assert.match(l3, /HIDDEN COACHING STEERING/);
    assert.match(l3, /struggles with price pushback/);
    assert.match(l3, /Price \/ Too Expensive/);
  });

  it("builds evaluation and 5-day insight prompts cleanly", () => {
    const evalPrompt = buildEvaluationPrompt({
      organization: mockOrg,
      session: {
        level: 2,
        persona: "Analytical",
        targetService: "CRM Suite",
        durationSeconds: 120,
        transcript: [
          { role: "assistant", text: "Hello, who is calling?" },
          { role: "user", text: "Hi, calling from Acme Solutions about CRM Suite." },
        ],
      },
    });
    assert.match(evalPrompt, /overallScore/);
    assert.match(evalPrompt, /objectionHandling/);
    assert.match(evalPrompt, /Score ONLY the SALES REP/i);

    const insightPrompt = buildFiveDayInsightPrompt({
      organization: mockOrg,
      repName: "Riya",
      chatConversations: [{ channel: "whatsapp", chatSummary: { summary: "Customer asked price" } }],
      humanMessages: [{ direction: "outgoing", text: "It is 5000." }],
      recordings: [{ duration: 90, summary: "Lead said too expensive" }],
      recordingSeatActive: true,
    });
    assert.match(insightPrompt, /It is 5000/);
    assert.match(insightPrompt, /Lead said too expensive/);
  });

  it("frames AI strictly as a customer calling in across all 3 levels (never an agent)", () => {
    for (const level of [1, 2, 3]) {
      const prompt = buildLeadSystemPrompt({
        organization: mockOrg,
        level,
        targetService: "CRM Suite",
        kbContext: [{ source: "FAQ", content: "Setup takes 2 days." }],
      });
      assert.match(prompt, /YOU ARE A POTENTIAL CUSTOMER/i);
      assert.match(prompt, /NOT an assistant, NOT a support agent/i);
      assert.match(prompt, /do NOT work for "Acme Solutions"/i);
      assert.match(prompt, /NEVER say "How can I help you\?"/i);
      assert.match(prompt, /BACKGROUND REFERENCE ONLY/i);
      assert.match(prompt, /NEVER recite/i);
      assert.match(prompt, /ONE AT A TIME/i);
      assert.match(prompt, /Level\s+[123]/);
    }
  });

  it("handles a manual scenario brief and selected objections", () => {
    const prompt = buildLeadSystemPrompt({
      organization: mockOrg,
      level: 2,
      persona: "Price-Sensitive",
      targetService: "Call Analytics",
      objectionFocus: ["price", "send_email"],
      customScenarioBrief: "Manager assigned a drill about Q4 budget pushback.",
      kbContext: [{ source: "Pricing", content: "Annual plan saves 15%." }],
    });
    assert.match(prompt, /Price-Sensitive/);
    assert.match(prompt, /Call Analytics/);
    assert.match(prompt, /Price \/ Too Expensive/);
    assert.match(prompt, /Just Email Me Details/);
    assert.match(prompt, /Q4 budget pushback/);
    assert.match(prompt, /Annual plan saves 15%/);
  });

  it("handles an AI 5-day task with hidden steering", () => {
    const prompt = buildLeadSystemPrompt({
      organization: mockOrg,
      level: 2,
      persona: "Skeptical",
      hiddenFocusAreas: ["Closing: forgets to ask for a concrete next step"],
    });
    assert.match(prompt, /HIDDEN COACHING STEERING/);
    assert.match(prompt, /forgets to ask for a concrete next step/);
    assert.match(prompt, /NEVER reveal or mention this list/i);
  });

  it("handles missing optional fields safely", () => {
    const prompt = buildLeadSystemPrompt({ organization: null });
    assert.match(prompt, /the company/);
    assert.match(prompt, /YOU ARE A POTENTIAL CUSTOMER/i);
    assert.match(prompt, /No structured services listed yet/);
    assert.match(prompt, /No additional knowledge base excerpts retrieved/);
  });

  it("builds a customer-calling opening trigger that forbids support greetings", () => {
    const trigger = buildCustomerOpeningTrigger({
      organization: mockOrg,
      level: 1,
      persona: "Curious",
      targetService: "CRM Suite",
    });
    assert.match(trigger, /potential customer calling Acme Solutions about CRM Suite/i);
    assert.match(trigger, /Speak first/i);
    assert.match(trigger, /Never ask "How can I help you\?"/i);
  });

  it("changes the customer situation and question focus across calls", () => {
    assert.equal(CALL_VARIATIONS.length, 48);
    assert.equal(new Set(CALL_VARIATIONS.map((variation) => variation.situation)).size, 48);
    assert.equal(new Set(CALL_VARIATIONS.map((variation) => variation.question)).size, 48);
    const prompts = CALL_VARIATIONS.map((_, callVariationIndex) =>
      buildLeadSystemPrompt({ organization: mockOrg, callVariationIndex })
    );
    const openings = CALL_VARIATIONS.map((_, callVariationIndex) =>
      buildCustomerOpeningTrigger({ organization: mockOrg, callVariationIndex })
    );
    assert.equal(new Set(prompts).size, CALL_VARIATIONS.length);
    assert.equal(new Set(openings).size, CALL_VARIATIONS.length);
    for (const [index, variation] of CALL_VARIATIONS.entries()) {
      assert.ok(prompts[index].includes(variation.question));
      assert.ok(openings[index].includes(variation.situation));
    }
  });
});

describe("Sales Coach — Strict Model Config (No Fallbacks)", () => {
  it("throws when GEMINI_CHAT_MODEL is unset", () => {
    const prev = process.env.GEMINI_CHAT_MODEL;
    delete process.env.GEMINI_CHAT_MODEL;
    try {
      assert.throws(() => getRequiredCoachAnalysisModel(), /GEMINI_CHAT_MODEL/);
    } finally {
      if (prev !== undefined) process.env.GEMINI_CHAT_MODEL = prev;
    }
  });

  it("returns GEMINI_CHAT_MODEL when explicitly configured", () => {
    const prev = process.env.GEMINI_CHAT_MODEL;
    process.env.GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
    try {
      assert.equal(getRequiredCoachAnalysisModel(), "gemini-3.5-flash-lite");
    } finally {
      if (prev !== undefined) process.env.GEMINI_CHAT_MODEL = prev;
      else delete process.env.GEMINI_CHAT_MODEL;
    }
  });

  it("resolves gemini-4-live as the configured live voice model", () => {
    const prev = process.env.AI_ASSISTANT_LIVE_MODEL;
    delete process.env.AI_ASSISTANT_LIVE_MODEL;
    try {
      assert.equal(getRequiredLiveVoiceModel(), "gemini-4-live");
    } finally {
      if (prev !== undefined) process.env.AI_ASSISTANT_LIVE_MODEL = prev;
    }
  });
});

describe("Sales Coach — Recording Seat Gate", () => {
  it("returns true only when user has an active unexpired recording seat", () => {
    assert.equal(hasActiveRecordingSeat(mockOrg, "rep-with-seat"), true);
    assert.equal(hasActiveRecordingSeat(mockOrg, "rep-without-seat"), false);
    const expiredOrg = {
      ...mockOrg,
      callRecordingAssignmentExpiresAt: new Date(Date.now() - 86400000),
    };
    assert.equal(hasActiveRecordingSeat(expiredOrg, "rep-with-seat"), false);
  });
});

describe("Sales Coach — JSON Parsing, Evaluation & 5-Day Insight Lifecycle", () => {
  it("parses fenced JSON safely", () => {
    const parsed = parseStrictJson("```json\n{\"overallScore\": 84}\n```");
    assert.equal(parsed.overallScore, 84);
  });

  it("evaluates a session and completes linked assignment + 5-day insight", async () => {
    const prev = process.env.GEMINI_CHAT_MODEL;
    process.env.GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";

    const mockSession = {
      _id: "sess-1",
      userId: "rep-1",
      userName: "Riya",
      assignmentId: "assign-1",
      insightId: "ins-1",
      level: 2,
      persona: "Analytical",
      targetService: "CRM Suite",
      objectionFocus: ["price"],
      durationSeconds: 180,
      transcript: [
        { role: "assistant", text: "Why is this expensive?" },
        { role: "user", text: "Let me break down the ROI you get in month one." },
      ],
      status: "in_progress",
      async save() {
        return this;
      },
    };

    const mockAssignment = {
      _id: "assign-1",
      title: "Price Objection Drill",
      assignedBy: null,
      minimumPassingScore: 70,
      status: "in_progress",
      passed: false,
      completedScore: null,
      async save() {
        return this;
      },
    };

    const mockInsight = {
      _id: "ins-1",
      status: "viewed",
      completedAt: null,
      completedSessionId: null,
      async save() {
        return this;
      },
    };

    const mockAiClient = {
      models: {
        async generateContent() {
          return {
            text: JSON.stringify({
              overallScore: 82,
              scores: {
                communication: 84,
                productExplanation: 80,
                objectionHandling: 85,
                closing: 78,
              },
              summary: "Strong ROI-focused call with calm objection handling.",
              strengths: ["Calm tone", "Clear ROI framing"],
              mistakes: [],
              objectionsBreakdown: [
                { objection: "Price", handledWell: true, feedback: "Reframed around ROI." },
              ],
              actionableTips: ["Ask for a calendar slot sooner."],
              leadOutcome: "won_next_step",
            }),
          };
        },
      },
    };

    try {
      const result = await evaluateCoachSession({
        tenantModels: {
          SalesCoachSession: { findById: async () => mockSession },
          SalesCoachAssignment: { findById: async () => mockAssignment },
          SalesCoachInsight: { findById: async () => mockInsight },
          Notification: null,
        },
        organization: mockOrg,
        sessionId: "sess-1",
        aiClient: mockAiClient,
      });

      assert.equal(result.status, "completed");
      assert.equal(result.evaluation.overallScore, 82);
      assert.equal(mockAssignment.status, "completed");
      assert.equal(mockAssignment.passed, true);
      assert.equal(mockAssignment.completedScore, 82);
      assert.equal(mockInsight.status, "completed");
      assert.equal(mockInsight.completedSessionId, "sess-1");
    } finally {
      if (prev !== undefined) process.env.GEMINI_CHAT_MODEL = prev;
      else delete process.env.GEMINI_CHAT_MODEL;
    }
  });

  it("skips generating a new 5-day insight when an uncompleted insight is already pinned", async () => {
    const res = await generateFiveDayInsightForRep({
      tenantModels: {
        SalesCoachInsight: {
          findOne: () => ({
            lean: async () => ({ _id: "open-1", status: "viewed" }),
          }),
        },
        SalesCoachAssignment: {},
        Notification: null,
      },
      organization: mockOrg,
      user: { _id: "rep-1", name: "Riya" },
    });

    assert.equal(res.skipped, true);
    assert.equal(res.reason, "open_insight_exists");
  });

  it("builds post-call live AI Coach Helper prompt and opening trigger grounded in evaluation", () => {
    const mockSession = {
      _id: "sess-99",
      userName: "Riya Sharma",
      level: 2,
      persona: "Price-Sensitive",
      targetService: "CRM Suite",
      durationSeconds: 185,
      evaluation: {
        overallScore: 68,
        scores: { communication: 76, productExplanation: 72, objectionHandling: 55, closing: 69 },
        summary: "Good rapport, but struggled to defend pricing.",
        strengths: ["Friendly and calm tone"],
        mistakes: [
          {
            category: "objection_handling",
            severity: "high",
            repSaid: "I can ask my manager for a discount.",
            issue: "Offered a discount before establishing value.",
            betterResponse: "Before talking discounts, let me show how teams save 6 hours a week.",
          },
        ],
        objectionsBreakdown: [{ objection: "Too expensive", handledWell: false, feedback: "Anchor ROI first." }],
        actionableTips: ["Anchor value before quoting price"],
        leadOutcome: "undecided",
      },
      transcript: [
        { role: "assistant", text: "Your pricing feels too high." },
        { role: "user", text: "I can ask my manager for a discount." },
      ],
    };

    const sysPrompt = buildPostCallCoachSystemPrompt({
      organization: mockOrg,
      session: mockSession,
      kbContext: [{ source: "Pricing", content: "Starts at $49/seat/mo." }],
    });
    assert.match(sysPrompt, /LIVE AI SALES COACH HELPER/i);
    assert.match(sysPrompt, /Riya Sharma/);
    assert.match(sysPrompt, /68\/100/);
    assert.match(sysPrompt, /Offered a discount before establishing value/);
    assert.match(sysPrompt, /Starts at \$49\/seat\/mo/);
    assert.match(sysPrompt, /lookup_product_knowledge/);

    const trigger = buildPostCallCoachOpeningTrigger({ session: mockSession });
    assert.match(trigger, /Riya/);
    assert.match(trigger, /68\/100/);
    assert.match(trigger, /Offered a discount before establishing value/);
  });

  it("handles missing evaluation gracefully in post-call coach opening trigger", () => {
    const trigger = buildPostCallCoachOpeningTrigger({
      session: { userName: "Amit Patel", evaluation: null },
    });
    assert.match(trigger, /Amit/);
    assert.match(trigger, /transcript/i);
  });
});
