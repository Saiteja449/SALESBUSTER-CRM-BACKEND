import test from "node:test";
import assert from "node:assert/strict";
import Lead from "../../models/Lead.js";
import {
  resolveLeadStatus,
  getEffectiveServices,
  getEffectiveQualificationFields,
  applyLeadDefaults,
} from "../../services/orgCustomization/leadConfigResolver.js";
import { dispatchAutomationEvent } from "../../services/orgCustomization/automationEngine.js";
import { computeSalesInsights } from "../../services/orgCustomization/orgCustomizationService.js";

test("Lead schema accepts custom status strings, statusKey, statusCategory, and followupType", () => {
  const lead = new Lead({
    name: "Custom Status Lead",
    phone: "9876543210",
    status: "Site Visit Scheduled",
    statusKey: "site_visit_scheduled",
    statusCategory: "followup",
    followupType: "Call",
  });
  const err = lead.validateSync();
  assert.equal(err, undefined);
  assert.equal(lead.status, "Site Visit Scheduled");
  assert.equal(lead.statusKey, "site_visit_scheduled");
  assert.equal(lead.statusCategory, "followup");
  assert.equal(lead.followupType, "Call");
});

test("resolveLeadStatus matches custom org statuses and rejects unknown statuses", async () => {
  const tenantModels = {
    CrmLeadStatus: {
      find: () => ({
        sort: () => ({
          lean: async () => [
            { key: "new", label: "New", category: "new", mapToLegacyStatus: "New", color: "#3b82f6" },
            { key: "site_visit", label: "Site Visit Scheduled", category: "followup", mapToLegacyStatus: "Follow Up", color: "#8b5cf6" },
            { key: "deal_closed", label: "Deal Closed", category: "won", mapToLegacyStatus: "Converted", color: "#10b981" },
          ],
        }),
      }),
    },
  };

  const org = { _id: "org123" };
  const byLabel = await resolveLeadStatus(tenantModels, org, "Site Visit Scheduled");
  assert.equal(byLabel.matched, true);
  assert.equal(byLabel.statusKey, "site_visit");
  assert.equal(byLabel.statusCategory, "followup");

  const byKey = await resolveLeadStatus(tenantModels, org, "deal_closed");
  assert.equal(byKey.matched, true);
  assert.equal(byKey.status, "Deal Closed");
  assert.equal(byKey.statusCategory, "won");

  const unknown = await resolveLeadStatus(tenantModels, org, "Nonexistent Status");
  assert.equal(unknown.matched, false);
  assert.deepEqual(unknown.allowedLabels, ["New", "Site Visit Scheduled", "Deal Closed"]);
});

test("getEffectiveServices merges CrmServiceConfig over Organization.aiSettings.services", async () => {
  const org = {
    _id: "org123",
    aiSettings: {
      services: [
        { name: "Solar Panel", description: "Legacy desc", keywords: ["solar"] },
      ],
    },
  };
  const tenantModels = {
    CrmServiceConfig: {
      find: () => ({
        sort: () => ({
          lean: async () => [
            {
              key: "solar_panel",
              name: "Solar Panel",
              welcomeTemplateName: "solar_welcome_v2",
              defaultPipelineId: "pipe1",
              defaultStageKey: "qualified",
              isActive: true,
            },
          ],
        }),
      }),
    },
  };

  const services = await getEffectiveServices(tenantModels, org);
  assert.equal(services.length, 1);
  assert.equal(services[0].welcomeTemplateName, "solar_welcome_v2");
  assert.equal(services[0].defaultPipelineId, "pipe1");
  assert.equal(services[0].defaultStageKey, "qualified");
  assert.deepEqual(services[0].keywords, ["solar"]);
});

