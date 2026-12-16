import test from "node:test";
import assert from "node:assert/strict";
import {
  isGeminiChatProviderActive,
  getOpenRouterApiKey,
  getActiveChatModelId,
  createOpenRouterChatModel,
  invalidateActiveChatModelCache,
} from "../services/ai/openrouterService.js";
import { setMasterModelsMock } from "../services/tenantManager.js";

test("1. CHAT_AI_PROVIDER=gemini routes openrouterService to gemini-3.5-flash-lite", async () => {
  const prevProvider = process.env.CHAT_AI_PROVIDER;
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevGeminiChatModel = process.env.GEMINI_CHAT_MODEL;
  const prevOpenRouterKey = process.env.OPENROUTER_KEY;

  process.env.CHAT_AI_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
  delete process.env.OPENROUTER_KEY;
  invalidateActiveChatModelCache();

  try {
    assert.equal(isGeminiChatProviderActive(), true);
    assert.equal(getOpenRouterApiKey(), "test-gemini-key");

    const activeModelId = await getActiveChatModelId();
    assert.equal(activeModelId, "gemini-3.5-flash-lite");

    const { model, modelId, client } = await createOpenRouterChatModel({
      temperature: 0.1,
      maxTokens: 4096,
    });
    assert.equal(modelId, "gemini-3.5-flash-lite");
    assert.equal(typeof model.invoke, "function");
    assert.equal(typeof model.bindTools, "function");
    assert.ok(client);
  } finally {
    if (prevProvider === undefined) delete process.env.CHAT_AI_PROVIDER;
    else process.env.CHAT_AI_PROVIDER = prevProvider;

    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;

    if (prevGeminiChatModel === undefined) delete process.env.GEMINI_CHAT_MODEL;
    else process.env.GEMINI_CHAT_MODEL = prevGeminiChatModel;

    if (prevOpenRouterKey === undefined) delete process.env.OPENROUTER_KEY;
    else process.env.OPENROUTER_KEY = prevOpenRouterKey;

    invalidateActiveChatModelCache();
  }
});

test("2. CHAT_AI_PROVIDER=openrouter restores OpenRouter and SystemSettings resolution", async () => {
  const prevProvider = process.env.CHAT_AI_PROVIDER;
  const prevOpenRouterKey = process.env.OPENROUTER_KEY;

  process.env.CHAT_AI_PROVIDER = "openrouter";
  process.env.OPENROUTER_KEY = "test-openrouter-key";
  invalidateActiveChatModelCache();

  setMasterModelsMock(() => ({
    SystemSettings: {
      findOne: () => ({
        lean: async () => ({
          activeChatModelId: "nvidia/nemotron-3.5-lightning:free",
          aiModelPricing: [
            {
              modelId: "nvidia/nemotron-3.5-lightning:free",
              isActive: true,
            },
          ],
        }),
      }),
    },
  }));

  try {
    assert.equal(isGeminiChatProviderActive(), false);
    assert.equal(getOpenRouterApiKey(), "test-openrouter-key");
    const activeModelId = await getActiveChatModelId();
    assert.equal(activeModelId, "nvidia/nemotron-3.5-lightning:free");
  } finally {
    if (prevProvider === undefined) delete process.env.CHAT_AI_PROVIDER;
    else process.env.CHAT_AI_PROVIDER = prevProvider;

    if (prevOpenRouterKey === undefined) delete process.env.OPENROUTER_KEY;
    else process.env.OPENROUTER_KEY = prevOpenRouterKey;

    setMasterModelsMock(null);
    invalidateActiveChatModelCache();
  }
});
