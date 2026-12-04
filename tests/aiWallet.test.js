import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_AI_MODEL_PRICING,
  getEffectiveModelPricing,
  calculateTokenCostInr,
  extractTokenUsage,
  checkWalletBalance,
  creditAiWallet,
  deductAiWalletUsage,
  invalidateModelPricingCache,
} from "../services/aiWalletService.js";
import { checkAiQuotaAvailable, reserveAiQuota } from "../services/aiUsageService.js";
import { setMasterModelsMock } from "../services/tenantManager.js";

test("1. getEffectiveModelPricing merges admin overrides with defaults", () => {
  const effective = getEffectiveModelPricing({
    aiModelPricing: [
      {
        modelId: "gemini-3.5-flash-lite",
        displayName: "Gemini 3.5 Flash-Lite",
        provider: "google",
        inputRatePer1MInr: 12,
        outputRatePer1MInr: 48,
        perRequestFlatInr: 0,
        isActive: true,
      },
    ],
  });

  const flashLite = effective.find((m) => m.modelId === "gemini-3.5-flash-lite");
  assert.equal(flashLite.inputRatePer1MInr, 12);
  assert.equal(flashLite.outputRatePer1MInr, 48);
  assert.ok(effective.some((m) => m.modelId === "gemini-3.8-live"));
});

test("2. calculateTokenCostInr computes exact rupees from token counts and model rates", () => {
  const { costInr } = calculateTokenCostInr({
    model: "gemini-2.5-flash",
    inputTokens: 500_000,
    outputTokens: 250_000,
    pricingList: DEFAULT_AI_MODEL_PRICING,
  });

  // 0.5M * 25 + 0.25M * 100 = 12.5 + 25 = 37.5 INR
  assert.equal(costInr, 37.5);
});

test("3. extractTokenUsage normalizes Gemini, LangChain, and Groq usage payloads", () => {
  const geminiUsage = extractTokenUsage({
    response: { usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 80, totalTokenCount: 200 } },
  });
  assert.deepEqual(geminiUsage, { inputTokens: 120, outputTokens: 80, totalTokens: 200 });

  const langchainUsage = extractTokenUsage({
    usage_metadata: { input_tokens: 300, output_tokens: 150, total_tokens: 450 },
  });
  assert.deepEqual(langchainUsage, { inputTokens: 300, outputTokens: 150, totalTokens: 450 });

  const groqUsage = extractTokenUsage({
    usage: { prompt_tokens: 50, completion_tokens: 25, total_tokens: 75 },
  });
  assert.deepEqual(groqUsage, { inputTokens: 50, outputTokens: 25, totalTokens: 75 });
});

test("4. checkWalletBalance and checkAiQuotaAvailable block when balance <= 0 and allow when > 0", async () => {
  const emptyOrg = { _id: "org_empty", aiWallet: { balanceInr: 0 }, addons: {} };
  const blocked = await checkWalletBalance(emptyOrg);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, "INSUFFICIENT_WALLET_BALANCE");

  const quotaBlocked = await checkAiQuotaAvailable(emptyOrg, "whatsapp");
  assert.equal(quotaBlocked.allowed, false);
  assert.equal(quotaBlocked.code, "INSUFFICIENT_WALLET_BALANCE");

  const fundedOrg = { _id: "org_funded", aiWallet: { balanceInr: 1000 }, addons: {} };
  const allowed = await checkAiQuotaAvailable(fundedOrg, "whatsapp");
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.balanceInr, 1000);

  const reserved = await reserveAiQuota(fundedOrg, "whatsapp", 1);
  assert.equal(reserved.allowed, true);
});

test("5. creditAiWallet and deductAiWalletUsage update balance and record transactions", async () => {
  invalidateModelPricingCache();
  const orgDoc = {
    _id: "507f1f77bcf86cd799439011",
    aiWallet: {
      balanceInr: 0,
      totalCreditedInr: 0,
      totalDeductedInr: 0,
    },
  };
  const transactions = [];

  setMasterModelsMock(() => ({
    SystemSettings: {
      findOne: () => ({
        lean: async () => ({
          aiModelPricing: [
            {
              modelId: "gemini-3.5-flash-lite",
              displayName: "Gemini 3.5 Flash-Lite",
              provider: "google",
              inputRatePer1MInr: 10,
              outputRatePer1MInr: 40,
              perRequestFlatInr: 0,
              isActive: true,
            },
          ],
        }),
      }),
    },
    Organization: {
      findById: () => ({
        select: () => ({
          lean: async () => ({ ...orgDoc, aiWallet: { ...orgDoc.aiWallet } }),
        }),
      }),
      findOneAndUpdate: async (_filter, update) => {
        if (update.$inc) {
          for (const [k, v] of Object.entries(update.$inc)) {
            const field = k.replace("aiWallet.", "");
            orgDoc.aiWallet[field] = (orgDoc.aiWallet[field] || 0) + v;
          }
        }
        if (update.$set) {
          for (const [k, v] of Object.entries(update.$set)) {
            const field = k.replace("aiWallet.", "");
            orgDoc.aiWallet[field] = v;
          }
        }
        return { ...orgDoc, aiWallet: { ...orgDoc.aiWallet } };
      },
    },
    WalletTransaction: {
      findOne: () => ({
        lean: async () => null,
      }),
      create: async (doc) => {
        transactions.push(doc);
        return doc;
      },
    },
  }));

  try {
    // Quarterly package credit (+1000 INR)
    const creditRes = await creditAiWallet({
      organizationId: orgDoc._id,
      amountInr: 1000,
      category: "package_quarterly",
      orderId: "ORD_QUAT_1",
    });
    assert.equal(creditRes.aiWallet.balanceInr, 1000);
    assert.equal(transactions.length, 1);
    assert.equal(transactions[0].type, "credit");
    assert.equal(transactions[0].amountInr, 1000);

    // Deduct AI usage: 100,000 input + 50,000 output @ ₹10/1M & ₹40/1M = 1 + 2 = ₹3
    const deductRes = await deductAiWalletUsage({
      organizationId: orgDoc._id,
      model: "gemini-3.5-flash-lite",
      feature: "whatsapp_ai",
      inputTokens: 100_000,
      outputTokens: 50_000,
      totalTokens: 150_000,
    });
    assert.equal(deductRes.costInr, 3);
    assert.equal(deductRes.aiWallet.balanceInr, 997);
    assert.equal(transactions.length, 2);
    assert.equal(transactions[1].type, "debit");
    assert.equal(transactions[1].model, "gemini-3.5-flash-lite");
    assert.equal(transactions[1].amountInr, 3);
  } finally {
    setMasterModelsMock(null);
    invalidateModelPricingCache();
  }
});
