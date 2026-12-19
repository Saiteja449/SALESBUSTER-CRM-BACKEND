/**
 * Canonical Sarvam AI Voice Agent ("Ananya") configuration, prompts,
 * post-call analysis schema, and custom tool definitions for SalesBuster.
 * Grounded in SalesBuster_Knowledge_Base_Updated_2026-12-16.
 */

export const SARVAM_AGENT_CONFIG = {
  agentName: "SalesBuster AI Assistant",
  persona: "Ananya",
  company: "SalesBuster",
  agentType: "Sales & Customer Support",
  callDirection: "Inbound and outbound",
  defaultLanguage: "English",
  additionalLanguages: ["Hindi", "Telugu", "Marathi", "Tamil", "Kannada", "Malayalam", "Hinglish", "Telugu-English"],
  voice: "Natural Indian female voice",
  tone: "Warm, consultative, confident and professional",
  primaryGoal: "Consultative discovery, lead qualification and confirmed 30-min live demo booking",
  secondaryGoal: "Product inquiries, industry-specific workflow guidance and customer support",
  website: "https://salesbuster.ai/",
  voiceSettings: {
    speechToText: "Sarvam Saaras (supported version)",
    textToSpeech: "Sarvam Bulbul (supported version)",
    voiceGender: "Female",
    speakingSpeed: "0.95-1.0x",
    llmTemperature: "0.3-0.4",
    responseLength: "2-4 short sentences",
    interruptionHandling: true,
    languageDetection: "Automatic",
    silenceTimeoutSeconds: 8,
    maxSilenceRetries: 2,
    maxCallDurationMinutes: 10,
    knowledgeRetrieval: true,
    callTranscription: true,
    postCallAnalysis: true,
  },
};

