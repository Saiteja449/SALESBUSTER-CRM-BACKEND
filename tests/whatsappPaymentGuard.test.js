import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkWabaPaymentStatus,
  isMetaPaymentError,
  META_BILLING_SETTINGS_URL,
} from "../services/whatsappCloudService.js";
import {
  getMetaPaymentStatus,
  markMetaPaymentMissing,
  assertMetaPaymentReady,
} from "../services/whatsappPaymentGuardService.js";
import { encryptApiKey } from "../utils/encryption.js";

process.env.ENCRYPTION_KEY =
  process.env.ENCRYPTION_KEY || "test-encryption-key-for-unit-tests";

describe("Meta WhatsApp payment method detection", () => {
  it("recognizes Meta payment error codes 131042 and 141006", () => {
    assert.equal(isMetaPaymentError({ error_code: 141006 }), true);
    assert.equal(isMetaPaymentError({ meta: { code: 131042 } }), true);
    assert.equal(isMetaPaymentError({ message: "Business eligibility payment issue" }), true);
    assert.equal(isMetaPaymentError({ meta: { code: 131026, message: "Undeliverable" } }), false);
  });

  it("maps health_status error_code 141006 to status 'missing'", async () => {
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        health_status: {
          can_send_message: "BLOCKED",
          entities: [
            {
              entity_type: "WABA",
              can_send_message: "BLOCKED",
              errors: [
                {
                  error_code: 141006,
                  error_description: "There is an error with the payment method.",
                },
              ],
            },
          ],
        },
      }),
    });

    const result = await checkWabaPaymentStatus({
      phoneNumberId: "123456789",
      accessToken: "test-token",
      fetchImpl: mockFetch,
    });

    assert.equal(result.status, "missing");
    assert.equal(result.hasPaymentMethod, false);
    assert.equal(result.errorCode, 141006);
    assert.equal(result.billingUrl, META_BILLING_SETTINGS_URL);
  });

  it("maps health_status can_send_message AVAILABLE to status 'active'", async () => {
    const mockFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        health_status: {
          can_send_message: "AVAILABLE",
          entities: [{ entity_type: "WABA", can_send_message: "AVAILABLE" }],
        },
      }),
    });

    const result = await checkWabaPaymentStatus({
      phoneNumberId: "123456789",
      accessToken: "test-token",
      fetchImpl: mockFetch,
    });

    assert.equal(result.status, "active");
    assert.equal(result.hasPaymentMethod, true);
    assert.equal(result.errorCode, null);
  });

  it("respects 10-minute cache TTL and bypasses cache on forceRefresh", async () => {
    let calls = 0;
    const mockCheck = async () => {
      calls++;
      return {
        status: "active",
        hasPaymentMethod: true,
        errorCode: null,
        errorMessage: "",
        checkedAt: new Date(),
      };
    };

    const org = {
      _id: "org_1",
      whatsappCloudSettings: {
        isConfigured: true,
        phoneNumberId: "123",
        accessTokenEncrypted: encryptApiKey("secret-token"),
        paymentStatus: "missing",
        paymentErrorCode: 141006,
        paymentErrorMessage: "No payment method",
        paymentCheckedAt: new Date(),
      },
    };

    const updates = [];
    const MockOrg = {
      findByIdAndUpdate: async (id, update) => {
        updates.push({ id, update });
      },
    };

    const cached = await getMetaPaymentStatus(org, {
      forceRefresh: false,
      checkFn: mockCheck,
      OrganizationModel: MockOrg,
    });
    assert.equal(cached.paymentStatus, "missing");
    assert.equal(calls, 0);

    const refreshed = await getMetaPaymentStatus(org, {
      forceRefresh: true,
      checkFn: mockCheck,
      OrganizationModel: MockOrg,
    });
    assert.equal(refreshed.paymentStatus, "active");
    assert.equal(calls, 1);
    assert.equal(updates.length, 1);
  });

  it("assertMetaPaymentReady blocks when missing and allows when unknown or active", async () => {
    const missingOrg = {
      _id: "org_missing",
      whatsappCloudSettings: {
        isConfigured: true,
        phoneNumberId: "123",
        accessTokenEncrypted: encryptApiKey("secret-token"),
        paymentStatus: "missing",
        paymentCheckedAt: new Date(),
      },
    };

    const gate = await assertMetaPaymentReady(missingOrg);
    assert.equal(gate.allowed, false);
    assert.equal(gate.code, "META_PAYMENT_REQUIRED");
    assert.equal(gate.billingUrl, META_BILLING_SETTINGS_URL);

    const unconfiguredOrg = { _id: "org_unconf", whatsappCloudSettings: { isConfigured: false } };
    const unconfGate = await assertMetaPaymentReady(unconfiguredOrg);
    assert.equal(unconfGate.allowed, true);
  });

  it("markMetaPaymentMissing updates Organization and emits Socket.IO event", async () => {
    let savedUpdate = null;
    const emitted = [];
    const MockOrg = {
      findByIdAndUpdate: async (id, update) => {
        savedUpdate = { id, update };
      },
    };
    const mockIO = {
      to: (room) => ({
        emit: (event, payload) => emitted.push({ room, event, payload }),
      }),
    };

    await markMetaPaymentMissing("org_42", {
      errorCode: 131042,
      errorMessage: "Payment method required",
      OrganizationModel: MockOrg,
      ioInstance: mockIO,
    });

    assert.equal(savedUpdate.id, "org_42");
    assert.equal(savedUpdate.update.$set["whatsappCloudSettings.paymentStatus"], "missing");
    assert.equal(savedUpdate.update.$set["whatsappCloudSettings.paymentErrorCode"], 131042);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].room, "org_org_42_admins");
    assert.equal(emitted[0].event, "whatsapp_payment_status_updated");
    assert.equal(emitted[0].payload.paymentStatus, "missing");
  });
});