test("getEffectiveQualificationFields deduplicates default aliases and includes AI-enabled custom fields", async () => {
  const org = {
    _id: "org123",
    aiSettings: {
      qualificationFields: [
        { key: "cityAndArea", label: "City & Area", type: "string" },
        { key: "primaryIntent", label: "Primary Intent", type: "string" },
        { key: "urgencyLevel", label: "Urgency Level", type: "select" },
        { key: "propertySize", label: "Property Size", type: "string" },
      ],
    },
  };
  const tenantModels = {
    CrmFieldDefinition: {
      find: () => ({
        lean: async () => [
          {
            _id: "f1",
            internalName: "budget_range",
            label: "Budget Range",
            storageType: "number",
            fieldType: "number",
            aiExtractionConfig: { enabled: true, extractionHint: "Customer budget in INR" },
          },
        ],
      }),
    },
    CrmFieldOption: {
      find: () => ({ sort: () => ({ lean: async () => [] }) }),
    },
  };

  const fields = await getEffectiveQualificationFields(tenantModels, org);
  const keys = fields.map((f) => f.key);
  assert.ok(!keys.includes("cityAndArea"), "should deduplicate cityAndArea against base city field");
  assert.ok(!keys.includes("primaryIntent"), "should deduplicate primaryIntent against base intent field");
  assert.ok(!keys.includes("urgencyLevel"), "should deduplicate urgencyLevel against base urgency field");
  assert.ok(keys.includes("propertySize"), "should preserve non-alias legacy qualification field");
  assert.ok(keys.includes("budget_range"), "should include AI-enabled custom field");
});

test("applyLeadDefaults assigns org default status and service-specific pipeline", async () => {
  const tenantModels = {
    CrmLeadStatus: {
      find: () => ({
        sort: () => ({
          lean: async () => [
            { key: "new", label: "Fresh Lead", category: "new", mapToLegacyStatus: "New" },
          ],
        }),
      }),
    },
    CrmServiceConfig: {
      findOne: () => ({
        lean: async () => ({
          key: "solar_panel",
          defaultPipelineId: "pipe_solar",
          defaultStageKey: "discovery",
        }),
      }),
    },
    CrmPipeline: {
      findOne: () => ({ lean: async () => null }),
    },
  };

  const leadData = { service: "Solar Panel" };
  await applyLeadDefaults({ leadData, tenantModels, organization: { _id: "org123" } });
  assert.equal(leadData.status, "Fresh Lead");
  assert.equal(leadData.statusKey, "new");
  assert.equal(leadData.statusCategory, "new");
  assert.equal(leadData.pipelineId, "pipe_solar");
  assert.equal(leadData.stageKey, "discovery");
});

test("dispatchAutomationEvent respects opt-out and executes matching create_followup rule", async () => {
  const createdFollowups = [];
  const loggedActivities = [];
  const tenantModels = {
    CrmAutomationRule: {
      find: () => ({
        lean: async () => [
          {
            _id: "r1",
            name: "Skip opted out WhatsApp",
            trigger: "lead_created",
            actionType: "send_whatsapp_template",
            respectOptOut: true,
            isActive: true,
          },
          {
            _id: "r2",
            name: "Auto follow-up on lead created",
            trigger: "lead_created",
            actionType: "create_followup",
            actionPayload: { notes: "Call {{lead.name}}", type: "Call" },
            delayMinutes: 15,
            isActive: true,
          },
        ],
      }),
    },
    Followup: {
      create: async (doc) => createdFollowups.push(doc),
    },
    CrmLeadActivity: {
      create: async (doc) => loggedActivities.push(doc),
    },
  };

  const result = await dispatchAutomationEvent({
    eventType: "lead_created",
    lead: { _id: "lead1", name: "Ravi", phone: "9876543210", isOptedOut: true, status: "New" },
    tenantModels,
    organization: { _id: "org123", name: "Acme", timezone: "Asia/Kolkata" },
  });

  assert.equal(result.matched, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.executed, 1);
  assert.equal(createdFollowups.length, 1);
  assert.equal(createdFollowups[0].notes, "Call Ravi");
  assert.equal(loggedActivities.length, 1);
});

test("computeSalesInsights counts custom won statusCategory as converted", () => {
  const insights = computeSalesInsights({
    leads: [
      { status: "Deal Closed", statusCategory: "won", createdAt: new Date().toISOString() },
      { status: "New", statusCategory: "new", createdAt: new Date().toISOString() },
    ],
    followups: [],
  });
  assert.equal(insights.totalLeads, 2);
  assert.equal(insights.convertedLeads, 1);
  assert.equal(insights.conversionRate, 50);
});
