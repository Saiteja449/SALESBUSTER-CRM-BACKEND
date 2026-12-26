import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { whatsappWebhookDiagnostics } from "../middleware/whatsappWebhookDiagnostics.js";

test("logs non-2xx webhook outcomes without query tokens or message content", () => {
  const originalWarn = console.warn;
  const originalLog = console.log;
  const logs = [];
  console.warn = (...args) => logs.push(args.join(" "));
  console.log = (...args) => logs.push(args.join(" "));
  try {
    const res = new EventEmitter();
    res.statusCode = 401;
    let nextCalled = false;
    whatsappWebhookDiagnostics({ method: "POST", originalUrl: "/api/whatsapp/cloud/webhook/org1?hub.verify_token=SECRET", headers: { "content-type": "application/json", "x-hub-signature-256": "SECRET_SIGNATURE" }, body: { text: "PRIVATE_MESSAGE" } }, res, () => { nextCalled = true; });
    res.emit("finish");
    assert.equal(nextCalled, true);
    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes('"stage":"http_completed"'));
    assert.ok(logs[0].includes('"statusCode":401'));
    assert.ok(!logs.join("").includes("SECRET"));
    assert.ok(!logs.join("").includes("PRIVATE_MESSAGE"));
  } finally {
    console.warn = originalWarn;
    console.log = originalLog;
  }
});

test("does not log normal 2xx webhook requests unless WHATSAPP_VERBOSE_LOGS is true", () => {
  const originalLog = console.log;
  const originalEnv = process.env.WHATSAPP_VERBOSE_LOGS;
  const logs = [];
  console.log = (...args) => logs.push(args.join(" "));
  delete process.env.WHATSAPP_VERBOSE_LOGS;
  try {
    const res = new EventEmitter();
    res.statusCode = 200;
    let nextCalled = false;
    whatsappWebhookDiagnostics({ method: "POST", originalUrl: "/api/meta/webhook", headers: { "content-type": "application/json" } }, res, () => { nextCalled = true; });
    res.emit("finish");
    assert.equal(nextCalled, true);
    assert.equal(logs.length, 0);
  } finally {
    console.log = originalLog;
    if (originalEnv === undefined) delete process.env.WHATSAPP_VERBOSE_LOGS;
    else process.env.WHATSAPP_VERBOSE_LOGS = originalEnv;
  }
});

test("logs webhook arrival and completion when WHATSAPP_VERBOSE_LOGS is true", () => {
  const originalLog = console.log;
  const originalEnv = process.env.WHATSAPP_VERBOSE_LOGS;
  const logs = [];
  console.log = (...args) => logs.push(args.join(" "));
  process.env.WHATSAPP_VERBOSE_LOGS = "true";
  try {
    const res = new EventEmitter();
    res.statusCode = 200;
    let nextCalled = false;
    whatsappWebhookDiagnostics({ method: "POST", originalUrl: "/api/meta/webhook?hub.verify_token=SECRET", headers: { "content-type": "application/json" } }, res, () => { nextCalled = true; });
    res.emit("finish");
    assert.equal(nextCalled, true);
    assert.equal(logs.length, 2);
    assert.ok(logs[0].includes('"stage":"http_received"'));
    assert.ok(logs[1].includes('"statusCode":200'));
    assert.ok(!logs.join("").includes("SECRET"));
  } finally {
    console.log = originalLog;
    if (originalEnv === undefined) delete process.env.WHATSAPP_VERBOSE_LOGS;
    else process.env.WHATSAPP_VERBOSE_LOGS = originalEnv;
  }
});

test("does not log normal CRM requests", () => {
  let nextCalled = false;
  whatsappWebhookDiagnostics({ originalUrl: "/api/leads" }, {}, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
