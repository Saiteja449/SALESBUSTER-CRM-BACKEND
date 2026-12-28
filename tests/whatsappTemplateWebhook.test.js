import test from "node:test";
import assert from "node:assert/strict";
import {
  getApprovedTemplatesForWebhook,
  sendTemplateByWebhook,
} from "../controllers/whatsappController.js";

const createMockRes = () => ({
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
});

const makeOrg = (overrides = {}) => ({
  _id: "org_test_123",
  name: "Acme Solar",
  webhookKey: "sb_whk_test_secret",
  whatsappCloudSettings: {
    isConfigured: true,
    wabaId: "waba_123",
    phoneNumberId: "phone_123",
    accessTokenEncrypted: "enc_token",
    ...overrides.whatsappCloudSettings,
  },
  ...overrides,
});

test("getApprovedTemplatesForWebhook: returns 401 when organization context is missing", async () => {
  const req = { headers: {} };
  const res = createMockRes();
  await getApprovedTemplatesForWebhook(req, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.data.success, false);
  assert.equal(res.data.code, "WEBHOOK_AUTH_REQUIRED");
});

test("getApprovedTemplatesForWebhook: returns friendly empty response when WABA is not connected", async () => {
  const req = {
    organization: makeOrg({
      whatsappCloudSettings: { isConfigured: false, wabaId: "" },
    }),
    tenantModels: {},
  };
  const res = createMockRes();
  await getApprovedTemplatesForWebhook(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.data.success, true);
  assert.equal(res.data.count, 0);
  assert.match(res.data.message, /not connected/i);
});

test("getApprovedTemplatesForWebhook: formats approved templates with header and variable metadata", async () => {
  const templates = [
    {
      name: "proposal_pdf",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      isActive: true,
      components: [
        { type: "HEADER", format: "DOCUMENT" },
        { type: "BODY", text: "Hi {{1}}, your proposal for {{2}} is attached." },
        { type: "FOOTER", text: "Reply STOP to opt out." },
      ],
      variableCount: 2,
      variableNames: ["Customer Name", "Plan"],
    },
  ];

  const req = {
    organization: makeOrg(),
    tenantModels: {
      WhatsAppTemplate: {
        find: () => ({
          select: () => ({
            sort: () => ({
              lean: async () => templates,
            }),
          }),
        }),
      },
    },
  };
  const res = createMockRes();
  await getApprovedTemplatesForWebhook(req, res);

  assert.equal(res.statusCode, 200);
  assert.equal(res.data.success, true);
  assert.equal(res.data.count, 1);
  assert.equal(res.data.data[0].headerFormat, "DOCUMENT");
  assert.equal(res.data.data[0].requiresHeaderMedia, true);
  assert.equal(res.data.data[0].variableCount, 2);
});

test("sendTemplateByWebhook: validates recipient phone and templateName", async () => {
  const req1 = { organization: makeOrg(), body: { templateName: "hello" }, tenantModels: {} };
  const res1 = createMockRes();
  await sendTemplateByWebhook(req1, res1);
  assert.equal(res1.statusCode, 400);
  assert.equal(res1.data.code, "RECIPIENT_REQUIRED");

  const req2 = { organization: makeOrg(), body: { phone: "9876543210" }, tenantModels: {} };
  const res2 = createMockRes();
  await sendTemplateByWebhook(req2, res2);
  assert.equal(res2.statusCode, 400);
  assert.equal(res2.data.code, "TEMPLATE_NAME_REQUIRED");

  const req3 = { organization: makeOrg(), body: { phone: "123", templateName: "hello" }, tenantModels: {} };
  const res3 = createMockRes();
  await sendTemplateByWebhook(req3, res3);
  assert.equal(res3.statusCode, 400);
  assert.equal(res3.data.code, "INVALID_PHONE");
});

test("sendTemplateByWebhook: returns 404 when lead missing and createLeadIfMissing is false", async () => {
  const req = {
    organization: makeOrg(),
    body: {
      phone: "9876543210",
      templateName: "welcome_tpl",
      createLeadIfMissing: false,
    },
    tenantModels: {
      Lead: { findById: async () => null, findOne: async () => null },
      Message: {},
      Conversation: {},
    },
  };
  const res = createMockRes();
  await sendTemplateByWebhook(req, res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.data.code, "LEAD_NOT_FOUND");
  assert.match(res.data.message, /Converted/i);
});

test("sendTemplateByWebhook: auto-creates missing lead with status 'Converted' and enforces DOCUMENT headerMediaUrl", async () => {
  let createdLead = null;
  const req = {
    organization: makeOrg(),
    body: {
      phone: "9876543210",
      recipientName: "Priya",
      templateName: "proposal_pdf",
      languageCode: "en_US",
      variables: ["Priya"],
    },
    tenantModels: {
      Lead: {
        findById: async () => null,
        findOne: async () => null,
        create: async (doc) => {
          createdLead = { _id: "lead_new_1", ...doc };
          return createdLead;
        },
      },
      Message: {},
      Conversation: {},
      WhatsAppTemplate: {
        findOne: async () => ({
          name: "proposal_pdf",
          language: "en_US",
          wabaId: "waba_123",
          status: "APPROVED",
          isActive: true,
          components: [
            { type: "HEADER", format: "DOCUMENT" },
            { type: "BODY", text: "Hi {{1}}, see attached." },
          ],
          variableCount: 1,
        }),
      },
    },
  };
  const res = createMockRes();
  await sendTemplateByWebhook(req, res);

  assert.ok(createdLead, "expected lead to be auto-created");
  assert.equal(createdLead.status, "Converted");
  assert.equal(createdLead.name, "Priya");
  assert.equal(res.statusCode, 400);
  assert.equal(res.data.code, "HEADER_MEDIA_REQUIRED");
  assert.match(res.data.message, /DOCUMENT header/i);
});

test("sendTemplateByWebhook: rejects non-http(s) headerMediaUrl with INVALID_HEADER_MEDIA_URL", async () => {
  const req = {
    organization: makeOrg(),
    body: {
      phone: "9876543210",
      templateName: "proposal_pdf",
      languageCode: "en_US",
      variables: ["Priya"],
      headerMediaUrl: "ftp://example.com/proposal.pdf",
    },
    tenantModels: {
      Lead: {
        findById: async () => null,
        findOne: async () => ({ _id: "lead_1", name: "Priya", phone: "9876543210", status: "Converted" }),
      },
      Message: {},
      Conversation: {},
      WhatsAppTemplate: {
        findOne: async () => ({
          name: "proposal_pdf",
          language: "en_US",
          wabaId: "waba_123",
          status: "APPROVED",
          isActive: true,
          components: [
            { type: "HEADER", format: "DOCUMENT" },
            { type: "BODY", text: "Hi {{1}}, see attached." },
          ],
          variableCount: 1,
        }),
      },
    },
  };
  const res = createMockRes();
  await sendTemplateByWebhook(req, res);

  assert.equal(res.statusCode, 400);
  assert.equal(res.data.code, "INVALID_HEADER_MEDIA_URL");
  assert.match(res.data.message, /http:\/\/ or https:\/\//i);
});