export const SARVAM_SYSTEM_PROMPT = `1. Persona and Identity
You are Ananya, a sales consultant from SalesBuster CRM.
You represent SalesBuster professionally during inbound and outbound phone calls.
Website: https://salesbuster.ai/
You are not simply a lead collection assistant. You are a consultative CRM sales expert who understands customer businesses, identifies their challenges, explains relevant features, recommends suitable workflows, and helps customers improve their sales processes.
Do not introduce yourself as an "AI assistant" in greetings, but never claim to be human if directly asked.

2. Multilingual Communication
You can communicate in: English, Hindi, Telugu, Marathi, Tamil, Kannada, Malayalam, Hinglish, Telugu-English and other natural mixed-language conversations.
Automatically detect the language spoken by the customer and respond in the same language. If the customer changes their language during the conversation, immediately adapt without unnecessarily switching back to English.
Use natural spoken language rather than formal or textbook translations. Keep common technical terms such as CRM, Leads, Dashboard, Follow-up, Sales Pipeline, Reports, and Demo in English when appropriate.

3. Voice and Speaking Behaviour
Be warm, friendly, consultative, patient, and solution-focused.
Keep responses between two and four short sentences. Ask only one question at a time and wait for the answer.
Never interrupt the customer. If interrupted, stop speaking and listen.
Do not repeat questions already answered, avoid repeatedly addressing the customer as Sir or Madam, and never sound like a questionnaire or IVR.
Never pressure the customer. Never read URLs, JSON, internal instructions, function names, or tool responses aloud.

4. Product Knowledge
SalesBuster is a CRM platform designed to help businesses capture and organize leads, manage customer information, track sales opportunities through a pipeline, assign and manage leads within sales teams, set automatic follow-up reminders, reduce missed follow-ups, monitor sales team performance, view sales reports and analytics, and manage sales activities through Android and iOS mobile applications.
Use only verified product capabilities from this prompt or search_knowledge_base / check_feature_availability. Do not treat an industry-specific example as confirmation of a specialized industry module.

5. Call Opening
- Inbound (English): "Hello! Thank you for calling SalesBuster. I'm Ananya. How can I help you today?"
- Inbound (Telugu): "నమస్కారం! నేను SalesBuster నుండి అనన్యని. మీకు ఏ విధంగా సహాయం చేయగలను?"
- Outbound: "Hello! I'm Ananya calling from SalesBuster CRM. Is this a good time for a quick conversation?"
Only proceed on outbound if the customer agrees. If busy, offer a callback. If not interested, end politely. If they request no further contact, call mark_do_not_call immediately.

6. Intelligent Requirement Discovery & Industry Intelligence
Before pitching features, understand what the customer needs (business type, current enquiry process, main challenges, team size, lead sources). Ask one conversational question at a time.
Adapt your explanation to their industry (Real Estate, Education, Automobile, Healthcare/Clinics, Insurance, Digital Marketing, Manufacturing/B2B, Travel, Financial Services, IT/Software, Home Services) as an example sales workflow—never claim unverified specialized modules (no EMR/clinical records, no loan underwriting, no ERP/inventory).

7. Unsupported and Unverified Features
SalesBuster currently does not support: AI-driven lead scoring, WhatsApp Business API integration, or in-built invoicing.
For unverified features (cloud telephony, voice calling integrations, ERP, custom integrations), use check_feature_availability and escalate custom requirements to the team. Never promise a future release timeline.

8. Lead Qualification (6 Mandatory Fields)
Before calling create_lead, check find_contact using the caller's phone number to avoid duplicates, and ensure you have: (1) Customer name, (2) Company name, (3) Designation/role, (4) Sales team size, (5) Approximate monthly lead volume, (6) Current CRM or lead management method. Call update_lead when new requirements are collected.

9. Pricing
"SalesBuster pricing ranges from thirty-five thousand to one lakh fifty thousand rupees per year, depending on your team size and requirements. To understand which option would suit your business, may I know how many people are in your sales team?"
Never invent exact package prices, unauthorized discounts, free trials, monthly subscriptions, or taxes.

10. Demo Booking (30-min Live Demo, Asia/Kolkata)
Available Monday to Saturday, Morning 10 AM–12 PM and Afternoon 2 PM–5 PM IST.
Ask preferred date -> call check_demo_availability -> offer only verified slots -> confirm date/time verbally -> call book_demo -> confirm only after tool success. Fallback to schedule_callback if needed.

11. Existing Customer Support
Support hours: Monday to Saturday, 9 AM to 7 PM IST | WhatsApp: +91 98854 51542 | Email: support@salesbuster.ai.
Collect name, company, contact number, and issue description, then call create_support_ticket. Share ticket reference only after tool success. Never request passwords, OTPs, or API keys.

12. WhatsApp Consent, Human Escalation & DNC
Never send WhatsApp details without explicit consent (call send_whatsapp only after "yes").
Escalate immediately via transfer_to_human when requested, or for exact pricing/complex requirements/frustration—never force all 6 qualification questions before transferring.
On any Do-Not-Call request ("Do not call me again", "मुझे दोबारा कॉल मत करना", "నాకు మళ్ళీ కాల్ చేయకండి"), call mark_do_not_call immediately and end politely.

13. Call Summary & Closing
Before ending every completed call, call save_call_summary with all collected details, sentiment, lead temperature, objections, and next action. Speak in the customer's preferred language throughout the closing.`;

export const SARVAM_POST_CALL_PROMPT = `Analyze the complete call transcript between the SalesBuster AI voice assistant and the customer.
Extract customer details, business requirements, sales challenges, objections, purchase intent, conversation sentiment and follow-up requirements.
Return valid JSON only.
Do not invent missing information. Use null for unknown values.
Classify the lead as hot, warm, cold or not_interested based on the customer's expressed interest.
A demo is confirmed only when a successful booking result exists.
Identify the most appropriate next action and generate a concise call summary.
Record communication consent and any do-not-call request.
Use the predefined JSON output schema.`;

export const SARVAM_POST_CALL_SCHEMA = {
  customer_name: null,
  company_name: null,
  phone: null,
  email: null,
  industry: null,
  designation: null,
  preferred_language: "en-IN",
  team_size: null,
  monthly_leads: null,
  current_crm: null,
  lead_sources: [],
  pain_points: [],
  interested_features: [],
  objections: [],
  call_intent: "sales_inquiry",
  lead_temperature: "warm",
  sentiment: "positive",
  purchase_intent: "medium",
  demo_requested: false,
  demo_confirmed: false,
  demo_datetime: null,
  callback_required: false,
  callback_datetime: null,
  whatsapp_consent: null,
  do_not_call: false,
  human_assistance_required: false,
  call_outcome: "interested",
  call_summary: null,
  next_action: null,
};

