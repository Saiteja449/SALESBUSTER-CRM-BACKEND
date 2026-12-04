import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getOrganizationChannelConnectionStatus,
  assertCanConnectChannel,
} from "../services/channelConnectionService.js";

const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const pastDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

const makePaidOrg = (overrides = {}) => ({
  _id: "org_123",
  status: "active",
  isTrial: false,
  isExpired: false,
  subscriptionEndDate: futureDate,
  ...overrides,
});

const makeTrialOrg = (overrides = {}) => ({
  _id: "org_trial",
  status: "active",
  isTrial: true,
  isExpired: false,
  trialEndsAt: futureDate,
  ...overrides,
});

const makeDeps = ({ waAccount = null, igAccount = null } = {}) => ({
  getMasterModels: () => ({
    WAAccount: null,
    InstagramAccount: {
      findOne: async () => igAccount,
    },
  }),
  findActiveWhatsAppAccount: async () => waAccount,
  defaultWAAccount: null,
});

describe("Single App Connection Limit (WhatsApp OR Instagram)", () => {
  it("allows either WhatsApp or Instagram when paid org has no active connection", async () => {
    const org = makePaidOrg();
    const deps = makeDeps();

    const waGate = await assertCanConnectChannel(org, null, "whatsapp", deps);
    const igGate = await assertCanConnectChannel(org, null, "instagram", deps);

    assert.equal(waGate.allowed, true);
    assert.equal(igGate.allowed, true);
    assert.equal(waGate.activeChannel, null);
  });

  it("applies the same single-connection rule for active free trial orgs", async () => {
    const org = makeTrialOrg();
    const depsNoConn = makeDeps();
    const waGate = await assertCanConnectChannel(org, null, "whatsapp", depsNoConn);
    assert.equal(waGate.allowed, true);

    const depsWithWa = makeDeps({ waAccount: { _id: "wa_1", status: "connected" } });
    const igBlocked = await assertCanConnectChannel(org, null, "instagram", depsWithWa);
    assert.equal(igBlocked.allowed, false);
    assert.equal(igBlocked.status, 409);
    assert.equal(igBlocked.code, "CHANNEL_LIMIT_REACHED");
    assert.equal(igBlocked.activeChannel, "whatsapp");
  });

  it("blocks connection when subscription/trial is expired", async () => {
    const expiredOrg = makePaidOrg({ subscriptionEndDate: pastDate });
    const gate = await assertCanConnectChannel(expiredOrg, null, "whatsapp", makeDeps());

    assert.equal(gate.allowed, false);
    assert.equal(gate.status, 403);
    assert.equal(gate.code, "SUBSCRIPTION_REQUIRED");
  });

  it("blocks Instagram when WhatsApp Coexistence is connected, but allows WhatsApp reconnect", async () => {
    const org = makePaidOrg();
    const deps = makeDeps({ waAccount: { _id: "wa_1", status: "connected" } });

    const igGate = await assertCanConnectChannel(org, null, "instagram", deps);
    assert.equal(igGate.allowed, false);
    assert.equal(igGate.status, 409);
    assert.equal(igGate.code, "CHANNEL_LIMIT_REACHED");
    assert.equal(igGate.activeChannel, "whatsapp");

    const waGate = await assertCanConnectChannel(org, null, "whatsapp", deps);
    assert.equal(waGate.allowed, true);
  });

  it("blocks Instagram when WhatsApp Cloud API is configured on organization", async () => {
    const org = makePaidOrg({
      whatsappCloudSettings: { isConfigured: true, phoneNumberId: "123456" },
    });
    const igGate = await assertCanConnectChannel(org, null, "instagram", makeDeps());

    assert.equal(igGate.allowed, false);
    assert.equal(igGate.status, 409);
    assert.equal(igGate.code, "CHANNEL_LIMIT_REACHED");
  });

  it("blocks WhatsApp when Instagram is connected, but allows Instagram switch/reconnect", async () => {
    const org = makePaidOrg();
    const deps = makeDeps({ igAccount: { _id: "ig_1", status: "connected" } });

    const waGate = await assertCanConnectChannel(org, null, "whatsapp", deps);
    assert.equal(waGate.allowed, false);
    assert.equal(waGate.status, 409);
    assert.equal(waGate.code, "CHANNEL_LIMIT_REACHED");
    assert.equal(waGate.activeChannel, "instagram");

    const igGate = await assertCanConnectChannel(org, null, "instagram", deps);
    assert.equal(igGate.allowed, true);
  });

  it("allows connecting the other channel once the active channel is disconnected", async () => {
    const org = makePaidOrg();
    let activeIg = { _id: "ig_1", status: "connected" };
    const deps = {
      getMasterModels: () => ({
        WAAccount: null,
        InstagramAccount: { findOne: async () => activeIg },
      }),
      findActiveWhatsAppAccount: async () => null,
      defaultWAAccount: null,
    };

    const blocked = await assertCanConnectChannel(org, null, "whatsapp", deps);
    assert.equal(blocked.allowed, false);

    // Simulate disconnect
    activeIg = null;
    const status = await getOrganizationChannelConnectionStatus(org, null, deps);
    assert.equal(status.activeChannel, null);

    const allowed = await assertCanConnectChannel(org, null, "whatsapp", deps);
    assert.equal(allowed.allowed, true);
  });

  it("allows connecting both WhatsApp and Instagram when extraAppConnections is active via entitlement", async () => {
    const org = makePaidOrg({
      addonEntitlements: [
        {
          addonId: "extra_app_connections",
          startsAt: pastDate,
          expiresAt: futureDate,
          source: "payment",
        },
      ],
    });

    const depsWithWa = makeDeps({ waAccount: { _id: "wa_1", status: "connected" } });
    const igGate = await assertCanConnectChannel(org, null, "instagram", depsWithWa);
    assert.equal(igGate.allowed, true);
    assert.equal(igGate.hasExtraAppConnections, true);

    const depsWithIg = makeDeps({ igAccount: { _id: "ig_1", status: "connected" } });
    const waGate = await assertCanConnectChannel(org, null, "whatsapp", depsWithIg);
    assert.equal(waGate.allowed, true);
    assert.equal(waGate.hasExtraAppConnections, true);
  });

  it("allows connecting both channels when legacy addons.extraAppConnections flag is true", async () => {
    const org = makePaidOrg({
      addons: { extraAppConnections: true },
    });
    const depsWithWa = makeDeps({ waAccount: { _id: "wa_1", status: "connected" } });
    const igGate = await assertCanConnectChannel(org, null, "instagram", depsWithWa);
    assert.equal(igGate.allowed, true);
    assert.equal(igGate.hasExtraAppConnections, true);
  });

  it("re-enforces 1-app limit when extra_app_connections entitlement is expired", async () => {
    const org = makePaidOrg({
      addons: { extraAppConnections: true },
      addonEntitlements: [
        {
          addonId: "extra_app_connections",
          startsAt: pastDate,
          expiresAt: pastDate,
          source: "payment",
        },
      ],
    });
    const depsWithWa = makeDeps({ waAccount: { _id: "wa_1", status: "connected" } });
    const igGate = await assertCanConnectChannel(org, null, "instagram", depsWithWa);
    assert.equal(igGate.allowed, false);
    assert.equal(igGate.status, 409);
    assert.equal(igGate.code, "CHANNEL_LIMIT_REACHED");
  });
});
