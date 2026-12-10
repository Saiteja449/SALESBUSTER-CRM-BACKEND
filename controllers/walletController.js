import { getMasterModels } from "../services/tenantManager.js";
import { getCachedModelPricing, roundInr } from "../services/aiWalletService.js";

/**
 * @desc    Get organization AI Wallet balance, totals, and active per-model rates
 * @route   GET /api/wallet/summary
 * @access  Protected (Org Member / Manager / Owner)
 */
export const getWalletSummary = async (req, res) => {
  try {
    const orgId = req.user?.organizationId || req.organization?._id;
    if (!orgId) {
      return res.status(400).json({
        success: false,
        message: "Organization context not found.",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId)
      .select("name subscriptionPlan aiWallet aiSettings.dailyAiUsage")
      .lean();

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found.",
      });
    }

    const modelPricing = await getCachedModelPricing();
    const aiWallet = {
      balanceInr: roundInr(Number(org.aiWallet?.balanceInr) || 0, 2),
      rawBalanceInr: roundInr(Number(org.aiWallet?.balanceInr) || 0, 6),
      totalCreditedInr: roundInr(Number(org.aiWallet?.totalCreditedInr) || 0, 2),
      totalDeductedInr: roundInr(Number(org.aiWallet?.totalDeductedInr) || 0, 4),
      lastRechargedAt: org.aiWallet?.lastRechargedAt || null,
      lastDeductedAt: org.aiWallet?.lastDeductedAt || null,
    };

    return res.status(200).json({
      success: true,
      data: {
        aiWallet,
        subscriptionPlan: org.subscriptionPlan,
        dailyAiUsage: org.aiSettings?.dailyAiUsage || null,
        modelPricing: modelPricing.filter((m) => m.isActive !== false).map(({ modelId, displayName, provider }) => ({ modelId, displayName, provider })),
      },
    });
  } catch (error) {
    console.error("[WalletSummary] Error:", error.message);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to load AI wallet summary.",
    });
  }
};

/**
 * @desc    Get paginated AI Wallet transaction history (recharges & usage deductions)
 * @route   GET /api/wallet/transactions
 * @access  Protected (Org Member / Manager / Owner)
 */
export const getWalletTransactions = async (req, res) => {
  try {
    const orgId = req.user?.organizationId || req.organization?._id;
    if (!orgId) {
      return res.status(400).json({
        success: false,
        message: "Organization context not found.",
      });
    }

    const {
      page = 1,
      limit = 20,
      type = "all",
      category = "",
      feature = "",
      model = "",
      search = "",
      startDate = "",
      endDate = "",
    } = req.query;

    const parsedPage = Math.max(1, parseInt(page, 10) || 1);
    const parsedLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (parsedPage - 1) * parsedLimit;

    const query = { organizationId: orgId };
    if (type && type !== "all" && ["credit", "debit"].includes(String(type).toLowerCase())) {
      query.type = String(type).toLowerCase();
    }
    if (category && category !== "all") {
      query.category = String(category).trim();
    }
    if (feature && feature !== "all") {
      query.feature = String(feature).trim();
    }
    if (model && model !== "all") {
      query.model = String(model).trim().toLowerCase();
    }
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) query.createdAt.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        query.createdAt.$lte = end;
      }
    }
    if (search && String(search).trim()) {
      const rx = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      query.$or = [
        { description: rx },
        { model: rx },
        { feature: rx },
        { orderId: rx },
        { category: rx },
      ];
    }

    const { WalletTransaction, Organization } = getMasterModels();
    const [transactions, total, org] = await Promise.all([
      WalletTransaction.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parsedLimit)
        .lean(),
      WalletTransaction.countDocuments(query),
      Organization.findById(orgId).select("aiWallet").lean(),
    ]);

    return res.status(200).json({
      success: true,
      data: {
        transactions: transactions.map(({ providerCostInr, grossMarginInr, metadata, ...tx }) => {
          const safeMetadata = { ...(metadata || {}) };
          delete safeMetadata.rateSnapshot;
          delete safeMetadata.providerCostInr;
          delete safeMetadata.clientChargeInr;
          return { ...tx, metadata: safeMetadata };
        }),
        aiWallet: {
          balanceInr: roundInr(Number(org?.aiWallet?.balanceInr) || 0, 2),
          rawBalanceInr: roundInr(Number(org?.aiWallet?.balanceInr) || 0, 6),
          totalCreditedInr: roundInr(Number(org?.aiWallet?.totalCreditedInr) || 0, 2),
          totalDeductedInr: roundInr(Number(org?.aiWallet?.totalDeductedInr) || 0, 4),
          lastRechargedAt: org?.aiWallet?.lastRechargedAt || null,
          lastDeductedAt: org?.aiWallet?.lastDeductedAt || null,
        },
        pagination: {
          page: parsedPage,
          limit: parsedLimit,
          total,
          totalPages: Math.max(1, Math.ceil(total / parsedLimit)),
        },
      },
    });
  } catch (error) {
    console.error("[WalletTransactions] Error:", error.message);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to load wallet transactions.",
    });
  }
};
