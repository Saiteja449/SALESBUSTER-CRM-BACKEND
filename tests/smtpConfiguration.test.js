import test from "node:test";
import assert from "node:assert/strict";
import { getSmtpConfig } from "../helpers/emailHelper.js";

test("Gmail port 587 uses STARTTLS and normalizes grouped app passwords", () => {
  const config = getSmtpConfig({
    SMTP_HOST: "smtp.gmail.com",
    SMTP_PORT: "587",
    SMTP_SECURE: "true",
    SMTP_USER: " sender@example.com ",
    SMTP_PASS: "abcd efgh ijkl mnop",
    SMTP_FROM: '"SalesBuster CRM" <sender@example.com>',
  });

  assert.equal(config.port, 587);
  assert.equal(config.secure, false);
  assert.equal(config.requireTLS, true);
  assert.equal(config.user, "sender@example.com");
  assert.equal(config.pass, "abcdefghijklmnop");
  assert.equal(config.from, '"SalesBuster CRM" <sender@example.com>');
});

test("SMTP port 465 uses implicit TLS", () => {
  const config = getSmtpConfig({
    SMTP_HOST: "smtp.gmail.com",
    SMTP_PORT: "465",
    SMTP_SECURE: "false",
    SMTP_USER: "sender@example.com",
    SMTP_PASS: "abcdefghijklmnop",
  });

  assert.equal(config.secure, true);
  assert.equal(config.requireTLS, false);
});
