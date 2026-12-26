import { getMasterModels } from "./tenantManager.js";
import { getIO } from "../socket/socket.js";

export const DEFAULT_AI_MODEL_PRICING = [
  {
    modelId: "gemini-3.5-flash-lite",
    displayName: "Gemini 3.5 Flash-Lite",
    provider: "google",
    inputRatePer1MInr: 8.5,
    outputRatePer1MInr: 34,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "gemini-3.1-flash-lite",
    displayName: "Gemini 3.1 Flash-Lite",
    provider: "google",
    inputRatePer1MInr: 8.5,
    outputRatePer1MInr: 34,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    provider: "google",
    inputRatePer1MInr: 25,
    outputRatePer1MInr: 100,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "gemini-3.5-flash",
    displayName: "Gemini 3.5 Flash",
    provider: "google",
    inputRatePer1MInr: 25,
    outputRatePer1MInr: 100,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    provider: "google",
    inputRatePer1MInr: 25,
    outputRatePer1MInr: 100,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "gemini-4-live",
    displayName: "Gemini 3.8 Live Voice",
    provider: "google",
    inputRatePer1MInr: 80,
    outputRatePer1MInr: 320,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "gemini-3.5-transcribe-live",
    displayName: "Gemini 3.5 Live Transcribe",
    provider: "google",
    inputRatePer1MInr: 40,
    outputRatePer1MInr: 160,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "gemini-embedding-2",
    displayName: "Gemini Embedding 2",
    provider: "google",
    inputRatePer1MInr: 8.5,
    outputRatePer1MInr: 0,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "llama-3.3-70b-versatile",
    displayName: "Llama 3.3 70B (Groq)",
    provider: "groq",
    inputRatePer1MInr: 50,
    outputRatePer1MInr: 68,
    perRequestFlatInr: 0,
    isActive: true,
  },
  {
    modelId: "default",
    displayName: "Default Fallback Model",
    provider: "other",
    inputRatePer1MInr: 20,
    outputRatePer1MInr: 80,
    perRequestFlatInr: 0,
    isActive: true,
  },
];

let _pricingCache = null;
let _pricingCacheAt = 0;
const PRICING_CACHE_TTL_MS = 60 * 1000;

export const invalidateModelPricingCache = () => {
  _pricingCache = null;
  _pricingCacheAt = 0;
};

