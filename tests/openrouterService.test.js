import test from "node:test";
import assert from "node:assert/strict";
import {
  getActiveChatModelId,
  createOpenRouterChatModel,
  invalidateActiveChatModelCache,
  parseJsonFromModelText,
} from "../services/ai/openrouterService.js";
import { getEffectiveModelPricing } from "../services/aiWalletService.js";
import { setMasterModelsMock } from "../services/tenantManager.js";

test("1. getActiveChatModelId resolves strictly from Super Admin SystemSettings and rejects empty/inactive", async () => {
  invalidateActiveChatModelCache();
  setMasterModelsMock(() => ({
    SystemSettings: {
      findOne: () => ({
        lean: async () => ({
          activeChatModelId: "nvidia/nemotron-3.5-lightning:free",
          aiModelPricing: [
            {
              modelId: "nvidia/nemotron-3.5-lightning:free",
              displayName: "NVIDIA Nemotron 3.5 Lightning (Free)",
              provider: "openrouter",
              isActive: true,
            },
          ],
        }),
      }),
    },
  }));

  const modelId = await getActiveChatModelId();
  assert.equal(modelId, "nvidia/nemotron-3.5-lightning:free");

  // Empty activeChatModelId must throw (no hardcoded fallback)
  invalidateActiveChatModelCache();
  setMasterModelsMock(() => ({
    SystemSettings: {
      findOne: () => ({
        lean: async () => ({
          activeChatModelId: "",
          aiModelPricing: [],
        }),
      }),
    },
  }));

  await assert.rejects(() => getActiveChatModelId(), /No active chat model is configured/);

  // Inactive model must throw
  invalidateActiveChatModelCache();
  setMasterModelsMock(() => ({
    SystemSettings: {
      findOne: () => ({
        lean: async () => ({
          activeChatModelId: "nvidia/nemotron-3.5-lightning:free",
          aiModelPricing: [
            {
              modelId: "nvidia/nemotron-3.5-lightning:free",
              isActive: false,
            },
          ],
        }),
      }),
    },
  }));

  await assert.rejects(() => getActiveChatModelId(), /inactive or missing/);
  setMasterModelsMock(null);
});

test("2. createOpenRouterChatModel initializes @openrouter/sdk wrapper with active model", async () => {
  invalidateActiveChatModelCache();
  const prevKey = process.env.OPENROUTER_KEY;
  process.env.OPENROUTER_KEY = "test-openrouter-key";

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
    const { model, modelId, client } = await createOpenRouterChatModel();
    assert.equal(modelId, "nvidia/nemotron-3.5-lightning:free");
    assert.equal(typeof model.invoke, "function");
    assert.equal(typeof model.bindTools, "function");
    assert.ok(client?.chat?.send);
  } finally {
    if (prevKey === undefined) delete process.env.OPENROUTER_KEY;
    else process.env.OPENROUTER_KEY = prevKey;
    setMasterModelsMock(null);
  }
});

test("3. getEffectiveModelPricing returns only admin-saved models when aiModelPricingConfigured is true", () => {
  const effective = getEffectiveModelPricing({
    aiModelPricingConfigured: true,
    aiModelPricing: [
      {
        modelId: "nvidia/nemotron-3.5-lightning:free",
        displayName: "NVIDIA Nemotron 3.5 Lightning (Free)",
        provider: "openrouter",
        inputRatePer1MInr: 0,
        outputRatePer1MInr: 0,
        perRequestFlatInr: 0,
        isActive: true,
      },
    ],
  });

  assert.equal(effective.length, 1);
  assert.equal(effective[0].modelId, "nvidia/nemotron-3.5-lightning:free");
});

test("4. parseJsonFromModelText strips markdown fences cleanly", () => {
  const parsed = parseJsonFromModelText('```json\n{"reply":"ok"}\n```');
  assert.deepEqual(parsed, { reply: "ok" });
});
