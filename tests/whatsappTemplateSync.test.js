import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  resolveActiveWabaId,
  syncTemplatesForWaba,
  pauseCampaignsForWabaMismatch,
} from "../services/whatsappTemplateSyncService.js";
import { getTemplates } from "../controllers/whatsappCloudController.js";

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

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

describe("WhatsApp Template WABA Scoping & Sync", () => {
  it("resolveActiveWabaId prioritizes waAccount, then configured org, else empty", () => {
    assert.equal(
      resolveActiveWabaId(
        { whatsappCloudSettings: { isConfigured: true, wabaId: "waba_org" } },
        { wabaId: "waba_acc" }
      ),
      "waba_acc"
    );
    assert.equal(
      resolveActiveWabaId({ whatsappCloudSettings: { isConfigured: true, wabaId: "waba_org" } }),
      "waba_org"
    );
    assert.equal(
      resolveActiveWabaId({ whatsappCloudSettings: { isConfigured: false, wabaId: "waba_old" } }),
      ""
    );
    assert.equal(resolveActiveWabaId(null, null), "");
  });

  it("syncTemplatesForWaba upserts new templates and deactivates removed ones only for that WABA", async () => {
    const store = [
      { _id: "1", wabaId: "waba_new", name: "stale_tpl", language: "en_US", isActive: true },
      { _id: "2", wabaId: "waba_old", name: "old_waba_tpl", language: "en_US", isActive: true },
    ];

    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            id: "meta_100",
            name: "welcome_new",
            language: "en_US",
            category: "MARKETING",
            status: "APPROVED",
            components: [{ type: "BODY", text: "Hi {{1}}" }],
          },
        ],
        paging: {},
      }),
    });

    const mockTemplateModel = {
      async findOneAndUpdate(query, update) {
        assert.equal(query.wabaId, "waba_new");
        assert.equal(query.name, "welcome_new");
        assert.equal(update.$set.wabaId, "waba_new");
        assert.equal(update.$set.isActive, true);
        const doc = { _id: "3", ...update.$set };
        store.push(doc);
        return doc;
      },
      find(query) {
        const matched = store.filter(
          (d) =>
            (query.wabaId === undefined || d.wabaId === query.wabaId) &&
            (query.isActive === undefined || d.isActive === query.isActive)
        );
        return {
          select: () => ({
            lean: async () => matched,
          }),
        };
      },
      async updateMany(query, update) {
        let modifiedCount = 0;
        const ids = new Set(query._id.$in);
        for (const doc of store) {
          if (ids.has(doc._id)) {
            Object.assign(doc, update.$set);
            modifiedCount++;
          }
        }
        return { modifiedCount };
      },
    };

    const result = await syncTemplatesForWaba({
      organizationId: null,
      wabaId: "waba_new",
      accessToken: "fake_token",
      tenantModels: { WhatsAppTemplate: mockTemplateModel },
      emitSocket: false,
    });

    assert.equal(result.count, 1);
    assert.equal(result.deactivatedCount, 1);
    assert.equal(store.find((d) => d._id === "1").isActive, false);
    assert.equal(store.find((d) => d._id === "2").isActive, true); // other WABA untouched
    assert.equal(store.find((d) => d._id === "3").isActive, true);
  });

  it("pauseCampaignsForWabaMismatch queries only active/scheduled campaigns with a different wabaId", async () => {
    let capturedQuery = null;
    let capturedUpdate = null;

    const result = await pauseCampaignsForWabaMismatch({
      organizationId: "org_1",
      activeWabaId: "waba_2",
      tenantModels: {
        WhatsAppCampaign: {
          async updateMany(query, update) {
            capturedQuery = query;
            capturedUpdate = update;
            return { modifiedCount: 2 };
          },
        },
      },
    });

    assert.equal(result.pausedCount, 2);
    assert.deepEqual(capturedQuery.status.$in, ["Scheduled", "Queued", "Running"]);
    assert.deepEqual(capturedQuery.wabaId.$nin, ["", "waba_2"]);
    assert.equal(capturedUpdate.$set.status, "Paused");
  });

  it("getTemplates returns empty array when disconnected and scopes by active wabaId when connected", async () => {
    const resDisconnected = createMockRes();
    await getTemplates(
      {
        organization: { whatsappCloudSettings: { isConfigured: false, wabaId: "waba_old" } },
        query: {},
        tenantModels: {
          WhatsAppTemplate: {
            find() {
              throw new Error("Should not query DB when disconnected");
            },
          },
        },
      },
      resDisconnected
    );
    assert.equal(resDisconnected.statusCode, 200);
    assert.deepEqual(resDisconnected.data.data, []);

    let capturedFilter = null;
    const resConnected = createMockRes();
    await getTemplates(
      {
        organization: { whatsappCloudSettings: { isConfigured: true, wabaId: "waba_active" } },
        query: {},
        tenantModels: {
          WhatsAppTemplate: {
            find(filter) {
              capturedFilter = filter;
              return { sort: async () => [{ name: "active_tpl", wabaId: "waba_active" }] };
            },
          },
        },
      },
      resConnected
    );
    assert.equal(resConnected.statusCode, 200);
    assert.equal(capturedFilter.wabaId, "waba_active");
    assert.equal(capturedFilter.isActive, true);
    assert.equal(resConnected.data.data.length, 1);
  });
});