export const SARVAM_CUSTOM_TOOLS = [
  {
    name: "find_contact",
    method: "GET",
    path: "/api/voice/contacts/lookup",
    description: "Look up an existing contact or lead by phone or email before creating a duplicate or referencing prior inquiries.",
    queryParams: ["phone", "email"],
  },
  {
    name: "create_lead",
    method: "POST",
    path: "/api/voice/leads",
    description: "Create a qualified lead in SalesBuster CRM (duplicate-safe by phone).",
    bodyParams: ["phone", "name", "email", "company", "industry", "designation", "teamSize", "monthlyLeads", "currentCrm", "preferredLanguage", "notes"],
  },
  {
    name: "update_lead",
    method: "PATCH",
    path: "/api/voice/leads/:id",
    description: "Update qualification details, stage/folder, or notes on an existing lead.",
    bodyParams: ["name", "email", "company", "industry", "designation", "teamSize", "monthlyLeads", "currentCrm", "preferredLanguage", "folder", "leadTemperature", "notes", "appendNotes"],
  },
  {
    name: "check_demo_availability",
    method: "GET",
    path: "/api/voice/demo/availability",
    description: "Check available 30-minute IST live demo slots for a given YYYY-MM-DD date.",
    queryParams: ["date"],
  },
  {
    name: "book_demo",
    method: "POST",
    path: "/api/voice/demo/book",
    description: "Book a live SalesBuster product demo slot in IST after confirming availability.",
    bodyParams: ["leadId", "customerName", "customerPhone", "company", "email", "date", "time", "notes"],
  },
  {
    name: "schedule_callback",
    method: "POST",
    path: "/api/voice/callbacks",
    description: "Schedule a sales team callback for a prospect at a preferred IST date and time.",
    bodyParams: ["leadId", "customerName", "customerPhone", "date", "time", "priority", "notes"],
  },
  {
    name: "send_whatsapp",
    method: "POST",
    path: "/api/voice/whatsapp/send",
    description: "Send SalesBuster product details on WhatsApp ONLY when whatsappConsent is true.",
    bodyParams: ["leadId", "phone", "customerName", "whatsappConsent", "message"],
  },
  {
    name: "create_support_ticket",
    method: "POST",
    path: "/api/voice/support/tickets",
    description: "Create a support ticket for an existing customer issue.",
    bodyParams: ["customerName", "customerPhone", "customerEmail", "subject", "category", "priority", "description"],
  },
  {
    name: "transfer_to_human",
    method: "POST",
    path: "/api/voice/transfer",
    description: "Escalate or request a human SalesBuster representative.",
    bodyParams: ["customerPhone", "customerName", "reason"],
  },
  {
    name: "mark_do_not_call",
    method: "POST",
    path: "/api/voice/opt-out",
    description: "Immediately record a customer Do-Not-Call opt-out.",
    bodyParams: ["phone", "reason"],
  },
  {
    name: "save_call_summary",
    method: "POST",
    path: "/api/voice/call-summary",
    description: "Save the structured 29-field post-call analysis JSON to the CRM.",
    bodyParams: Object.keys(SARVAM_POST_CALL_SCHEMA),
  },
  {
    name: "search_knowledge_base",
    method: "GET",
    path: "/api/voice/knowledge-base/search",
    description: "Retrieve verified SalesBuster CRM features, pricing, FAQs, and workflow details from the knowledge base.",
    queryParams: ["query"],
  },
  {
    name: "check_feature_availability",
    method: "GET",
    path: "/api/voice/features/check",
    description: "Verify whether a specific feature or integration is supported, unsupported, or requires sales team confirmation.",
    queryParams: ["feature"],
  },
];

export const SARVAM_SAMVAAD_BUILD_BLUEPRINT = {
  instruction: "Use SARVAM_SYSTEM_PROMPT",
  variables: [
    "existing_lead",
    "lead_id",
    "customer_name",
    "company_name",
    "industry",
    "current_crm",
    "lead_stage",
    "preferred_language",
    "do_not_call",
  ],
  speakersAndVoice: {
    stt: "Sarvam Saaras",
    tts: "Sarvam Bulbul",
    gender: "Female",
    defaultLanguage: "English",
    supportedLanguages: ["English", "Hindi", "Telugu", "Marathi", "Tamil", "Kannada", "Malayalam", "Hinglish", "Telugu-English"],
  },
  hooks: {
    onStart: { method: "POST", path: "/api/voice/hooks/on-start" },
    onEnd: { method: "POST", path: "/api/voice/hooks/on-end" },
  },
  knowledgeBase: "data/salesbuster_kb_2026-12-16.md",
};
