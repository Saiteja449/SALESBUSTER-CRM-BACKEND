/**
 * Default BANT + Next Step Sales Playbook
 * Used automatically when an organization has not created a custom playbook.
 */
export const DEFAULT_SALES_PLAYBOOK = {
  name: "Default BANT Sales Playbook",
  description:
    "Evaluates opening, discovery, qualification (Budget, Authority, Need, Timeline), objection handling, and follow-up commitment.",
  channel: "all",
  isDefault: true,
  isActive: true,
  autoAnalyzeCalls: false,
  autoAnalyzeChats: false,
  criteria: [
    {
      key: "opening",
      label: "Opening & Rapport",
      description:
        "Did the rep greet politely, introduce themselves/company clearly, and confirm it is a good time to talk?",
      weight: 10,
      required: true,
      scoringGuide: {
        hit: "Clear greeting, rep/company intro, and permission/polite opener.",
        partial: "Greeted politely, but skipped intro or didn't check context.",
        missed: "Jumped straight into pitching or sounded abrupt.",
      },
      sampleQuestions: [
        "Hi [Name], this is [Rep] from [Company]. Is this a good time for a quick 2-minute chat?",
      ],
    },
    {
      key: "discovery",
      label: "Discovery & Need",
      description:
        "Did the rep ask open-ended questions to understand what the customer actually needs and why?",
      weight: 20,
      required: true,
      scoringGuide: {
        hit: "Asked 2+ relevant open-ended questions and explored the customer's problem/use case.",
        partial: "Asked only 1 surface-level question (e.g., which product they want).",
        missed: "Pitched features immediately without asking about the customer's needs.",
      },
      sampleQuestions: [
        "What are you currently using, and what made you look for a new option right now?",
        "What is the biggest problem you're hoping this will solve for your team?",
      ],
    },
    {
      key: "budget",
      label: "Budget Qualification",
      description:
        "Did the rep ask about the customer's budget range, expected investment, or price comfort level?",
      weight: 15,
      required: true,
      scoringGuide: {
        hit: "Explicitly asked about budget range or confirmed price expectations.",
        partial: "Mentioned pricing, but didn't check if it fits the customer's budget.",
        missed: "Never asked about budget or pricing comfort during the conversation.",
      },
      sampleQuestions: [
        "To share the most suitable option, do you have a rough budget range in mind?",
        "How much are you currently spending on this per month?",
      ],
    },
    {
      key: "authority",
      label: "Decision Maker (Authority)",
      description:
        "Did the rep confirm who else is involved in the final buying decision?",
      weight: 10,
      required: false,
      scoringGuide: {
        hit: "Confirmed whether the customer is the decision maker or who else needs to approve.",
        partial: "Assumed or hinted at another stakeholder without clarifying.",
        missed: "Did not check who makes the final decision.",
      },
      sampleQuestions: [
        "Apart from you, will anyone else be involved in finalizing this decision?",
      ],
    },
    {
      key: "timeline",
      label: "Timeline & Urgency",
      description:
        "Did the rep ask when the customer wants to buy, start, or see results?",
      weight: 15,
      required: true,
      scoringGuide: {
        hit: "Confirmed a clear target date, month, or urgency level.",
        partial: "Got a vague answer (e.g., 'soon' or 'later') without clarifying.",
        missed: "Never asked about the customer's timeline.",
      },
      sampleQuestions: [
        "When are you looking to get started if everything looks like a good fit?",
        "Is there a specific date or event driving this timeline?",
      ],
    },
    {
      key: "objection_handling",
      label: "Objection Handling",
      description:
        "If the customer raised a concern (price, trust, competitor, delay), did the rep acknowledge it and respond with value? Mark 'not_applicable' if no objection was raised.",
      weight: 15,
      required: false,
      scoringGuide: {
        hit: "Acknowledged the concern calmly, asked a clarifying question, and explained value/proof.",
        partial: "Responded defensively or gave a quick discount without exploring the objection.",
        missed: "Ignored the customer's concern or changed the topic.",
      },
      sampleQuestions: [
        "I understand price is important — is it the upfront cost or comparing it with another option?",
      ],
    },
    {
      key: "next_step",
      label: "Next Step & Follow-up Commitment",
      description:
        "Did the rep close with a clear, time-bound next step (demo, callback date/time, brochure + confirmation)?",
      weight: 15,
      required: true,
      scoringGuide: {
        hit: "Agreed on a specific next action AND a date/time.",
        partial: "Said 'I will send details' or 'I'll call back' with no specific time.",
        missed: "Ended the conversation with no follow-up plan.",
      },
      sampleQuestions: [
        "I'll share the details on WhatsApp right now. Can we do a quick 10-minute call Thursday at 4 PM to confirm?",
      ],
    },
  ],
};

export function scoreToRatingLabel(score) {
  const n = Number(score) || 0;
  if (n >= 85) return "excellent";
  if (n >= 70) return "strong";
  if (n >= 50) return "developing";
  return "needs_coaching";
}

/**
 * Deterministically calculates overall score (0-100) by normalizing weights
 * across applicable criteria (excluding status === "not_applicable").
 */
export function calculateWeightedScore(criteriaResults = [], criteriaDefs = []) {
  const weightMap = new Map(
    (criteriaDefs || []).map((c) => [c.key, Number(c.weight) || 10])
  );
  let weightedSum = 0;
  let totalWeight = 0;

  for (const item of criteriaResults) {
    if (!item || item.status === "not_applicable") continue;
    const weight = Number(item.weight) || weightMap.get(item.key) || 10;
    const score = Math.max(0, Math.min(100, Number(item.score) || 0));
    weightedSum += score * weight;
    totalWeight += weight;
  }

  if (totalWeight <= 0) return 0;
  return Math.round(weightedSum / totalWeight);
}
