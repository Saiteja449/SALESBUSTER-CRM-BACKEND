import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  findContact,
  createLead,
  updateLead,
  checkDemoAvailability,
  bookDemo,
  scheduleCallback,
  sendWhatsapp,
  createSupportTicket,
  transferToHuman,
  markDoNotCall,
  saveCallSummary,
  sarvamOnStartHook,
  sarvamOnEndHook,
  searchKnowledgeBase,
  checkFeatureAvailability,
} from "../controllers/voiceAgentController.js";
import { voiceAuthMiddleware } from "../middleware/voiceAuthMiddleware.js";
import {
  SARVAM_AGENT_CONFIG,
  SARVAM_CUSTOM_TOOLS,
  SARVAM_POST_CALL_SCHEMA,
} from "../configs/sarvamVoiceAgentSpec.js";
import { toInternationalPhone } from "../utils/phoneUtils.js";

function createMockRes() {
  return {
    statusCode: 200,
    data: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.data = payload;
      return this;
    },
  };
}

function createInMemoryTenantModels() {
  const leads = [];
  const followups = [];
  const optOuts = [];
  const tickets = [];
  const callRecords = [];

  const matchesPhoneQuery = (doc, query) => {
    if (query.$or) return query.$or.some((clause) => matchesPhoneQuery(doc, clause));
    if (query.phoneNormalized?.$in) return query.phoneNormalized.$in.includes(doc.phoneNormalized);
    if (query.phone?.$in) return query.phone.$in.includes(doc.phone);
    if (query.phone?.$regex) return new RegExp(query.phone.$regex).test(doc.phone || "");
    if (query.phoneNormalized?.$regex) return new RegExp(query.phoneNormalized.$regex).test(doc.phoneNormalized || "");
    if (query.phoneNormalized) return doc.phoneNormalized === query.phoneNormalized;
    if (query.phone instanceof RegExp) return query.phone.test(doc.phone);
    if (query.email instanceof RegExp) return query.email.test(doc.email || "");
    return false;
  };

  const wrapQuery = (result) => ({
    lean: async () => result,
    select: () => ({ lean: async () => result }),
  });

  const Lead = {
    findOne: (query) => {
      const found = leads.find((l) => matchesPhoneQuery(l, query)) || null;
      return wrapQuery(found);
    },
    findById: (id) => {
      const found = leads.find((l) => String(l._id) === String(id)) || null;
      return wrapQuery(found);
    },
    create: async (doc) => {
      const created = {
        _id: new mongoose.Types.ObjectId(),
        ...doc,
        phoneNormalized: doc.phoneNormalized || toInternationalPhone(doc.phone),
      };
      leads.push(created);
      return created;
    },
    findByIdAndUpdate: (id, update) => {
      const idx = leads.findIndex((l) => String(l._id) === String(id));
      if (idx === -1) return wrapQuery(null);
      leads[idx] = { ...leads[idx], ...(update.$set || {}) };
      return wrapQuery(leads[idx]);
    },
    updateMany: async (query, update) => {
      let modified = 0;
      for (let i = 0; i < leads.length; i++) {
        if (matchesPhoneQuery(leads[i], query)) {
          leads[i] = { ...leads[i], ...(update.$set || {}) };
          modified++;
        }
      }
      return { modifiedCount: modified };
    },
  };

  const Followup = {
    find: (query) => {
      const matched = followups.filter(
        (f) =>
          (!query.date || f.date === query.date) &&
          (!query.type || f.type === query.type) &&
          (query.done === undefined || f.done === query.done)
      );
      return wrapQuery(matched);
    },
    findOne: (query) => {
      const found =
        followups.find(
          (f) =>
            (!query.date || f.date === query.date) &&
            (!query.time || f.time === query.time) &&
            (!query.type || f.type === query.type) &&
            (query.done === undefined || f.done === query.done)
        ) || null;
      return wrapQuery(found);
    },
    create: async (doc) => {
      const created = { _id: new mongoose.Types.ObjectId(), ...doc };
      followups.push(created);
      return created;
    },
  };

  const WhatsAppOptOut = {
    findOne: (query) => {
      const found =
        optOuts.find((o) =>
          query.phone?.$in ? query.phone.$in.includes(o.phone) : o.phone === query.phone
        ) || null;
      return wrapQuery(found);
    },
    findOneAndUpdate: async (query, update) => {
      const idx = optOuts.findIndex((o) => o.phone === query.phone);
      const next = { ...(idx >= 0 ? optOuts[idx] : {}), ...(update.$set || {}), phone: query.phone };
      if (idx >= 0) optOuts[idx] = next;
      else optOuts.push(next);
      return next;
    },
  };

  const SupportTicket = {
    create: async (doc) => {
      const created = { _id: new mongoose.Types.ObjectId(), ...doc };
      tickets.push(created);
      return created;
    },
  };

  const CallRecord = {
    findOneAndUpdate: (query, update) => {
      const idx = callRecords.findIndex((c) => c.callEventId === query.callEventId);
      const base = idx >= 0 ? callRecords[idx] : { _id: new mongoose.Types.ObjectId(), ...(update.$setOnInsert || {}) };
      const merged = { ...base, ...(update.$set || {}) };
      if (idx >= 0) callRecords[idx] = merged;
      else callRecords.push(merged);
      return wrapQuery(merged);
    },
  };

  const User = {
    findOne: () => wrapQuery(null),
  };

  return {
    models: { Lead, Followup, WhatsAppOptOut, SupportTicket, CallRecord, User },
    stores: { leads, followups, optOuts, tickets, callRecords },
  };
}

