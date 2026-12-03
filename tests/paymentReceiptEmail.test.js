import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPaymentReceiptEmailPayload } from "../helpers/emailHelper.js";
import Organization from "../models/Organization.js";

const sampleOrder = {
  orderId: "sb_ord_123456_1700000000_abcdef",
  orderAmount: 21222.3,
  baseAmount: 17985,
  gstAmount: 3237.3,
  gstRate: 0.18,
  orderCurrency: "INR",
  purpose: "subscription",
  planId: "quarterly",
  customerDetails: {
    customerName: "Acme Corp",
    customerEmail: "owner@acmecorp.com",
    customerPhone: "9876543210",
  },
  paymentDetails: {
    cfPaymentId: "cf_pay_123",
    paymentMethod: "upi",
    paymentTime: "2026-11-28T10:00:00Z",
  },
};

const sampleOrg = {
  name: "Acme Workspace",
  email: "owner@acmecorp.com",
  subscriptionEndDate: "2027-02-28T00:00:00Z",
};

test("initial account provisioning email includes credentials, temporary password, and CRM link", () => {
  const payload = buildPaymentReceiptEmailPayload({
    order: sampleOrder,
    organization: sampleOrg,
    temporaryPassword: "TempPass#2026",
    isNewAccount: true,
    loginUrl: "https://betaapp.salesbuster.ai/",
  });

  assert.equal(payload.showInitialCredentials, true);
  assert.match(payload.htmlMessage, /CRM Access Credentials/);
  assert.match(payload.htmlMessage, /Temporary Password:/);
  assert.match(payload.htmlMessage, /TempPass#2026/);
  assert.match(payload.htmlMessage, /https:\/\/betaapp\.salesbuster\.ai\//);
  assert.match(payload.message, /TempPass#2026/);
  assert.equal(payload.attachments.length, 1);
});

test("repeat order and admin invoice resend emails omit credentials and password-reset block while keeping CRM link", () => {
  const repeatOrder = {
    ...sampleOrder,
    purpose: "addon",
    addonType: "bi_analyst",
    notes: "AI Business Intelligence Analyst",
  };

  for (const params of [
    {
      order: repeatOrder,
      organization: sampleOrg,
      temporaryPassword: null,
      isNewAccount: false,
      loginUrl: "https://betaapp.salesbuster.ai/",
    },
    {
      // Even if a caller accidentally passes a password when isNewAccount is false
      order: repeatOrder,
      organization: sampleOrg,
      temporaryPassword: "ShouldNotAppearPassword",
      isNewAccount: false,
      loginUrl: "https://betaapp.salesbuster.ai/",
    },
    {
      // Admin invoice resend
      order: sampleOrder,
      organization: sampleOrg,
      temporaryPassword: null,
      isNewAccount: false,
      loginUrl: "https://salesbuster.ai/beta",
    },
  ]) {
    const payload = buildPaymentReceiptEmailPayload(params);
    assert.equal(payload.showInitialCredentials, false);
    assert.doesNotMatch(payload.htmlMessage, /CRM Access Credentials/);
    assert.doesNotMatch(payload.htmlMessage, /Temporary Password/);
    assert.doesNotMatch(payload.htmlMessage, /Forgot Password/);
    assert.doesNotMatch(payload.htmlMessage, /ShouldNotAppearPassword/);
    assert.doesNotMatch(payload.message, /Your Login Credentials/);
    assert.match(payload.htmlMessage, new RegExp(params.loginUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.match(payload.message, /CRM Login URL:/);
    assert.equal(payload.attachments.length, 1);
  }
});

test("Organization schema includes persistent initialCredentialsEmailSent tracking fields", () => {
  const paths = Organization.schema.paths;
  assert.ok(paths.initialCredentialsEmailSent, "initialCredentialsEmailSent field should exist");
  assert.equal(paths.initialCredentialsEmailSent.options.default, false);
  assert.ok(paths.initialCredentialsEmailSentAt, "initialCredentialsEmailSentAt field should exist");
  assert.ok(paths.credentialsProvisionOrderId, "credentialsProvisionOrderId field should exist");
});
