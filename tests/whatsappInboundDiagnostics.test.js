import test from "node:test";
import assert from "node:assert/strict";
import { processInboundMessages } from "../controllers/whatsappWebhookController.js";

test("incoming message still saves when durable webhook event model is unavailable", async () => {
  let savedMessage, savedConversation;
  const lead = { _id: "lead-1", phoneNormalized: "919876543210", save: async () => {} };
  const models = {
    Lead: { findOne: async () => lead },
    Message: { findOne: async () => null, create: async (record) => { savedMessage = record; return { ...record, _id: "message-1" }; } },
    Conversation: { findOneAndUpdate: async (query, update) => { savedConversation = update; } },
  };
  await processInboundMessages([{ id: "wamid.test", from: "919876543210", type: "text", text: { body: "hello" } }], [], models, { _id: "org-1" }, null, "entry-1", null);
  assert.equal(savedMessage.wamid, "wamid.test");
  assert.equal(savedMessage.leadId, "lead-1");
  assert.equal(savedConversation.lastMessage, "hello");
});

test("failed inbound storage releases the message claim for retry", async () => {
  const updates = [];
  const events = {
    findOneAndUpdate: async () => ({ eventId: "claimed" }),
    updateOne: async (filter, update) => { updates.push({ filter, update }); },
  };
  const failure = new Error("Storage unavailable");
  const models = { Message: { findOne: async () => null }, Lead: { findOne: async () => { throw failure; } } };
  await assert.rejects(processInboundMessages([{ id: "wamid.retry", from: "919876543210", type: "text" }], [], models, { _id: "org-1" }, null, "entry-1", events), failure);
  assert.ok(updates.some(({ update }) => update.$set?.status === "failed"));
});
