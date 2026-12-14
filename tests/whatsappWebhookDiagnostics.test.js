import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { whatsappWebhookDiagnostics } from "../middleware/whatsappWebhookDiagnostics.js";

test("logs webhook arrival and HTTP outcome without query tokens or message content", () => {
  const originalLog = console.log;
  const logs = [];
  console.log = (...args) => logs.push(args.join(" "));
  try {
    const res = new EventEmitter();
    res.statusCode = 401;
    let nextCalled = false;
    whatsappWebhookDiagnostics({ method: "POST", originalUrl: "/api/whatsapp/cloud/webhook/org1?hub.verify_token=SECRET", headers: { "content-type": "application/json", "x-hub-signature-256": "SECRET_SIGNATURE" }, body: { text: "PRIVATE_MESSAGE" } }, res, () => { nextCalled = true; });
    res.emit("finish");
    assert.equal(nextCalled, true);
    assert.equal(logs.length, 2);
    assert.ok(logs[0].includes('"stage":"http_received"'));
    assert.ok(logs[1].includes('"statusCode":401'));
    assert.ok(!logs.join("").includes("SECRET"));
    assert.ok(!logs.join("").includes("PRIVATE_MESSAGE"));
  } finally { console.log = originalLog; }
});

test("does not log normal CRM requests", () => {
  let nextCalled = false;
  whatsappWebhookDiagnostics({ originalUrl: "/api/leads" }, {}, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});