export const normalizeModelId = (modelId) => {
  return String(modelId || "")
    .trim()
    .toLowerCase()
    .replace(/^models\//, "");
};

export const getEffectiveModelPricing = (sysSettings) => {
  const configured = Array.isArray(sysSettings?.aiModelPricing)
    ? sysSettings.aiModelPricing
    : [];
  const map = new Map();

  // When Super Admin has explicitly saved the model list, only return saved models
  if (sysSettings?.aiModelPricingConfigured === true) {
    for (const raw of configured) {
      const obj = typeof raw?.toObject === "function" ? raw.toObject() : raw;
      const key = normalizeModelId(obj?.modelId);
      if (!key) continue;
      map.set(key, {
        modelId: key,
        displayName: String(obj.displayName || key).trim(),
        provider: String(obj.provider || "openrouter").trim().toLowerCase(),
        inputRatePer1MInr: Math.max(0, Number(obj.inputRatePer1MInr) || 0),
        outputRatePer1MInr: Math.max(0, Number(obj.outputRatePer1MInr) || 0),
        perRequestFlatInr: Math.max(0, Number(obj.perRequestFlatInr) || 0),
        clientMarkupMultiplier: Math.max(1, Number(sysSettings.aiClientMarkupMultiplier) || 1.5),
        isActive: obj.isActive !== false,
      });
    }
    return Array.from(map.values());
  }

  for (const item of DEFAULT_AI_MODEL_PRICING) {
    map.set(normalizeModelId(item.modelId), { ...item });
  }

  for (const raw of configured) {
    const obj = typeof raw?.toObject === "function" ? raw.toObject() : raw;
    const key = normalizeModelId(obj?.modelId);
    if (!key) continue;
    const existing = map.get(key) || {};
    map.set(key, {
      modelId: key,
      displayName: String(obj.displayName || existing.displayName || key).trim(),
      provider: String(obj.provider || existing.provider || "google").trim().toLowerCase(),
      inputRatePer1MInr: Math.max(0, Number(obj.inputRatePer1MInr) || 0),
      outputRatePer1MInr: Math.max(0, Number(obj.outputRatePer1MInr) || 0),
      perRequestFlatInr: Math.max(0, Number(obj.perRequestFlatInr) || 0),
      clientMarkupMultiplier: Math.max(1, Number(sysSettings?.aiClientMarkupMultiplier) || 1.5),
      isActive: obj.isActive !== false,
    });
  }

  return Array.from(map.values());
};

export const getCachedModelPricing = async () => {
  const now = Date.now();
  if (_pricingCache && now - _pricingCacheAt < PRICING_CACHE_TTL_MS) {
    return _pricingCache;
  }
  try {
    const { SystemSettings } = getMasterModels();
    const settings =
      SystemSettings && typeof SystemSettings.findOne === "function"
        ? await SystemSettings.findOne().lean().catch(() => null)
        : null;
    _pricingCache = getEffectiveModelPricing(settings);
    _pricingCacheAt = now;
    return _pricingCache;
  } catch {
    return DEFAULT_AI_MODEL_PRICING;
  }
};

export const roundInr = (val, decimals = 6) => {
  const num = Number(val) || 0;
  const factor = Math.pow(10, decimals);
  return Math.round(num * factor) / factor;
};

export const calculateTokenCostInr = ({
  model = "default",
  inputTokens = 0,
  outputTokens = 0,
  pricingList = DEFAULT_AI_MODEL_PRICING,
  markupMultiplier = 1,
} = {}) => {
  const key = normalizeModelId(model);
  const list = Array.isArray(pricingList) && pricingList.length > 0 ? pricingList : DEFAULT_AI_MODEL_PRICING;
  const matched =
    list.find((p) => normalizeModelId(p.modelId) === key && p.isActive !== false) ||
    list.find((p) => normalizeModelId(p.modelId) === "default") ||
    DEFAULT_AI_MODEL_PRICING[DEFAULT_AI_MODEL_PRICING.length - 1];

  const inTok = Math.max(0, Number(inputTokens) || 0);
  const outTok = Math.max(0, Number(outputTokens) || 0);
  const inCost = (inTok / 1_000_000) * (Number(matched.inputRatePer1MInr) || 0);
  const outCost = (outTok / 1_000_000) * (Number(matched.outputRatePer1MInr) || 0);
  const flatCost = Number(matched.perRequestFlatInr) || 0;
  const totalCost = roundInr(inCost + outCost + flatCost, 6);
  const appliedMarkupMultiplier = Math.max(1, Number(markupMultiplier) || 1);
  const clientChargeInr = roundInr(totalCost * appliedMarkupMultiplier, 6);

  return {
    costInr: totalCost,
    rateSnapshot: {
      modelId: matched.modelId,
      inputRatePer1MInr: Number(matched.inputRatePer1MInr) || 0,
      outputRatePer1MInr: Number(matched.outputRatePer1MInr) || 0,
      perRequestFlatInr: flatCost,
      clientMarkupMultiplier: appliedMarkupMultiplier,
    },
    clientChargeInr,
  };
};

export const estimateTokensFromText = (text) => {
  if (!text) return 0;
  const str = typeof text === "string" ? text : JSON.stringify(text);
  return Math.max(1, Math.ceil(str.length / 4));
};

export const extractTokenUsage = (sdkResponse) => {
  if (!sdkResponse || typeof sdkResponse !== "object") {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  }

  // 1. @google/genai or @google/generative-ai (response.usageMetadata or usageMetadata)
  const meta =
    sdkResponse.usageMetadata ||
    sdkResponse.response?.usageMetadata ||
    sdkResponse.response_metadata?.usage_metadata ||
    sdkResponse.response_metadata?.tokenUsage ||
    sdkResponse.usage_metadata ||
    sdkResponse.usage ||
    null;

  if (!meta) {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  }

  const inputTokens = Math.max(
    0,
    Number(
      meta.promptTokenCount ??
        meta.input_tokens ??
        meta.prompt_tokens ??
        meta.promptTokens ??
        0
    ) || 0
  );
  const outputTokens = Math.max(
    0,
    Number(
      meta.candidatesTokenCount ??
        meta.output_tokens ??
        meta.completion_tokens ??
        meta.completionTokens ??
        0
    ) || 0
  );
  const totalTokens = Math.max(
    inputTokens + outputTokens,
    Number(meta.totalTokenCount ?? meta.total_tokens ?? meta.totalTokens ?? 0) || 0
  );

  return { inputTokens, outputTokens, totalTokens };
};

const emitWalletSocketUpdate = (organizationId, aiWallet) => {
  if (!organizationId) return;
  try {
    const io = getIO();
    if (io) {
      io.to(`org_${organizationId.toString()}`).emit("ai_wallet_updated", {
        orgId: organizationId.toString(),
        aiWallet,
      });
    }
  } catch {
    // Non-blocking socket emit
  }
};

export const checkWalletBalance = async (orgOrId) => {
  if (!orgOrId) {
    return {
      allowed: false,
      code: "ORGANIZATION_MISSING",
      balanceInr: 0,
      reason: "Organization context not provided.",
    };
  }

  try {
    let org = orgOrId;
    if (typeof orgOrId === "string" || orgOrId._bsontype) {
      const { Organization } = getMasterModels();
      org = await Organization.findById(orgOrId).select("aiWallet name").lean();
    } else if (orgOrId._id && !orgOrId.aiWallet) {
      try {
        const { Organization } = getMasterModels();
        const fresh = await Organization.findById(orgOrId._id).select("aiWallet name").lean();
        if (fresh) org = fresh;
      } catch {
        // Fallback to passed object in unit test fixtures
      }
    }

    if (!org) {
      return {
        allowed: false,
        code: "ORGANIZATION_NOT_FOUND",
        balanceInr: 0,
        reason: "Organization not found.",
      };
    }

    const balanceInr = roundInr(Number(org.aiWallet?.balanceInr) || 0, 2);
    if (balanceInr <= 0) {
      return {
        allowed: false,
        code: "INSUFFICIENT_WALLET_BALANCE",
        balanceInr: 0,
        reason:
          "Insufficient AI Wallet balance (₹0.00). Please recharge your AI Wallet to continue using AI features.",
      };
    }

    return {
      allowed: true,
      balanceInr,
    };
  } catch (err) {
    console.error("[AI Wallet] Error checking wallet balance:", err.message);
    return {
      allowed: false,
      code: "WALLET_CHECK_FAILED",
      balanceInr: 0,
      reason: "AI Wallet verification failed. Please try again shortly.",
    };
  }
};

export const creditAiWallet = async ({
  organizationId,
  amountInr,
  category = "wallet_recharge",
  orderId = "",
  description = "",
  metadata = {},
} = {}) => {
  const creditAmount = roundInr(Number(amountInr) || 0, 2);
  if (!organizationId || creditAmount <= 0) {
    return null;
  }

  const { Organization, WalletTransaction } = getMasterModels();
  if (!Organization) return null;

  // Idempotency guard when orderId is provided
  if (orderId && WalletTransaction) {
    const existing = await WalletTransaction.findOne({ orderId, category }).lean();
    if (existing) {
      console.log(
        `[AI Wallet] Credit already recorded for order ${orderId} (${category}). Skipping duplicate.`
      );
      return existing;
    }
  }

  const org = await Organization.findById(organizationId).select("aiWallet").lean();
  if (!org) return null;

  const balanceBeforeInr = roundInr(Number(org.aiWallet?.balanceInr) || 0, 6);

  const updatedOrg = await Organization.findOneAndUpdate(
    { _id: organizationId },
    {
      $inc: {
        "aiWallet.balanceInr": creditAmount,
        "aiWallet.totalCreditedInr": creditAmount,
      },
      $set: {
        "aiWallet.lastRechargedAt": new Date(),
      },
    },
    { returnDocument: "after" }
  );

  const balanceAfterInr = roundInr(Number(updatedOrg?.aiWallet?.balanceInr) || balanceBeforeInr + creditAmount, 6);

  let tx = null;
  if (WalletTransaction) {
    try {
      tx = await WalletTransaction.create({
        organizationId,
        type: "credit",
        category,
        amountInr: creditAmount,
        balanceBeforeInr,
        balanceAfterInr,
        orderId: orderId || "",
        description:
          description ||
          (category === "package_yearly"
            ? `Yearly Package AI Wallet Credit (₹${creditAmount})`
            : category === "package_quarterly"
            ? `Quarterly Package AI Wallet Credit (₹${creditAmount})`
            : `AI Wallet Recharge (₹${creditAmount})`),
        metadata,
      });
    } catch (txErr) {
      if (txErr?.code === 11000) {
        return WalletTransaction.findOne({ orderId, category }).lean();
      }
      console.error("[AI Wallet] Failed to create credit transaction:", txErr.message);
    }
  }

  emitWalletSocketUpdate(organizationId, updatedOrg?.aiWallet);
  return { transaction: tx, aiWallet: updatedOrg?.aiWallet };
};

export const deductAiWalletUsage = async ({
  organizationId,
  model = "default",
  feature = "ai_call",
  inputTokens = 0,
  outputTokens = 0,
  totalTokens = 0,
  description = "",
  metadata = {},
} = {}) => {
  if (!organizationId) return null;

  try {
    const pricingList = await getCachedModelPricing();
    const inTok = Math.max(0, Number(inputTokens) || 0);
    const outTok = Math.max(0, Number(outputTokens) || 0);
    const totTok = Math.max(inTok + outTok, Number(totalTokens) || 0);

    const { costInr, clientChargeInr, rateSnapshot } = calculateTokenCostInr({
      model,
      inputTokens: inTok,
      outputTokens: outTok,
      pricingList,
      markupMultiplier: ["bi_analyst", "whatsapp_ai"].includes(String(feature).toLowerCase())
        ? (Number(pricingList.find((p) => normalizeModelId(p.modelId) === normalizeModelId(model))?.clientMarkupMultiplier) || 1.5)
        : 1,
    });

    const { Organization, WalletTransaction } = getMasterModels();
    if (!Organization) return null;

    const org = await Organization.findById(organizationId).select("aiWallet").lean();
    if (!org) return null;

    const balanceBeforeInr = roundInr(Number(org.aiWallet?.balanceInr) || 0, 6);
    const effectiveDeduction = roundInr(Math.min(balanceBeforeInr, clientChargeInr), 6);

    let updatedOrg = await Organization.findOneAndUpdate(
      { _id: organizationId },
      {
        $inc: {
          "aiWallet.balanceInr": -effectiveDeduction,
          "aiWallet.totalDeductedInr": clientChargeInr,
          "aiWallet.totalProviderCostInr": costInr,
        },
        $set: {
          "aiWallet.lastDeductedAt": new Date(),
        },
      },
      { returnDocument: "after" }
    );

    if (updatedOrg && Number(updatedOrg.aiWallet?.balanceInr) < 0) {
      updatedOrg = await Organization.findOneAndUpdate(
        { _id: organizationId, "aiWallet.balanceInr": { $lt: 0 } },
        { $set: { "aiWallet.balanceInr": 0 } },
        { returnDocument: "after" }
      );
    }

    const balanceAfterInr = roundInr(Math.max(0, Number(updatedOrg?.aiWallet?.balanceInr) || 0), 6);

    let tx = null;
    if (WalletTransaction) {
      tx = await WalletTransaction.create({
        organizationId,
        type: "debit",
        category: "ai_usage",
        amountInr: clientChargeInr,
        providerCostInr: costInr,
        grossMarginInr: roundInr(clientChargeInr - costInr, 6),
        balanceBeforeInr,
        balanceAfterInr,
        model: normalizeModelId(model) || "default",
        feature: String(feature || "ai_call").trim(),
        inputTokens: inTok,
        outputTokens: outTok,
        totalTokens: totTok,
        description:
          description ||
          `AI Usage (${feature}) • ${normalizeModelId(model) || "default"} • ${totTok.toLocaleString("en-IN")} tokens`,
        metadata: {
          ...metadata,
          rateSnapshot,
          providerCostInr: costInr,
          clientChargeInr,
        },
      });
    }

    emitWalletSocketUpdate(organizationId, updatedOrg?.aiWallet);
    return { costInr, clientChargeInr, transaction: tx, aiWallet: updatedOrg?.aiWallet };
  } catch (err) {
    console.error("[AI Wallet] Error deducting AI wallet usage:", err.message);
    return null;
  }
};