const ORG_ID = new mongoose.Types.ObjectId();

test("voiceAuthMiddleware rejects missing authentication key with 401", async () => {
  const req = { headers: {}, query: {}, body: {} };
  const res = createMockRes();
  let nextCalled = false;

  await voiceAuthMiddleware(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
  assert.equal(res.data.code, "VOICE_AUTH_REQUIRED");
});

test("createLead prevents duplicate leads across phone formats", async () => {
  const { models, stores } = createInMemoryTenantModels();

  const req1 = {
    organizationId: ORG_ID,
    tenantModels: models,
    body: { name: "Ravi Kumar", phone: "9876543210", company: "Apex Realty", industry: "Real Estate" },
  };
  const res1 = createMockRes();
  await createLead(req1, res1);

  assert.equal(res1.statusCode, 201);
  assert.equal(res1.data.created, true);
  assert.equal(stores.leads.length, 1);

  const req2 = {
    organizationId: ORG_ID,
    tenantModels: models,
    body: { phone: "+91 98765 43210", teamSize: "15", currentCrm: "Excel" },
  };
  const res2 = createMockRes();
  await createLead(req2, res2);

  assert.equal(res2.statusCode, 200);
  assert.equal(res2.data.created, false);
  assert.equal(res2.data.updated, true);
  assert.equal(stores.leads.length, 1);
  assert.equal(stores.leads[0].teamSize, "15");
  assert.equal(stores.leads[0].currentCrm, "Excel");
});

test("checkDemoAvailability and bookDemo prevent double-booking", async () => {
  const { models } = createInMemoryTenantModels();

  // 2026-12-21 is a Monday (2026-12-20 is Sunday, closed)
  const sundayRes = createMockRes();
  await checkDemoAvailability({ tenantModels: models, query: { date: "2026-12-20" } }, sundayRes);
  assert.equal(sundayRes.statusCode, 200);
  assert.equal(sundayRes.data.availableSlots.length, 0);

  const availReq = { tenantModels: models, query: { date: "2026-12-21" } };
  const availRes = createMockRes();
  await checkDemoAvailability(availReq, availRes);

  assert.equal(availRes.statusCode, 200);
  assert.ok(availRes.data.availableSlots.includes("11:00"));
  assert.ok(!availRes.data.availableSlots.includes("12:00"));

  const bookReq = {
    organizationId: ORG_ID,
    tenantModels: models,
    body: { customerName: "Priya", customerPhone: "9888877777", date: "2026-12-21", time: "11:00" },
  };
  const bookRes = createMockRes();
  await bookDemo(bookReq, bookRes);

  assert.equal(bookRes.statusCode, 201);
  assert.equal(bookRes.data.confirmed, true);

  const doubleBookRes = createMockRes();
  await bookDemo(bookReq, doubleBookRes);

  assert.equal(doubleBookRes.statusCode, 409);
  assert.equal(doubleBookRes.data.confirmed, false);
  assert.ok(!doubleBookRes.data.availableSlots.includes("11:00"));

  // Also accepts `phone` / `name` aliases, DD-MM-YYYY date, and 12-hour AM/PM time
  const aliasBookRes = createMockRes();
  await bookDemo(
    {
      organizationId: ORG_ID,
      tenantModels: models,
      body: { name: "Arjun", phone: "9777766666", date: "21-12-2026", time: "2:30 PM" },
    },
    aliasBookRes
  );
  assert.equal(aliasBookRes.statusCode, 201);
  assert.equal(aliasBookRes.data.confirmed, true);
  assert.equal(aliasBookRes.data.date, "2026-12-21");
  assert.equal(aliasBookRes.data.time, "14:30");
});

test("sendWhatsapp enforces explicit consent and DNC opt-out", async () => {
  const { models } = createInMemoryTenantModels();

  const noConsentRes = createMockRes();
  await sendWhatsapp(
    { organizationId: ORG_ID, tenantModels: models, body: { phone: "9876500001", whatsappConsent: false } },
    noConsentRes
  );
  assert.equal(noConsentRes.statusCode, 400);
  assert.equal(noConsentRes.data.sent, false);

  const dncRes = createMockRes();
  await markDoNotCall(
    { organizationId: ORG_ID, tenantModels: models, body: { phone: "9876500001", reason: "Not interested" } },
    dncRes
  );
  assert.equal(dncRes.statusCode, 200);
  assert.equal(dncRes.data.optedOut, true);

  const blockedWaRes = createMockRes();
  await sendWhatsapp(
    { organizationId: ORG_ID, tenantModels: models, body: { phone: "9876500001", whatsappConsent: true } },
    blockedWaRes
  );
  assert.equal(blockedWaRes.statusCode, 403);
  assert.equal(blockedWaRes.data.sent, false);
});

test("saveCallSummary persists 29-field schema and creates callback when needed", async () => {
  const { models, stores } = createInMemoryTenantModels();

  const req = {
    organizationId: ORG_ID,
    tenantModels: models,
    body: {
      callId: "sarvam_test_101",
      customer_name: "Suresh",
      company_name: "Kranthi Homes",
      phone: "9900112233",
      industry: "Real Estate",
      preferred_language: "te-IN",
      lead_temperature: "hot",
      sentiment: "positive",
      purchase_intent: "high",
      demo_requested: true,
      demo_confirmed: false,
      callback_required: true,
      callback_datetime: "2026-12-21T15:00",
      call_outcome: "interested",
      call_summary: "Interested in site-visit reminders and lead routing.",
      next_action: "Call back on 2026-12-21 at 15:00 IST to confirm demo.",
    },
  };
  const res = createMockRes();
  await saveCallSummary(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.data.success, true);
  assert.equal(stores.callRecords.length, 1);
  assert.equal(stores.callRecords[0].aiAnalysis.leadTemperature, "hot");
  assert.equal(stores.followups.length, 1);
  assert.equal(stores.followups[0].date, "2026-12-21");
  assert.equal(stores.followups[0].time, "15:00");
});

test("createSupportTicket, scheduleCallback, transferToHuman, updateLead, and findContact work end-to-end", async () => {
  const { models, stores } = createInMemoryTenantModels();

  const leadRes = createMockRes();
  await createLead(
    { organizationId: ORG_ID, tenantModels: models, body: { name: "Meena", phone: "9123456789" } },
    leadRes
  );
  const leadId = leadRes.data.leadId;

  const updRes = createMockRes();
  await updateLead(
    { organizationId: ORG_ID, tenantModels: models, params: { id: leadId }, body: { industry: "Education", appendNotes: true, notes: "Counselor team of 8" } },
    updRes
  );
  assert.equal(updRes.statusCode, 200);
  assert.equal(updRes.data.lead.industry, "Education");

  const lookupRes = createMockRes();
  await findContact({ organizationId: ORG_ID, tenantModels: models, query: { phone: "+91 91234 56789" } }, lookupRes);
  assert.equal(lookupRes.statusCode, 200);
  assert.equal(lookupRes.data.found, true);

  const cbRes = createMockRes();
  await scheduleCallback(
    { organizationId: ORG_ID, tenantModels: models, body: { customerPhone: "9123456789", date: "2026-12-22", time: "16:00" } },
    cbRes
  );
  assert.equal(cbRes.statusCode, 201);

  const ticketRes = createMockRes();
  await createSupportTicket(
    {
      organizationId: ORG_ID,
      organization: { name: "SalesBuster" },
      tenantModels: models,
      body: { customerName: "Meena", customerPhone: "9123456789", subject: "Call recording permission issue", category: "call_recording", description: "Recording not visible on Android 15" },
    },
    ticketRes
  );
  assert.equal(ticketRes.statusCode, 201);
  assert.equal(stores.tickets[0].category, "call_recording");

  const trRes = createMockRes();
  await transferToHuman(
    { organizationId: ORG_ID, tenantModels: models, body: { customerPhone: "9123456789", reason: "Needs custom enterprise quote" } },
    trRes
  );
  assert.equal(trRes.statusCode, 200);
  assert.equal(trRes.data.transferred, true);
  assert.equal(trRes.data.supportContact.email, "info@salesbuster.ai");
});

test("Sarvam spec exports 13 custom tools and 29 post-call schema fields", () => {
  assert.equal(SARVAM_AGENT_CONFIG.persona, "Ananya");
  assert.equal(SARVAM_CUSTOM_TOOLS.length, 13);
  assert.equal(Object.keys(SARVAM_POST_CALL_SCHEMA).length, 29);
});

test("searchKnowledgeBase and checkFeatureAvailability return grounded responses", async () => {
  const kbRes = createMockRes();
  await searchKnowledgeBase({ query: { query: "lead management" } }, kbRes);
  assert.equal(kbRes.statusCode, 200);
  assert.ok(kbRes.data.results.length > 0);

  const supRes = createMockRes();
  await checkFeatureAvailability({ query: { feature: "follow-up reminders" } }, supRes);
  assert.equal(supRes.statusCode, 200);
  assert.equal(supRes.data.supported, true);

  const unsupRes = createMockRes();
  await checkFeatureAvailability({ query: { feature: "in-built invoicing" } }, unsupRes);
  assert.equal(unsupRes.statusCode, 200);
  assert.equal(unsupRes.data.supported, false);
  assert.equal(unsupRes.data.status, "unsupported");
});

test("Sarvam On-Start and On-End lifecycle hooks return personalization variables and persist call summary", async () => {
  const { models, stores } = createInMemoryTenantModels();

  const leadRes = createMockRes();
  await createLead(
    { organizationId: ORG_ID, tenantModels: models, body: { name: "Kiran", phone: "9848012345", company: "EduSpark", industry: "Education" } },
    leadRes
  );

  const onStartRes = createMockRes();
  await sarvamOnStartHook(
    { organizationId: ORG_ID, tenantModels: models, body: { user_phone_number: "+919848012345" } },
    onStartRes
  );
  assert.equal(onStartRes.statusCode, 200);
  assert.equal(onStartRes.data.variables.existing_lead, true);
  assert.equal(onStartRes.data.variables.customer_name, "Kiran");
  assert.equal(onStartRes.data.variables.company_name, "EduSpark");
  assert.equal(onStartRes.data.variables.do_not_call, false);

  const onEndRes = createMockRes();
  await sarvamOnEndHook(
    {
      organizationId: ORG_ID,
      tenantModels: models,
      body: {
        attempt_id: "att_hook_1",
        user_phone_number: "+919848012345",
        post_call_analysis: {
          lead_temperature: "hot",
          sentiment: "positive",
          call_summary: "Asked for counselor follow-up demo.",
        },
      },
    },
    onEndRes
  );
  assert.equal(onEndRes.statusCode, 200);
  assert.equal(stores.callRecords.length, 1);
  assert.equal(stores.callRecords[0].aiAnalysis.leadTemperature, "hot");
});
