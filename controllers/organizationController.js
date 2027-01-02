import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import fs from "fs";
import crypto from "crypto";
import {
  getMasterModels,
  getTenantModels,
  generateTenantDbName,
  generateSecurePassword,
  clearTenantModelsCache,
} from "../services/tenantManager.js";
import SupportTicket from "../models/SupportTicket.js";
import { getDefaultAISettings } from "../models/Organization.js";
import {
  DEFAULT_ORG_CONFIG,
  resolveOrgConfig,
  mergeOrgConfigPatch,
} from "../utils/orgConfig.js";
import { getEffectiveOrganizationSeats } from "../services/addonEntitlementService.js";
import { recordingRoster, recordingSeats } from "../services/callRecordingSeats.js";
import {
  ingestDocumentForOrg,
  deleteDocumentForOrg,
  listDocumentsForOrg,
  sanitizeOrgCollectionName,
} from "../services/knowledgeService.js";
import { sendTenantWelcomeEmail } from "../helpers/emailHelper.js";
import { getIO } from "../socket/socket.js";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { encryptApiKey, decryptApiKey } from "../utils/encryption.js";
import { invalidateVectorStoreForOrg } from "../ai/aiService.js";
import { checkAndResetDailyAiUsage } from "../services/aiUsageService.js";
import {
  getCurrentAddonEntitlement,
  isAddonActive,
} from "../services/addonEntitlementService.js";
import { assertMetaPaymentReady } from "../services/whatsappPaymentGuardService.js";

const ADDON_KEY_TO_ID = {
  whatsappCampaigns: "whatsapp_campaigns",
  biAnalyst: "bi_analyst",
  targetIntelligence: "target_intelligence",
  marketingRoi: "marketing_roi",
  extraAppConnections: "extra_app_connections",
  callRecordingAnalysis: "call_recording_analysis",
};

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const parseEntitlementDate = (value, { endOfDay = false } = {}) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  if (typeof value === "string" && DATE_ONLY_REGEX.test(value.trim())) {
    if (endOfDay) {
      date.setHours(23, 59, 59, 999);
    } else {
      date.setHours(0, 0, 0, 0);
    }
  }
  return date;
};

export const resolveOrgSubscriptionDateRange = (org) => {
  const startRaw = org?.isTrial
    ? org.trialStartDate || org.subscriptionStartDate || org.createdAt
    : org?.subscriptionStartDate || org?.createdAt;
  const endRaw = org?.isTrial
    ? org.trialEndsAt || org.subscriptionEndDate
    : org?.subscriptionEndDate;
  const startsAt = startRaw ? new Date(startRaw) : null;
  const expiresAt = endRaw ? new Date(endRaw) : null;
  if (
    !startsAt ||
    !expiresAt ||
    Number.isNaN(startsAt.getTime()) ||
    Number.isNaN(expiresAt.getTime())
  ) {
    return null;
  }
  return { startsAt, expiresAt };
};

export const upsertAdminAddonDates = (org, addonKey, startsAt, expiresAt, now = new Date()) => {
  const addonId = ADDON_KEY_TO_ID[addonKey];
  if (!addonId) {
    throw new Error(`Unsupported add-on key: ${addonKey}`);
  }

  org.addonEntitlements = Array.isArray(org.addonEntitlements) ? org.addonEntitlements : [];
  if (!org.addons) {
    org.addons = {
      whatsappCampaigns: false,
      biAnalyst: false,
      targetIntelligence: false,
      marketingRoi: false,
      extraAppConnections: false,
    };
  }

  let target = getCurrentAddonEntitlement(org, addonId, now);
  if (!target) {
    const matching = org.addonEntitlements.filter((item) => item?.addonId === addonId);
    target = matching.length ? matching[matching.length - 1] : null;
  }

  if (target) {
    target.startsAt = startsAt;
    target.expiresAt = expiresAt;
    target.source = "admin";
  } else {
    org.addonEntitlements.push({
      addonId,
      startsAt,
      expiresAt,
      source: "admin",
    });
  }

  const isCurrentlyActive = startsAt <= now && expiresAt > now;
  if (addonKey === "callRecordingAnalysis") {
    org.callRecordingAssignmentExpiresAt = expiresAt;
  } else {
    org.addons[addonKey] = isCurrentlyActive;
  }
};

const syncAdminAddonEntitlement = (org, addonId, enabled) => {
  org.addonEntitlements = org.addonEntitlements || [];
  const now = new Date();
  const matching = org.addonEntitlements.filter((item) => item.addonId === addonId);
  if (!enabled) {
    for (const entitlement of matching) {
      if (!entitlement.expiresAt || new Date(entitlement.expiresAt) > now) {
        entitlement.expiresAt = now;
      }
    }
    return;
  }
  const end = org.subscriptionEndDate ? new Date(org.subscriptionEndDate) : null;
  if (!end || end <= now) return;
  const current = getCurrentAddonEntitlement(org, addonId, now);
  if (current && current.expiresAt && new Date(current.expiresAt) > now) {
    current.expiresAt = end;
    current.source = "admin";
  } else {
    org.addonEntitlements.push({ addonId, startsAt: now, expiresAt: end, source: "admin" });
  }
};

/**
 * Calculates subscription end date given a start date and duration in months.
 * Sets time to 23:59:59.999.
 * Handles month and leap-year rollovers correctly (e.g. Sep 8 + 3 months -> Dec 8, Jan 31 + 1 month -> Feb 28/29, Aug 31 + 3 months -> Nov 30).
 */
const calculateSubscriptionEndDate = (startDate, months = 1) => {
  const start = new Date(startDate);
  const end = new Date(start);
  const targetMonth = end.getMonth() + months;
  end.setMonth(targetMonth);

  // Handle month rollover (e.g., August 31 + 1 month = Oct 1 -> roll back to Sep 30)
  if (end.getMonth() !== ((targetMonth % 12) + 12) % 12) {
    end.setDate(0);
  }

  end.setHours(23, 59, 59, 999);
  return end;
};

// Backward-compatible alias
const calculateOneMonthLater = calculateSubscriptionEndDate;

/**
 * Returns default duration in months for a given subscription plan
 */
const getDurationMonthsForPlan = (plan) => {
  const normalized = (plan || "").toLowerCase().trim();
  switch (normalized) {
    case "quarterly":
      return 3;
    case "annually":
    case "annual":
      return 12;
    case "monthly":
    default:
      return 1;
  }
};

// @desc    Provision a new client organization tenant
// @route   POST /api/organizations/provision
// @access  Protected (Super Admin)
export const provisionOrganization = async (req, res) => {
  try {
    const {
      name,
      email,
      mobile,
      website,
      seats,
      amountPaid,
      pricingPerSeat,
      paymentMethod,
      subscriptionPlan,
      months,
      subscriptionStartDate,
      notes,
      whatsappLineLimit,
      whatsappConnectionMode,
      addons,
    } = req.body;

    // 1. Validate required fields
    if (!name || !email || !mobile || seats == null || amountPaid == null) {
      return res.status(400).json({
        success: false,
        message:
          "Missing required fields: name, email, mobile, seats, and amountPaid are required.",
      });
    }

    const cleanEmail = email.toLowerCase().trim();
    const normalizedMobile = String(mobile || "").replace(/\D/g, "").slice(-10);
    const seatCount = parseInt(seats, 10);
    const paidAmount = Number(amountPaid);

    if (isNaN(seatCount) || seatCount < 1) {
      return res.status(400).json({
        success: false,
        message: "Seats must be a positive integer of at least 1.",
      });
    }

    if (isNaN(paidAmount) || paidAmount < 0) {
      return res.status(400).json({
        success: false,
        message: "Amount paid cannot be negative.",
      });
    }

    // Validate and normalize subscriptionPlan
    let normalizedPlan = (subscriptionPlan || "quarterly").toLowerCase().trim();
    if (normalizedPlan === "annual") {
      normalizedPlan = "annually";
    }
    const allowedPlans = ["quarterly", "annually"];
    if (!allowedPlans.includes(normalizedPlan)) {
      return res.status(400).json({
        success: false,
        message: `Invalid subscriptionPlan '${subscriptionPlan}'. Allowed values: ${allowedPlans.join(", ")}.`,
      });
    }

    const { Organization, AuthUser } = getMasterModels();

    // 2. Check if email or mobile is already in use
    const mobileRegex = normalizedMobile ? new RegExp(`${normalizedMobile}$`) : null;
    const existingAuthUser = await AuthUser.findOne({
      $or: [
        { email: cleanEmail },
        ...(mobileRegex ? [{ phone: mobileRegex }] : []),
      ],
    });
    if (existingAuthUser) {
      return res.status(409).json({
        success: false,
        code: "DUPLICATE_ACCOUNT",
        message: `An account with this email or mobile number already exists.`,
      });
    }

    const existingOrg = await Organization.findOne({
      $or: [
        { email: cleanEmail },
        ...(mobileRegex ? [{ mobile: mobileRegex }] : []),
      ],
    });
    if (existingOrg) {
      return res.status(409).json({
        success: false,
        code: "DUPLICATE_ORGANIZATION",
        message: `An organization with this email or mobile number is already registered.`,
      });
    }

    // New organizations are provisioned only on fixed quarterly or annual terms.
    const durationMonths = getDurationMonthsForPlan(normalizedPlan);

    const startDate = subscriptionStartDate
      ? new Date(subscriptionStartDate)
      : new Date();
    const endDate = calculateSubscriptionEndDate(startDate, durationMonths);

    // 4. Generate unique tenant database name
    let tenantDbName = generateTenantDbName(name);
    let attempts = 0;
    while (await Organization.findOne({ tenantDbName })) {
      tenantDbName = generateTenantDbName(name);
      attempts++;
      if (attempts > 5) break;
    }

    // 5. Auto-generate secure password for the Organization Owner
    const temporaryPassword = generateSecurePassword(name);
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(temporaryPassword, salt);

    // 6. Create Organization in Master DB
    const organization = await Organization.create({
      name: name.trim(),
      email: cleanEmail,
      mobile: mobile.trim(),
      website: (website || "").trim(),
      seats: seatCount,
      amountPaid: paidAmount,
      pricingPerSeat:
        pricingPerSeat != null
          ? Number(pricingPerSeat)
          : Math.round(paidAmount / seatCount),
      paymentMethod: paymentMethod || "Manual",
      subscriptionPlan: normalizedPlan,
      subscriptionStartDate: startDate,
      subscriptionEndDate: endDate,
      status: "active",
      tenantDbName,
      notes: notes || "",
      whatsappLineLimit: (() => {
        if (whatsappLineLimit != null) {
          const parsed = parseInt(whatsappLineLimit, 10);
          if (parsed === 1 || parsed === 2) return parsed;
        }
        if (whatsappConnectionMode) {
          const mode = String(whatsappConnectionMode).toLowerCase().trim();
          if (mode === "double" || mode === "dual" || mode === "2") return 2;
        }
        return 1;
      })(),
      addons: {
        whatsappCampaigns: Boolean(addons?.whatsappCampaigns),
        biAnalyst: Boolean(addons?.biAnalyst),
        targetIntelligence: Boolean(addons?.targetIntelligence),
        marketingRoi: Boolean(addons?.marketingRoi),
        extraAppConnections: Boolean(addons?.extraAppConnections),
      },
      addonEntitlements: [
        ["whatsappCampaigns", "whatsapp_campaigns"],
        ["biAnalyst", "bi_analyst"],
        ["targetIntelligence", "target_intelligence"],
        ["marketingRoi", "marketing_roi"],
        ["extraAppConnections", "extra_app_connections"],
      ].filter(([key]) => Boolean(addons?.[key])).map(([, addonId]) => ({ addonId, startsAt: startDate, expiresAt: endDate, source: "admin" })),
      aiSettings: getDefaultAISettings(name.trim()),
      createdBy: req.user?._id || null,
    });

    // 7. Register Owner in Master AuthUser registry
    const masterAuthUser = await AuthUser.create({
      email: cleanEmail,
      password: hashedPassword,
      name: `${name.trim()} Admin`,
      role: "sales manager",
      organizationId: organization._id,
      tenantDbName,
      isOrgOwner: true,
      status: "active",
    });

    // 8. Initialize tenant database and create Owner inside tenant DB
    const tenantModels = getTenantModels(tenantDbName);
    const tenantOwner = await tenantModels.User.create({
      _id: masterAuthUser._id, // Match AuthUser ID for consistent references
      name: `${name.trim()} Admin`,
      email: cleanEmail,
      password: hashedPassword,
      role: "sales manager",
      organizationId: organization._id,
      isOrgOwner: true,
      phone: mobile.trim(),
      status: "active",
    });

    // Link owner to Organization
    organization.ownerId = masterAuthUser._id;
    await organization.save();

    // 9. Dispatch Welcome Email to Organization Owner
    let emailSent = false;
    try {
      emailSent = await sendTenantWelcomeEmail({
        organization,
        ownerEmail: cleanEmail,
        temporaryPassword,
        loginUrl:
          process.env.FRONTEND_URL,
      });
    } catch (emailErr) {
      console.error("Failed to send welcome email:", emailErr);
    }

    // 10. Return success response with provisioned data and credentials
    res.status(201).json({
      success: true,
      message:
        "Tenant organization provisioned successfully. Welcome email with credentials dispatched.",
      data: {
        organization: {
          id: organization._id,
          name: organization.name,
          email: organization.email,
          mobile: organization.mobile,
          website: organization.website,
          seats: organization.seats,
          amountPaid: organization.amountPaid,
          pricingPerSeat: organization.pricingPerSeat,
          subscriptionPlan: organization.subscriptionPlan,
          subscriptionStartDate: organization.subscriptionStartDate,
          subscriptionEndDate: organization.subscriptionEndDate,
          status: organization.status,
          tenantDbName: organization.tenantDbName,
          createdBy: organization.createdBy || null,
        },
        emailSent,
        credentials: {
          email: cleanEmail,
          temporaryPassword,
          loginUrl:
            process.env.FRONTEND_URL,
        },
      },
    });
  } catch (error) {
    console.error("Error provisioning organization:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Server error while provisioning organization",
    });
  }
};

// @desc    Get all organizations with current seat metrics
// @route   GET /api/organizations
// @access  Protected (Super Admin)
export const getOrganizations = async (req, res) => {
  try {
    const { Organization } = getMasterModels();
    const { accountType } = req.query;

    const filter = {};
    if (accountType === "guest") {
      filter.accountType = "guest";
    } else if (accountType === "crm") {
      filter.$or = [
        { accountType: "crm" },
        { accountType: { $exists: false } },
        { accountType: null },
      ];
    }

    const organizations = await Organization.find(filter).sort({ createdAt: -1 });

    // Populate live seat usage for each organization
    const orgsWithMetrics = await Promise.all(
      organizations.map(async (org) => {
        let usedSeats = 0;
        try {
          const tenantModels = getTenantModels(org.tenantDbName);
          usedSeats = await tenantModels.User.countDocuments({
            role: "sales person",
          });
        } catch (e) {
          console.error(
            `Error fetching user count for ${org.tenantDbName}:`,
            e,
          );
        }

        const isExpired =
          org.subscriptionEndDate &&
          new Date() > new Date(org.subscriptionEndDate);

        const effectiveSeats = getEffectiveOrganizationSeats(org);
        return {
          ...org.toJSON(),
          accountType: org.accountType || "crm",
          whatsappLineLimit: org.whatsappLineLimit || 1,
          whatsappConnectionMode: (org.whatsappLineLimit || 1) === 2 ? "double" : "single",
          seats: effectiveSeats,
          usedSeats,
          remainingSeats: Math.max(0, effectiveSeats - usedSeats),
          isExpired: !!isExpired,
        };
      }),
    );

    res.status(200).json({
      success: true,
      count: orgsWithMetrics.length,
      data: orgsWithMetrics,
    });
  } catch (error) {
    console.error("Error fetching organizations:", error);
    res.status(500).json({
      success: false,
      message: "Server error while fetching organizations",
    });
  }
};

// @desc    Get single organization by ID
// @route   GET /api/organizations/:id
// @access  Protected (Super Admin)
export const getOrganizationById = async (req, res) => {
  try {
    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    let usedSeats = 0;
    let callRecordingSeats = null;
    try {
      const tenantModels = getTenantModels(org.tenantDbName);
      usedSeats = await tenantModels.User.countDocuments({
        role: "sales person",
      });
      const roster = await recordingRoster({ organization: org, tenantModels });
      const { capacity, assignedUserIds } = recordingSeats(org, roster);
      callRecordingSeats = { capacity, assigned: assignedUserIds.length };
    } catch (e) {
      console.error(`Error counting users for ${org.tenantDbName}:`, e);
    }

    const isExpired =
      org.subscriptionEndDate && new Date() > new Date(org.subscriptionEndDate);

    const effectiveSeats = getEffectiveOrganizationSeats(org);
    const { WalletTransaction } = getMasterModels();
    let aiUsageSummary = { providerSpendInr: 0, clientChargeInr: 0, grossMarginInr: 0, requestCount: 0, recent: [] };
    if (WalletTransaction) {
      const usageFilter = { organizationId: org._id, category: "ai_usage", type: "debit" };
      const [totals, recent] = await Promise.all([
        WalletTransaction.aggregate([
          { $match: usageFilter },
          { $group: { _id: null, providerSpendInr: { $sum: "$providerCostInr" }, clientChargeInr: { $sum: "$amountInr" }, grossMarginInr: { $sum: "$grossMarginInr" }, requestCount: { $sum: 1 } } },
        ]),
        WalletTransaction.find(usageFilter).sort({ createdAt: -1 }).limit(20).select("model feature inputTokens outputTokens totalTokens amountInr providerCostInr grossMarginInr createdAt description").lean(),
      ]);
      aiUsageSummary = { ...aiUsageSummary, ...(totals[0] || {}), recent };
      delete aiUsageSummary._id;
    }
    res.status(200).json({
      success: true,
      data: {
        ...org.toJSON(),
        whatsappLineLimit: org.whatsappLineLimit || 1,
        whatsappConnectionMode: (org.whatsappLineLimit || 1) === 2 ? "double" : "single",
        seats: effectiveSeats,
        usedSeats,
        callRecordingSeats,
        aiUsageSummary,
        remainingSeats: Math.max(0, effectiveSeats - usedSeats),
        isExpired: !!isExpired,
      },
    });
  } catch (error) {
    console.error("Error fetching organization:", error);
    res.status(500).json({
      success: false,
      message: "Server error while fetching organization",
    });
  }
};

// @desc    Update organization licensed seats
// @route   PUT /api/organizations/:id/seats
// @access  Protected (Super Admin)
export const updateOrganizationSeats = async (req, res) => {
  try {
    const { seats } = req.body;
    const newSeats = parseInt(seats, 10);

    if (isNaN(newSeats) || newSeats < 1) {
      return res.status(400).json({
        success: false,
        message: "Seats must be a positive number of at least 1.",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    // Check current used seats
    const tenantModels = getTenantModels(org.tenantDbName);
    const currentUsed = await tenantModels.User.countDocuments({
      role: "sales person",
    });

    org.seats = newSeats;
    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("organization_updated", {
        ...org.toJSON(),
        seats: newSeats,
        totalSeats: newSeats,
        usedSeats: currentUsed,
        remainingSeats: Math.max(0, newSeats - currentUsed),
      });
    }

    res.status(200).json({
      success: true,
      message: `Licensed seats updated to ${newSeats}`,
      data: {
        ...org.toJSON(),
        usedSeats: currentUsed,
        remainingSeats: Math.max(0, newSeats - currentUsed),
        seatWarning:
          currentUsed > newSeats
            ? `Warning: Current sales persons (${currentUsed}) exceeds new seat capacity (${newSeats}).`
            : null,
      },
    });
  } catch (error) {
    console.error("Error updating organization seats:", error);
    res.status(500).json({
      success: false,
      message: "Server error while updating seats",
    });
  }
};

// @desc    Renew organization subscription (Supports monthly, quarterly, annually, or custom months)
// @route   PUT /api/organizations/:id/renew
// @access  Protected (Super Admin)
export const renewSubscription = async (req, res) => {
  try {
    const { amountPaid, months, subscriptionPlan, paymentMethod } = req.body;

    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    let targetPlan = org.subscriptionPlan === "annually" ? "annually" : "quarterly";
    if (subscriptionPlan) {
      let normalizedPlan = subscriptionPlan.toLowerCase().trim();
      if (normalizedPlan === "annual") normalizedPlan = "annually";
      const allowedPlans = ["quarterly", "annually"];
      if (!allowedPlans.includes(normalizedPlan)) {
        return res.status(400).json({
          success: false,
          message: `Invalid subscriptionPlan '${subscriptionPlan}'. Allowed values: ${allowedPlans.join(", ")}.`,
        });
      }
      targetPlan = normalizedPlan;
    }

    const renewalMonths = getDurationMonthsForPlan(targetPlan);

    // If existing subscription is already expired, start from today
    // Otherwise extend from current subscriptionEndDate
    const now = new Date();
    const baseDate =
      !org.isTrial && org.subscriptionEndDate && new Date(org.subscriptionEndDate) > now
        ? new Date(org.subscriptionEndDate)
        : now;

    const newEndDate = calculateSubscriptionEndDate(baseDate, renewalMonths);

    org.subscriptionPlan = targetPlan;
    org.subscriptionStartDate = baseDate;
    org.subscriptionEndDate = newEndDate;
    if (org.isTrial) {
      org.isTrial = false;
      org.trialConverted = true;
    }
    org.status = "active";
    if (amountPaid != null) {
      org.amountPaid = (org.amountPaid || 0) + Number(amountPaid);
    }
    if (paymentMethod) {
      org.paymentMethod = paymentMethod;
    }

    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("organization_updated", org.toJSON());
    }

    const planLabel = targetPlan.charAt(0).toUpperCase() + targetPlan.slice(1);

    res.status(200).json({
      success: true,
      message: `Subscription successfully renewed (${planLabel} plan) until ${newEndDate.toLocaleDateString("en-IN")}`,
      data: org,
    });
  } catch (error) {
    console.error("Error renewing subscription:", error);
    res.status(500).json({
      success: false,
      message: "Server error while renewing subscription",
    });
  }
};

// @desc    Toggle organization status (active / inactive / suspended)
// @route   PATCH /api/organizations/:id/status
// @access  Protected (Super Admin)
export const toggleStatus = async (req, res) => {
  try {
    const { status } = req.body;

    if (!["active", "inactive", "suspended"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Status must be 'active', 'inactive', or 'suspended'",
      });
    }

    const { Organization, AuthUser } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    org.status = status;
    await org.save();

    // Sync status to all AuthUsers belonging to this org
    await AuthUser.updateMany(
      { organizationId: org._id },
      { status: status === "active" ? "active" : "inactive" },
    );

    // Also sync status to tenant database User collection
    try {
      if (org.tenantDbName) {
        const tenantModels = getTenantModels(org.tenantDbName);
        await tenantModels.User.updateMany(
          {},
          { status: status === "active" ? "active" : "inactive" },
        );
      }
    } catch (tenantUserErr) {
      console.error("Error updating tenant users status:", tenantUserErr);
    }

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("organization_updated", org.toJSON());
    }

    res.status(200).json({
      success: true,
      message: `Organization status set to '${status}'`,
      data: org,
    });
  } catch (error) {
    console.error("Error toggling organization status:", error);
    res.status(500).json({
      success: false,
      message: "Server error while updating organization status",
    });
  }
};

// @desc    Update organization WhatsApp line limit (1 = Single, 2 = Dual)
// @route   PUT /api/organizations/:id/whatsapp-limit
// @access  Protected (Super Admin)
export const updateOrganizationWhatsAppLimit = async (req, res) => {
  try {
    let { whatsappLineLimit, whatsappConnectionMode } = req.body;

    // Accept "single" / "1" alias; dual/multi-line mode is no longer supported
    if (!whatsappLineLimit && whatsappConnectionMode) {
      const mode = String(whatsappConnectionMode).toLowerCase().trim();
      if (mode === "single" || mode === "1") whatsappLineLimit = 1;
      else whatsappLineLimit = 2;
    }

    const limit = parseInt(whatsappLineLimit, 10);
    if (limit !== 1) {
      return res.status(400).json({
        success: false,
        message: "Only 1 WhatsApp connection (Single Line) is allowed per organization.",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    const previousLimit = org.whatsappLineLimit || 1;
    org.whatsappLineLimit = limit;
    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("organization_updated", {
        ...org.toJSON(),
        whatsappLineLimit: limit,
        whatsappConnectionMode: limit === 2 ? "double" : "single",
      });
    }

    res.status(200).json({
      success: true,
      message: `WhatsApp line limit updated to ${limit} (${limit === 2 ? "Dual Lines" : "Single Line"}) for organization "${org.name}".`,
      data: {
        ...org.toJSON(),
        whatsappLineLimit: limit,
        whatsappConnectionMode: limit === 2 ? "double" : "single",
      },
    });
  } catch (error) {
    console.error("Error updating WhatsApp line limit:", error);
    res.status(500).json({
      success: false,
      message: "Server error while updating WhatsApp line limit",
    });
  }
};

// @desc    Update organization Add-ons (whatsappCampaigns, biAnalyst)
// @route   PUT /api/organizations/:id/addons
// @access  Protected (Super Admin)
export const updateOrganizationAddons = async (req, res) => {
  try {
    const { whatsappCampaigns, biAnalyst, targetIntelligence, marketingRoi, extraAppConnections } = req.body;

    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    if (!org.addons) {
      org.addons = { whatsappCampaigns: false, biAnalyst: false, targetIntelligence: false, marketingRoi: false, extraAppConnections: false };
    }

    if (whatsappCampaigns !== undefined) {
      org.addons.whatsappCampaigns = Boolean(whatsappCampaigns);
      syncAdminAddonEntitlement(org, "whatsapp_campaigns", Boolean(whatsappCampaigns));
    }
    if (biAnalyst !== undefined) {
      org.addons.biAnalyst = Boolean(biAnalyst);
      syncAdminAddonEntitlement(org, "bi_analyst", Boolean(biAnalyst));
    }
    if (targetIntelligence !== undefined) {
      org.addons.targetIntelligence = Boolean(targetIntelligence);
      syncAdminAddonEntitlement(org, "target_intelligence", Boolean(targetIntelligence));
    }
    if (marketingRoi !== undefined) {
      org.addons.marketingRoi = Boolean(marketingRoi);
      syncAdminAddonEntitlement(org, "marketing_roi", Boolean(marketingRoi));
    }
    if (extraAppConnections !== undefined) {
      org.addons.extraAppConnections = Boolean(extraAppConnections);
      syncAdminAddonEntitlement(org, "extra_app_connections", Boolean(extraAppConnections));
    }

    org.markModified("addons");
    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("organization_updated", org.toJSON());
    }

    res.status(200).json({
      success: true,
      message: `Add-ons updated successfully for organization "${org.name}".`,
      data: org,
    });
  } catch (error) {
    console.error("Error updating organization add-ons:", error);
    res.status(500).json({
      success: false,
      message: "Server error while updating organization add-ons",
    });
  }
};

// @desc    Update add-on entitlement start & end dates (custom or matching org subscription)
// @route   PUT /api/organizations/:id/addons/dates
// @access  Protected (Super Admin)
export const updateOrganizationAddonDates = async (req, res) => {
  try {
    const {
      addonKey,
      startsAt: rawStartsAt,
      expiresAt: rawExpiresAt,
      matchSubscription = false,
      applyToAllActive = false,
    } = req.body || {};

    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    const now = new Date();
    let startsAt;
    let expiresAt;

    if (matchSubscription) {
      const subRange = resolveOrgSubscriptionDateRange(org);
      if (!subRange) {
        return res.status(400).json({
          success: false,
          message: "Organization does not have valid subscription start and end dates.",
        });
      }
      startsAt = subRange.startsAt;
      expiresAt = subRange.expiresAt;
    } else {
      startsAt = parseEntitlementDate(rawStartsAt, { endOfDay: false });
      expiresAt = parseEntitlementDate(rawExpiresAt, { endOfDay: true });
      if (!startsAt || !expiresAt) {
        return res.status(400).json({
          success: false,
          message: "Valid startsAt and expiresAt dates are required.",
        });
      }
    }

    if (expiresAt < startsAt) {
      return res.status(400).json({
        success: false,
        message: "Add-on end date cannot be earlier than start date.",
      });
    }

    const targetKeys = applyToAllActive
      ? Object.keys(ADDON_KEY_TO_ID).filter((key) => isAddonActive(org, key, now))
      : [addonKey];

    if (applyToAllActive && targetKeys.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No active add-ons found to sync.",
      });
    }

    for (const key of targetKeys) {
      if (!key || !ADDON_KEY_TO_ID[key]) {
        return res.status(400).json({
          success: false,
          message: `Invalid add-on key '${key}'. Allowed keys: ${Object.keys(ADDON_KEY_TO_ID).join(", ")}.`,
        });
      }
      upsertAdminAddonDates(org, key, startsAt, expiresAt, now);
    }

    org.markModified("addonEntitlements");
    org.markModified("addons");
    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("organization_updated", org.toJSON());
    }

    res.status(200).json({
      success: true,
      message: applyToAllActive
        ? `Synced ${targetKeys.length} active add-on(s) to subscription dates for "${org.name}".`
        : `Add-on dates updated successfully for "${org.name}".`,
      data: org,
    });
  } catch (error) {
    console.error("Error updating organization add-on dates:", error);
    res.status(500).json({
      success: false,
      message: "Server error while updating organization add-on dates",
    });
  }
};

// @desc    Update organization subscription start & end dates
// @route   PUT /api/organizations/:id/subscription-dates
// @access  Protected (Super Admin)
export const updateOrganizationSubscriptionDates = async (req, res) => {
  try {
    const { startsAt: rawStartsAt, expiresAt: rawExpiresAt } = req.body || {};

    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    const startsAt = parseEntitlementDate(rawStartsAt, { endOfDay: false });
    const expiresAt = parseEntitlementDate(rawExpiresAt, { endOfDay: true });

    if (!startsAt || !expiresAt) {
      return res.status(400).json({
        success: false,
        message: "Valid startsAt and expiresAt dates are required.",
      });
    }

    if (expiresAt < startsAt) {
      return res.status(400).json({
        success: false,
        message: "Subscription end date cannot be earlier than start date.",
      });
    }

    org.subscriptionStartDate = startsAt;
    org.subscriptionEndDate = expiresAt;
    if (org.isTrial) {
      org.trialStartDate = startsAt;
      org.trialEndsAt = expiresAt;
    }

    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("organization_updated", org.toJSON());
    }

    res.status(200).json({
      success: true,
      message: `Subscription dates updated successfully for "${org.name}".`,
      data: {
        ...org.toJSON(),
        isExpired: new Date() > new Date(org.subscriptionEndDate),
      },
    });
  } catch (error) {
    console.error("Error updating organization subscription dates:", error);
    res.status(500).json({
      success: false,
      message: "Server error while updating subscription dates",
    });
  }
};

// @desc    Resend Welcome Email / regenerate credentials
// @route   POST /api/organizations/:id/resend-welcome
// @access  Protected (Super Admin)
export const resendWelcomeEmail = async (req, res) => {
  try {
    const { Organization, AuthUser } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    const temporaryPassword = generateSecurePassword(org.name);
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(temporaryPassword, salt);

    // Update in Master AuthUser
    await AuthUser.updateOne(
      { _id: org.ownerId },
      { password: hashedPassword },
    );

    // Update in Tenant DB
    const tenantModels = getTenantModels(org.tenantDbName);
    await tenantModels.User.updateOne(
      { _id: org.ownerId },
      { password: hashedPassword },
    );

    const emailSent = await sendTenantWelcomeEmail({
      organization: org,
      ownerEmail: org.email,
      temporaryPassword,
      loginUrl: process.env.FRONTEND_URL,
    });

    res.status(200).json({
      success: true,
      message: "Welcome email resent with new temporary credentials.",
      emailSent,
      credentials: {
        email: org.email,
        temporaryPassword,
        loginUrl:
          process.env.FRONTEND_URL,
      },
    });
  } catch (error) {
    console.error("Error resending welcome email:", error);
    res.status(500).json({
      success: false,
      message: "Server error while resending welcome email",
    });
  }
};


// @desc    Get current organization profile (For Organization Owner)
// @route   GET /api/organizations/my-org
// @access  Protected (Org Owner / Manager)
export const getMyOrganization = async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const orgId = req.user?.organizationId || req.organization?._id;

    if (!orgId) {
      return res.status(404).json({
        success: false,
        message: "No organization profile associated with this account.",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found.",
      });
    }

    let usedSeats = 0;
    let totalLeads = 0;
    let totalFollowups = 0;

    try {
      const tenantModels = getTenantModels(org.tenantDbName);
      usedSeats = await tenantModels.User.countDocuments({
        role: "sales person",
      });
      totalLeads = await tenantModels.Lead.countDocuments();
      totalFollowups = await tenantModels.Followup.countDocuments();
    } catch (metricErr) {
      console.error(
        "Error fetching live tenant metrics for org profile:",
        metricErr,
      );
    }

    const now = new Date();
    const isExpired =
      org.subscriptionEndDate && new Date(org.subscriptionEndDate) < now;
    const remainingDays = org.subscriptionEndDate
      ? Math.ceil(
          (new Date(org.subscriptionEndDate) - now) / (1000 * 60 * 60 * 24),
        )
      : null;

    const defaults = getDefaultAISettings(org.name);
    checkAndResetDailyAiUsage(org);
    if (!org.webhookKey) {
      org.webhookKey = "sb_whk_" + crypto.randomBytes(16).toString("hex");
    }
    if (org.isModified()) {
      await org.save();
    }
    const orgJson = org.toJSON();
    const isAiConfigured = Boolean(
      org.aiSettings?.isAiConfigured !== undefined
        ? org.aiSettings.isAiConfigured
        : defaults.isAiConfigured,
    );
    const hasSalesPerson = usedSeats >= 1;

    const effectiveAiSettings = {
      ...defaults,
      ...(orgJson.aiSettings || {}),
      dailyAiUsage: org.aiSettings?.dailyAiUsage || defaults.dailyAiUsage,
      isAiConfigured,
      aiSetupCompletedAt:
        org.aiSettings?.aiSetupCompletedAt ||
        defaults.aiSetupCompletedAt ||
        null,
      services: Array.isArray(orgJson.aiSettings?.services)
        ? orgJson.aiSettings.services
        : defaults.services,
      qualificationFields: Array.isArray(orgJson.aiSettings?.qualificationFields)
        ? orgJson.aiSettings.qualificationFields
        : defaults.qualificationFields,
    };
    orgJson.aiSettings = effectiveAiSettings;
    orgJson.isAiConfigured = isAiConfigured;

    const effectiveSeats = getEffectiveOrganizationSeats(org);
    res.status(200).json({
      success: true,
      data: {
        ...orgJson,
        webhookKey: org.webhookKey,
        addons: org.addons || { whatsappCampaigns: false, biAnalyst: false, targetIntelligence: false },
        whatsappLineLimit: org.whatsappLineLimit || 1,
        whatsappConnectionMode: (org.whatsappLineLimit || 1) === 2 ? "double" : "single",
        seats: effectiveSeats,
        usedSeats,
        salesPersonCount: usedSeats,
        hasSalesPerson,
        isAiConfigured,
        remainingSeats: Math.max(0, effectiveSeats - usedSeats),
        totalLeads,
        totalFollowups,
        isExpired: !!isExpired,
        remainingDays,
      },
    });
  } catch (error) {
    console.error("Error in getMyOrganization:", error);
    res.status(500).json({
      success: false,
      message:
        error.message || "Server error while fetching organization profile",
    });
  }
};

// @desc    Regenerate organization webhook key
// @route   POST /api/organizations/my-org/regenerate-webhook-key
// @access  Protected (Org Owner / Manager)
export const regenerateWebhookKey = async (req, res) => {
  try {
    const orgId = req.user?.organizationId || req.organization?._id;
    if (!orgId) {
      return res.status(404).json({
        success: false,
        message: "No organization profile associated with this account.",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId);
    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found.",
      });
    }

    org.webhookKey = "sb_whk_" + crypto.randomBytes(16).toString("hex");
    await org.save();

    return res.status(200).json({
      success: true,
      message: "Webhook key successfully regenerated.",
      webhookKey: org.webhookKey,
    });
  } catch (error) {
    console.error("Error regenerating webhook key:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// DYNAMIC AI SETTINGS & KNOWLEDGE BASE APIS
// ==========================================

// @desc    Get current tenant organization's AI settings & effective defaults
// @route   GET /api/organizations/my-org/ai-settings
// @access  Protected (Org Owner / Manager)
export const getMyAISettings = async (req, res) => {
  try {
    const orgId = req.user?.organizationId || req.organization?._id;
    if (!orgId) {
      return res.status(404).json({
        success: false,
        message: "No organization profile associated with this account.",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId);
    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found.",
      });
    }

    const defaults = getDefaultAISettings(org.name);
    checkAndResetDailyAiUsage(org);
    if (org.isModified()) {
      await org.save();
    }
    const aiSettings = org.aiSettings || {};

    const effective = {
      isAiConfigured: Boolean(
        aiSettings.isAiConfigured !== undefined
          ? aiSettings.isAiConfigured
          : defaults.isAiConfigured,
      ),
      aiSetupCompletedAt:
        aiSettings.aiSetupCompletedAt || defaults.aiSetupCompletedAt || null,
      companyName: aiSettings.companyName || org.name || defaults.companyName,
      businessDescription:
        aiSettings.businessDescription || defaults.businessDescription || "",
      agentPersona: aiSettings.agentPersona || defaults.agentPersona,
      customInstructions:
        aiSettings.customInstructions || defaults.customInstructions,
      services: Array.isArray(aiSettings.services)
        ? aiSettings.services
        : defaults.services,
      qualificationFields: Array.isArray(aiSettings.qualificationFields)
        ? aiSettings.qualificationFields
        : defaults.qualificationFields,
      qdrantCollection:
        aiSettings.qdrantCollection || defaults.qdrantCollection,
      knowledgeDocs: aiSettings.knowledgeDocs || [],
      welcomeMessageEnabled: aiSettings.welcomeMessageEnabled === true,
      welcomeTemplateName: aiSettings.welcomeTemplateName || "",
      welcomeHeaderMediaUrl: aiSettings.welcomeHeaderMediaUrl || "",
      missedCallMessageEnabled:
        aiSettings.missedCallMessageEnabled !== undefined
          ? aiSettings.missedCallMessageEnabled
          : false,
      missedCallTemplateName: aiSettings.missedCallTemplateName || "",
      missedCallHeaderMediaUrl: aiSettings.missedCallHeaderMediaUrl || "",
      unansweredFollowupEnabled: aiSettings.unansweredFollowupEnabled === true,
      unansweredFollowupTemplateName: aiSettings.unansweredFollowupTemplateName || "",
      unansweredFollowupHeaderMediaUrl: aiSettings.unansweredFollowupHeaderMediaUrl || "",
      dailyAiUsage: aiSettings.dailyAiUsage || defaults.dailyAiUsage,
    };

    res.status(200).json({
      success: true,
      data: effective,
      isAiConfigured: effective.isAiConfigured,
      isCustomized: !!(
        org.aiSettings &&
        (org.aiSettings.services?.length > 0 || org.aiSettings.companyName)
      ),
    });
  } catch (error) {
    console.error("Error in getMyAISettings:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get organization services catalog (Mobile app & client friendly)
// @route   GET /api/organization/services or /api/organizations/services
// @access  Protected
export const getOrganizationServices = async (req, res) => {
  try {
    const orgId = req.user?.organizationId || req.organization?._id;
    let services = [];

    if (orgId) {
      const { Organization } = getMasterModels();
      const org = await Organization.findById(orgId);
      if (org) {
        const defaults = getDefaultAISettings(org.name);
        services =
          Array.isArray(org.aiSettings?.services) && org.aiSettings.services.length > 0
            ? org.aiSettings.services
            : defaults.services;
      }
    } else if (req.organization) {
      const defaults = getDefaultAISettings(req.organization.name);
      services =
        Array.isArray(req.organization.aiSettings?.services) &&
        req.organization.aiSettings.services.length > 0
          ? req.organization.aiSettings.services
          : defaults.services;
    }

    res.status(200).json({
      success: true,
      data: services,
    });
  } catch (error) {
    console.error("Error in getOrganizationServices:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get organization settings & profile (Mobile app & client friendly)
// @route   GET /api/organization/settings or /api/organizations/settings
// @access  Protected
export const getOrganizationSettings = getMyOrganization;

// @desc    Update current tenant organization's AI settings
// @route   PUT /api/organizations/my-org/ai-settings
// @access  Protected (Org Owner / Manager)
export const updateMyAISettings = async (req, res) => {
  try {
    const isAuthorized =
      req.user?.role === "sales manager" ||
      req.user?.role === "super_admin" ||
      req.user?.isOrgOwner;
    if (!isAuthorized) {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: Manager or Administrator role required.",
      });
    }

    const orgId = req.user?.organizationId || req.organization?._id;
    if (!orgId) {
      return res.status(404).json({
        success: false,
        message: "No organization profile associated with this account.",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId);
    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found.",
      });
    }

    const {
      companyName,
      businessDescription,
      agentPersona,
      customInstructions,
      services,
      qualificationFields,
      qdrantCollection,
      isAiConfigured,
      dailyQuotaLimit,
      welcomeMessageEnabled,
      welcomeTemplateName,
      welcomeHeaderMediaUrl,
      missedCallMessageEnabled,
      missedCallTemplateName,
      missedCallHeaderMediaUrl,
      unansweredFollowupEnabled,
      unansweredFollowupTemplateName,
      unansweredFollowupHeaderMediaUrl,
      serviceImagesAutoSendEnabled,
    } = req.body;

    if (!org.aiSettings) org.aiSettings = {};

    // If attempting to mark AI as configured / complete, enforce strict business validations
    if (isAiConfigured === true) {
      // 1. Mandatory Services
      const targetServices = Array.isArray(services)
        ? services
        : org.aiSettings.services || [];
      const targetFields = Array.isArray(qualificationFields)
        ? qualificationFields
        : org.aiSettings.qualificationFields || [];

      if (!targetServices || targetServices.length === 0) {
        return res.status(400).json({
          success: false,
          message:
            "An organization must configure at least 1 service in its catalog before completing AI setup.",
        });
      }

      const invalidService = targetServices.find(
        (s) => !s.name || !s.name.trim(),
      );
      if (invalidService) {
        return res.status(400).json({
          success: false,
          message: "All services in catalog must have a valid non-empty name.",
        });
      }

      if (!targetFields || targetFields.length === 0) {
        return res.status(400).json({
          success: false,
          message:
            "An organization must define at least 1 lead qualification question in its schema before completing AI setup.",
        });
      }

      const invalidField = targetFields.find(
        (f) => !f.key || !f.key.trim() || !f.label || !f.label.trim(),
      );
      if (invalidField) {
        return res.status(400).json({
          success: false,
          message:
            "All qualification fields must have a valid identifier key and display label.",
        });
      }

      org.aiSettings.isAiConfigured = true;
      org.aiSettings.aiSetupCompletedAt = new Date();
    } else if (isAiConfigured === false) {
      org.aiSettings.isAiConfigured = false;
    }

    if (companyName !== undefined) {
      org.aiSettings.companyName = companyName.trim() || org.name;
    }
    if (businessDescription !== undefined)
      org.aiSettings.businessDescription = businessDescription.trim();
    if (agentPersona !== undefined)
      org.aiSettings.agentPersona = agentPersona.trim();
    if (customInstructions !== undefined)
      org.aiSettings.customInstructions = customInstructions.trim();
    if (Array.isArray(services)) {
      org.aiSettings.services = services;
      org.markModified("aiSettings");
      org.markModified("aiSettings.services");
    }
    if (Array.isArray(qualificationFields)) {
      org.aiSettings.qualificationFields = qualificationFields;
      org.markModified("aiSettings");
    }
    if (qdrantCollection !== undefined) {
      const safeCollection = sanitizeOrgCollectionName(qdrantCollection, org._id);
      if (typeof qdrantCollection === "string" && qdrantCollection.trim() && !safeCollection) {
        return res.status(400).json({
          success: false,
          message: "qdrantCollection cannot reference another organization's knowledge base.",
        });
      }
      org.aiSettings.qdrantCollection = safeCollection;
    }
    if (dailyQuotaLimit !== undefined) {
      // Daily quota is fixed at 500 for organizations
      checkAndResetDailyAiUsage(org);
      org.aiSettings.dailyAiUsage.dailyQuotaLimit = 500;
      org.markModified("aiSettings");
    }
    const enablingAutomation =
      (welcomeMessageEnabled === true && org.aiSettings.welcomeMessageEnabled !== true) ||
      (missedCallMessageEnabled === true && org.aiSettings.missedCallMessageEnabled !== true) ||
      (unansweredFollowupEnabled === true && org.aiSettings.unansweredFollowupEnabled !== true);

    if (enablingAutomation) {
      const paymentGate = await assertMetaPaymentReady(org);
      if (!paymentGate.allowed) {
        return res.status(402).json({
          success: false,
          code: paymentGate.code,
          message:
            "Enable payment in Meta Business Manager before enabling WhatsApp template automations.",
          billingUrl: paymentGate.billingUrl,
          wabaSettingsUrl: paymentGate.wabaSettingsUrl,
        });
      }
    }

    if (welcomeMessageEnabled !== undefined) {
      org.aiSettings.welcomeMessageEnabled = Boolean(welcomeMessageEnabled);
    }
    if (welcomeTemplateName !== undefined) {
      org.aiSettings.welcomeTemplateName = String(welcomeTemplateName || "").trim();
    }
    if (welcomeHeaderMediaUrl !== undefined) {
      org.aiSettings.welcomeHeaderMediaUrl = String(welcomeHeaderMediaUrl || "").trim();
    }
    if (missedCallMessageEnabled !== undefined) {
      org.aiSettings.missedCallMessageEnabled = Boolean(missedCallMessageEnabled);
    }
    if (missedCallTemplateName !== undefined) {
      org.aiSettings.missedCallTemplateName = String(missedCallTemplateName || "").trim();
    }
    if (missedCallHeaderMediaUrl !== undefined) {
      org.aiSettings.missedCallHeaderMediaUrl = String(missedCallHeaderMediaUrl || "").trim();
    }
    if (unansweredFollowupEnabled !== undefined) {
      org.aiSettings.unansweredFollowupEnabled = Boolean(unansweredFollowupEnabled);
    }
    if (unansweredFollowupTemplateName !== undefined) {
      org.aiSettings.unansweredFollowupTemplateName = String(unansweredFollowupTemplateName || "").trim();
    }
    if (unansweredFollowupHeaderMediaUrl !== undefined) {
      org.aiSettings.unansweredFollowupHeaderMediaUrl = String(unansweredFollowupHeaderMediaUrl || "").trim();
    }
    if (serviceImagesAutoSendEnabled !== undefined) {
      org.aiSettings.serviceImagesAutoSendEnabled = Boolean(serviceImagesAutoSendEnabled);
    }

    await org.save();

    // Cross-sync welcome message settings to tenant database SystemSettings
    if (
      org.tenantDbName &&
      (welcomeMessageEnabled !== undefined ||
        welcomeTemplateName !== undefined ||
        missedCallMessageEnabled !== undefined ||
        missedCallTemplateName !== undefined)
    ) {
      try {
        const tenantModels = getTenantModels(org.tenantDbName);
        if (tenantModels?.SystemSettings) {
          let tenantSettings = await tenantModels.SystemSettings.findOne();
          if (!tenantSettings) {
            tenantSettings = new tenantModels.SystemSettings();
          }
          if (welcomeMessageEnabled !== undefined) {
            tenantSettings.welcomeMessageEnabled = Boolean(welcomeMessageEnabled);
          }
          if (missedCallMessageEnabled !== undefined) {
            tenantSettings.missedCallMessageEnabled = Boolean(missedCallMessageEnabled);
          }
          await tenantSettings.save();
        }
      } catch (tErr) {
        console.error(
          "Error syncing tenant SystemSettings in updateMyAISettings:",
          tErr.message,
        );
      }
    }

    const responseSettings = org.aiSettings.toObject
      ? org.aiSettings.toObject()
      : { ...org.aiSettings };
    delete responseSettings.geminiApiKey;

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("ai_settings_updated", responseSettings);
      io.to(`org_${org._id}`).emit("organization_updated", org.toJSON());
    }

    res.status(200).json({
      success: true,
      message: "Organization AI settings updated successfully.",
      data: responseSettings,
      isAiConfigured: org.aiSettings.isAiConfigured,
    });
  } catch (error) {
    console.error("Error in updateMyAISettings:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Upload & ingest knowledge document to organization Qdrant collection
// @route   POST /api/organizations/my-org/knowledge-base/upload
// @access  Protected (Org Owner / Manager)
export const uploadKnowledgeDoc = async (req, res) => {
  try {
    const isAuthorized =
      req.user?.role === "sales manager" ||
      req.user?.role === "super_admin" ||
      req.user?.isOrgOwner;
    if (!isAuthorized) {
      if (req.file?.path && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(403).json({
        success: false,
        message: "Access forbidden: Manager or Administrator role required.",
      });
    }

    const orgId = req.user?.organizationId || req.organization?._id;
    if (!orgId) {
      if (req.file?.path && fs.existsSync(req.file.path))
        fs.unlinkSync(req.file.path);
      return res.status(404).json({
        success: false,
        message: "No organization associated with this account.",
      });
    }

    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "Please upload a document file (PDF, DOCX, TXT, MD).",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId);
    if (!org) {
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(404).json({
        success: false,
        message: "Organization not found.",
      });
    }

    const docRecord = await ingestDocumentForOrg({
      organization: org,
      filePath: req.file.path,
      originalName: req.file.originalname,
      fileSize: req.file.size,
    });

    if (fs.existsSync(req.file.path)) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (cleanErr) {}
    }

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit(
        "ai_knowledge_updated",
        org.aiSettings?.knowledgeDocs,
      );
    }

    res.status(201).json({
      success: true,
      message: `Document '${req.file.originalname}' indexed successfully into Qdrant (${docRecord.chunkCount} chunks).`,
      data: docRecord,
    });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (cleanErr) {}
    }
    console.error("Error in uploadKnowledgeDoc:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Document indexing failed.",
    });
  }
};

// @desc    Delete a knowledge document from organization Qdrant collection
// @route   DELETE /api/organizations/my-org/knowledge-base/:docId
// @access  Protected (Org Owner / Manager)
export const deleteKnowledgeDoc = async (req, res) => {
  try {
    const isAuthorized =
      req.user?.role === "sales manager" ||
      req.user?.role === "super_admin" ||
      req.user?.isOrgOwner;
    if (!isAuthorized) {
      return res.status(403).json({
        success: false,
        message: "Access forbidden: Manager or Administrator role required.",
      });
    }

    const orgId = req.user?.organizationId || req.organization?._id;
    const { docId } = req.params;

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId);
    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found.",
      });
    }

    await deleteDocumentForOrg({ organization: org, docId });

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit(
        "ai_knowledge_updated",
        org.aiSettings?.knowledgeDocs,
      );
    }

    res.status(200).json({
      success: true,
      message: "Document removed from knowledge base.",
      docId,
    });
  } catch (error) {
    console.error("Error in deleteKnowledgeDoc:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// SUPER ADMIN AI SETTINGS ENDPOINTS
// ==========================================

export const getOrgAISettings = async (req, res) => {
  try {
    const { id } = req.params;
    const { Organization } = getMasterModels();
    const org = await Organization.findById(id);
    if (!org) {
      return res
        .status(404)
        .json({ success: false, message: "Organization not found." });
    }

    const defaults = getDefaultAISettings(org.name);
    checkAndResetDailyAiUsage(org);
    if (org.isModified()) {
      await org.save();
    }
    const aiSettings = org.aiSettings || {};

    const effective = {
      companyName: aiSettings.companyName || org.name || defaults.companyName,
      businessDescription:
        aiSettings.businessDescription || defaults.businessDescription || "",
      agentPersona: aiSettings.agentPersona || defaults.agentPersona,
      customInstructions:
        aiSettings.customInstructions || defaults.customInstructions,
      services: Array.isArray(aiSettings.services)
        ? aiSettings.services
        : defaults.services,
      qualificationFields: Array.isArray(aiSettings.qualificationFields)
        ? aiSettings.qualificationFields
        : defaults.qualificationFields,
      qdrantCollection:
        aiSettings.qdrantCollection || defaults.qdrantCollection,
      knowledgeDocs: aiSettings.knowledgeDocs || [],
      welcomeMessageEnabled: aiSettings.welcomeMessageEnabled === true,
      welcomeTemplateName: aiSettings.welcomeTemplateName || "",
      welcomeHeaderMediaUrl: aiSettings.welcomeHeaderMediaUrl || "",
      missedCallMessageEnabled:
        aiSettings.missedCallMessageEnabled !== undefined
          ? aiSettings.missedCallMessageEnabled
          : false,
      missedCallTemplateName: aiSettings.missedCallTemplateName || "",
      missedCallHeaderMediaUrl: aiSettings.missedCallHeaderMediaUrl || "",
      unansweredFollowupEnabled: aiSettings.unansweredFollowupEnabled === true,
      unansweredFollowupTemplateName: aiSettings.unansweredFollowupTemplateName || "",
      unansweredFollowupHeaderMediaUrl: aiSettings.unansweredFollowupHeaderMediaUrl || "",
      dailyAiUsage: aiSettings.dailyAiUsage || defaults.dailyAiUsage,
    };

    res.status(200).json({ success: true, data: effective });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const updateOrgAISettings = async (req, res) => {
  try {
    const { id } = req.params;
    const { Organization } = getMasterModels();
    const org = await Organization.findById(id);
    if (!org) {
      return res
        .status(404)
        .json({ success: false, message: "Organization not found." });
    }

    const {
      companyName,
      businessDescription,
      agentPersona,
      customInstructions,
      services,
      qualificationFields,
      qdrantCollection,
      dailyQuotaLimit,
      welcomeMessageEnabled,
      welcomeTemplateName,
      welcomeHeaderMediaUrl,
      missedCallMessageEnabled,
      missedCallTemplateName,
      missedCallHeaderMediaUrl,
      unansweredFollowupEnabled,
      unansweredFollowupTemplateName,
      unansweredFollowupHeaderMediaUrl,
      serviceImagesAutoSendEnabled,
    } = req.body;

    if (!org.aiSettings) org.aiSettings = {};

    if (companyName !== undefined)
      org.aiSettings.companyName = companyName.trim();
    if (businessDescription !== undefined)
      org.aiSettings.businessDescription = businessDescription.trim();
    if (agentPersona !== undefined)
      org.aiSettings.agentPersona = agentPersona.trim();
    if (customInstructions !== undefined)
      org.aiSettings.customInstructions = customInstructions.trim();
    if (Array.isArray(services)) {
      org.aiSettings.services = services;
      org.markModified("aiSettings");
      org.markModified("aiSettings.services");
    }
    if (Array.isArray(qualificationFields)) {
      org.aiSettings.qualificationFields = qualificationFields;
      org.markModified("aiSettings");
    }
    if (qdrantCollection !== undefined) {
      const safeCollection = sanitizeOrgCollectionName(qdrantCollection, org._id);
      if (typeof qdrantCollection === "string" && qdrantCollection.trim() && !safeCollection) {
        return res.status(400).json({
          success: false,
          message: "qdrantCollection cannot reference another organization's knowledge base.",
        });
      }
      org.aiSettings.qdrantCollection = safeCollection;
    }
    if (dailyQuotaLimit !== undefined) {
      const parsedLimit = parseInt(dailyQuotaLimit, 10);
      if (!isNaN(parsedLimit) && parsedLimit > 0) {
        if (!org.aiSettings.dailyAiUsage) {
          org.aiSettings.dailyAiUsage = {};
        }
        org.aiSettings.dailyAiUsage.dailyQuotaLimit = parsedLimit;
        org.markModified("aiSettings");
      }
    }
    const enablingAutomation =
      (welcomeMessageEnabled === true && org.aiSettings.welcomeMessageEnabled !== true) ||
      (missedCallMessageEnabled === true && org.aiSettings.missedCallMessageEnabled !== true) ||
      (unansweredFollowupEnabled === true && org.aiSettings.unansweredFollowupEnabled !== true);

    if (enablingAutomation) {
      const paymentGate = await assertMetaPaymentReady(org);
      if (!paymentGate.allowed) {
        return res.status(402).json({
          success: false,
          code: paymentGate.code,
          message:
            "Enable payment in Meta Business Manager before enabling WhatsApp template automations.",
          billingUrl: paymentGate.billingUrl,
          wabaSettingsUrl: paymentGate.wabaSettingsUrl,
        });
      }
    }

    if (welcomeMessageEnabled !== undefined) {
      org.aiSettings.welcomeMessageEnabled = Boolean(welcomeMessageEnabled);
    }
    if (welcomeTemplateName !== undefined) {
      org.aiSettings.welcomeTemplateName = String(welcomeTemplateName || "").trim();
    }
    if (welcomeHeaderMediaUrl !== undefined) {
      org.aiSettings.welcomeHeaderMediaUrl = String(welcomeHeaderMediaUrl || "").trim();
    }
    if (missedCallMessageEnabled !== undefined) {
      org.aiSettings.missedCallMessageEnabled = Boolean(missedCallMessageEnabled);
    }
    if (missedCallTemplateName !== undefined) {
      org.aiSettings.missedCallTemplateName = String(missedCallTemplateName || "").trim();
    }
    if (missedCallHeaderMediaUrl !== undefined) {
      org.aiSettings.missedCallHeaderMediaUrl = String(missedCallHeaderMediaUrl || "").trim();
    }
    if (unansweredFollowupEnabled !== undefined) {
      org.aiSettings.unansweredFollowupEnabled = Boolean(unansweredFollowupEnabled);
    }
    if (unansweredFollowupTemplateName !== undefined) {
      org.aiSettings.unansweredFollowupTemplateName = String(unansweredFollowupTemplateName || "").trim();
    }
    if (unansweredFollowupHeaderMediaUrl !== undefined) {
      org.aiSettings.unansweredFollowupHeaderMediaUrl = String(unansweredFollowupHeaderMediaUrl || "").trim();
    }
    if (serviceImagesAutoSendEnabled !== undefined) {
      org.aiSettings.serviceImagesAutoSendEnabled = Boolean(serviceImagesAutoSendEnabled);
    }

    await org.save();

    // Cross-sync welcome message settings to tenant database SystemSettings
    if (
      org.tenantDbName &&
      (welcomeMessageEnabled !== undefined ||
        missedCallMessageEnabled !== undefined)
    ) {
      try {
        const tenantModels = getTenantModels(org.tenantDbName);
        if (tenantModels?.SystemSettings) {
          let tenantSettings = await tenantModels.SystemSettings.findOne();
          if (!tenantSettings) {
            tenantSettings = new tenantModels.SystemSettings();
          }
          if (missedCallMessageEnabled !== undefined) {
            tenantSettings.missedCallMessageEnabled = Boolean(missedCallMessageEnabled);
          }
          if (welcomeMessageEnabled !== undefined) {
            tenantSettings.welcomeMessageEnabled = Boolean(welcomeMessageEnabled);
          }
          await tenantSettings.save();
        }
      } catch (tErr) {
        console.error(
          "Error syncing tenant SystemSettings in updateOrgAISettings:",
          tErr.message,
        );
      }
    }

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("ai_settings_updated", org.aiSettings);
      io.to(`org_${org._id}`).emit("organization_updated", org.toJSON());
    }

    res.status(200).json({
      success: true,
      message: "Organization AI settings updated successfully.",
      data: org.aiSettings,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const uploadOrgKnowledgeDoc = async (req, res) => {
  try {
    const { id } = req.params;
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "Please upload a document file (PDF, DOCX, TXT, MD).",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(id);
    if (!org) {
      if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res
        .status(404)
        .json({ success: false, message: "Organization not found." });
    }

    const docRecord = await ingestDocumentForOrg({
      organization: org,
      filePath: req.file.path,
      originalName: req.file.originalname,
      fileSize: req.file.size,
    });

    if (fs.existsSync(req.file.path)) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (cleanErr) {}
    }

    res.status(201).json({
      success: true,
      message: `Document '${req.file.originalname}' indexed successfully into Qdrant.`,
      data: docRecord,
    });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (cleanErr) {}
    }
    res.status(500).json({ success: false, message: error.message });
  }
};

export const deleteOrgKnowledgeDoc = async (req, res) => {
  try {
    const { id, docId } = req.params;
    const { Organization } = getMasterModels();
    const org = await Organization.findById(id);
    if (!org) {
      return res
        .status(404)
        .json({ success: false, message: "Organization not found." });
    }

    await deleteDocumentForOrg({ organization: org, docId });

    res.status(200).json({
      success: true,
      message: "Document removed from knowledge base.",
      docId,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Upload an image for a service
// @route   POST /api/organizations/my-org/services/upload-image
// @access  Protected (Manager or Owner)
export const uploadServiceImage = async (req, res) => {
  try {
    const files =
      Array.isArray(req.files) && req.files.length > 0
        ? req.files
        : req.file
          ? [req.file]
          : [];

    if (files.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No image file provided",
      });
    }

    const uploaded = files.map((f) => ({
      url: `/uploads/services/${f.filename}`,
      fileName: f.filename,
      originalName: f.originalname,
      title: f.originalname.replace(/\.[^/.]+$/, ""),
      description: "",
      size: f.size,
    }));

    res.status(200).json({
      success: true,
      message: `${files.length} service image(s) uploaded successfully`,
      url: uploaded[0].url,
      images: uploaded,
      files: uploaded,
      fileName: files[0].filename,
      originalName: files[0].originalname,
      size: files[0].size,
    });
  } catch (error) {
    console.error("Error in uploadServiceImage:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to upload service image",
    });
  }
};

// @desc    Upgrade a guest organization to a full CRM subscription
// @route   POST /api/organizations/:id/upgrade-guest
// @access  Protected (Super Admin)
export const upgradeGuestOrganization = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      seats = 1,
      subscriptionPlan = "quarterly",
      months,
      subscriptionStartDate,
      amountPaid = 0,
      pricingPerSeat,
      paymentMethod = "Manual",
      addons = {},
      notes,
      ownerEmail,
      ownerPassword,
    } = req.body || {};

    const { Organization, AuthUser } = getMasterModels();
    const org = await Organization.findById(id);

    if (!org) {
      return res.status(404).json({
        success: false,
        code: "ORGANIZATION_NOT_FOUND",
        message: "Organization not found",
      });
    }

    // Idempotency: If already CRM, return safe success without repeating side effects
    if (org.accountType === "crm") {
      return res.status(200).json({
        success: true,
        message: "Organization is already upgraded to CRM.",
        data: org,
      });
    }

    const seatCount = parseInt(seats, 10);
    if (isNaN(seatCount) || seatCount < 1) {
      return res.status(400).json({
        success: false,
        code: "VALIDATION_ERROR",
        message: "Seats must be a positive integer of at least 1.",
      });
    }

    const paidAmount = Number(amountPaid);
    if (isNaN(paidAmount) || paidAmount < 0) {
      return res.status(400).json({
        success: false,
        code: "VALIDATION_ERROR",
        message: "Amount paid cannot be negative.",
      });
    }

    let normalizedPlan = (subscriptionPlan || "quarterly").toLowerCase().trim();
    if (normalizedPlan === "annual") normalizedPlan = "annually";
    const allowedPlans = ["quarterly", "annually"];
    if (!allowedPlans.includes(normalizedPlan)) {
      return res.status(400).json({
        success: false,
        code: "VALIDATION_ERROR",
        message: `Invalid subscriptionPlan '${subscriptionPlan}'. Allowed values: ${allowedPlans.join(", ")}.`,
      });
    }

    const durationMonths = getDurationMonthsForPlan(normalizedPlan);

    const startDate = subscriptionStartDate
      ? new Date(subscriptionStartDate)
      : new Date();
    const endDate = calculateSubscriptionEndDate(startDate, durationMonths);

    // In-place upgrade: preserve existing tenantDbName, ownerId, events, contacts!
    org.accountType = "crm";
    org.seats = seatCount;
    org.amountPaid = paidAmount;
    org.pricingPerSeat =
      pricingPerSeat != null
        ? Number(pricingPerSeat)
        : Math.round(paidAmount / seatCount);
    org.paymentMethod = paymentMethod;
    org.subscriptionPlan = normalizedPlan;
    org.subscriptionStartDate = startDate;
    org.subscriptionEndDate = endDate;

    // Optional Owner Email Update
    const cleanedOwnerEmail =
      typeof ownerEmail === "string" ? ownerEmail.trim().toLowerCase() : "";
    if (cleanedOwnerEmail && !cleanedOwnerEmail.includes("@guest.salesbuster.ai")) {
      org.email = cleanedOwnerEmail;
    }

    if (notes) {
      org.notes = (org.notes ? org.notes + "\n" : "") + notes;
    }
    if (addons) {
      org.addons = {
        whatsappCampaigns: Boolean(addons.whatsappCampaigns ?? org.addons?.whatsappCampaigns),
        biAnalyst: Boolean(addons.biAnalyst ?? org.addons?.biAnalyst),
        targetIntelligence: Boolean(addons.targetIntelligence ?? org.addons?.targetIntelligence),
        marketingRoi: Boolean(addons.marketingRoi ?? org.addons?.marketingRoi),
        extraAppConnections: Boolean(addons.extraAppConnections ?? org.addons?.extraAppConnections),
      };
      for (const [key, addonId] of [["whatsappCampaigns", "whatsapp_campaigns"], ["biAnalyst", "bi_analyst"], ["targetIntelligence", "target_intelligence"], ["marketingRoi", "marketing_roi"], ["extraAppConnections", "extra_app_connections"]]) {
        if (addons[key] !== undefined) syncAdminAddonEntitlement(org, addonId, Boolean(addons[key]));
      }
    }

    await org.save();

    // Password & Credentials Setup for the Upgraded Owner
    const finalPassword =
      typeof ownerPassword === "string" && ownerPassword.trim().length >= 6
        ? ownerPassword.trim()
        : generateSecurePassword(org.name);

    let hashedPassword = null;
    try {
      const salt = await bcrypt.genSalt(10);
      hashedPassword = await bcrypt.hash(finalPassword, salt);
    } catch (hashErr) {
      console.warn("[upgradeGuestOrganization] bcrypt hash warning:", hashErr.message);
    }

    // Update Master AuthUser (Password & Email)
    if (AuthUser && org.ownerId && hashedPassword) {
      try {
        const authUserUpdate = { password: hashedPassword };
        if (cleanedOwnerEmail && !cleanedOwnerEmail.includes("@guest.salesbuster.ai")) {
          authUserUpdate.email = cleanedOwnerEmail;
        }
        await AuthUser.updateOne({ _id: org.ownerId }, authUserUpdate);
      } catch (authErr) {
        console.warn("[upgradeGuestOrganization] AuthUser update warning:", authErr.message);
      }
    }

    // Update Tenant DB User (Password & Email)
    if (org.ownerId && org.tenantDbName && hashedPassword) {
      try {
        const tenantModels = getTenantModels(org.tenantDbName);
        if (tenantModels?.User) {
          const tenantUserUpdate = { password: hashedPassword };
          if (cleanedOwnerEmail && !cleanedOwnerEmail.includes("@guest.salesbuster.ai")) {
            tenantUserUpdate.email = cleanedOwnerEmail;
          }
          await tenantModels.User.updateOne({ _id: org.ownerId }, tenantUserUpdate);
        }
      } catch (tenantErr) {
        console.warn("[upgradeGuestOrganization] Tenant User update warning:", tenantErr.message);
      }
    }

    // Dispatch Tenant Welcome Email with credentials if real business email exists
    let welcomeEmailSent = false;
    const recipientEmail = cleanedOwnerEmail || org.email;
    if (recipientEmail && !recipientEmail.includes("@guest.salesbuster.ai")) {
      try {
        welcomeEmailSent = await sendTenantWelcomeEmail({
          organization: org,
          ownerEmail: recipientEmail,
          temporaryPassword: finalPassword,
          loginUrl: process.env.FRONTEND_URL,
        });
      } catch (mailErr) {
        console.warn("[upgradeGuestOrganization] sendTenantWelcomeEmail error:", mailErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: "Guest organization successfully upgraded to CRM.",
      data: org,
      credentials: {
        email: recipientEmail,
        temporaryPassword: finalPassword,
        welcomeEmailSent: Boolean(welcomeEmailSent),
        loginUrl: process.env.FRONTEND_URL,
      },
    });
  } catch (error) {
    console.error("[upgradeGuestOrganization] Error upgrading organization:", error);
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      message: "Server error while upgrading guest organization.",
    });
  }
};

// @desc    Permanently delete an organization, drop its tenant DB, and clear all associated master records
// @route   DELETE /api/organizations/:id
// @access  Protected (Super Admin / Developer)
export const deleteOrganization = async (req, res) => {
  try {
    const { id } = req.params;
    const masterModels = getMasterModels();
    const {
      Organization,
      AuthUser,
      UserSession,
      WAAccount,
      WAWebhookEvent,
      InstagramAccount,
      MarketingCampaign,
      CashfreeOrder,
      ApiActivityLog,
      WalletTransaction,
      ShortUrl,
      ShowcaseService,
    } = masterModels;

    const org = await Organization.findById(id);
    if (!org) {
      return res.status(404).json({
        success: false,
        code: "ORGANIZATION_NOT_FOUND",
        message: "Organization not found.",
      });
    }

    const orgIdStr = String(org._id);
    const tenantDbName = org.tenantDbName;
    const masterDbName = process.env.MASTER_DB_NAME;

    // 1. Drop isolated tenant database if present (never drop the master DB)
    if (tenantDbName && tenantDbName !== masterDbName) {
      try {
        const tenantConn = mongoose.connection.useDb(tenantDbName);
        await tenantConn.dropDatabase();
        clearTenantModelsCache(tenantDbName);
        console.log(`[deleteOrganization] Dropped tenant DB: ${tenantDbName}`);
      } catch (dbErr) {
        console.warn(`[deleteOrganization] Failed to drop tenant DB ${tenantDbName}:`, dbErr.message);
      }
    }

    // 2. Clear all Master DB records linked to this organization
    await Promise.allSettled([
      AuthUser?.deleteMany({
        $or: [
          { organizationId: org._id },
          ...(tenantDbName ? [{ tenantDbName }] : []),
        ],
      }),
      UserSession?.deleteMany({
        $or: [
          { organizationId: orgIdStr },
          ...(tenantDbName ? [{ tenantDbName }] : []),
        ],
      }),
      WAAccount?.deleteMany({ organizationId: org._id }),
      WAWebhookEvent?.deleteMany({ organizationId: org._id }),
      InstagramAccount?.deleteMany({ organizationId: org._id }),
      MarketingCampaign?.deleteMany({ organizationId: org._id }),
      CashfreeOrder?.deleteMany({ organizationId: org._id }),
      WalletTransaction?.deleteMany({ organizationId: org._id }),
      ShortUrl?.deleteMany({ organizationId: org._id }),
      ShowcaseService?.deleteMany({ organizationId: org._id }),
      SupportTicket?.deleteMany({ organizationId: org._id }),
      ApiActivityLog?.deleteMany({ organizationId: orgIdStr }),
    ]);

    // 3. Delete the Organization document
    await Organization.findByIdAndDelete(org._id);

    return res.status(200).json({
      success: true,
      message: `Organization "${org.name}" and all associated data have been permanently deleted.`,
    });
  } catch (error) {
    console.error("[deleteOrganization] Error deleting organization:", error);
    return res.status(500).json({
      success: false,
      code: "SERVER_ERROR",
      message: "Server error while deleting organization.",
    });
  }
};

// ==========================================
// Per-Organization Self-Service Configuration
// ==========================================

export const getMyOrgConfig = async (req, res) => {
  try {
    const orgId = req.user?.organizationId;
    if (!orgId) {
      return res.status(200).json({
        success: true,
        config: resolveOrgConfig({}),
        defaults: DEFAULT_ORG_CONFIG,
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId).select("name orgConfig").lean();
    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    const config = resolveOrgConfig(org);
    return res.status(200).json({
      success: true,
      organizationName: org.name || "",
      config,
      defaults: DEFAULT_ORG_CONFIG,
    });
  } catch (error) {
    console.error("[getMyOrgConfig] Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load organization configuration",
    });
  }
};

export const updateMyOrgConfig = async (req, res) => {
  try {
    const orgId = req.user?.organizationId;
    if (!orgId) {
      return res.status(400).json({
        success: false,
        message: "No organization associated with this account",
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId);
    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    const patch = req.body?.config && typeof req.body.config === "object"
      ? req.body.config
      : req.body || {};

    const nextConfig = mergeOrgConfigPatch(org.orgConfig || {}, patch);
    org.orgConfig = nextConfig;
    org.markModified("orgConfig");
    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("org_config:updated", {
        organizationId: org._id.toString(),
        config: nextConfig,
      });
    }

    return res.status(200).json({
      success: true,
      message: "Organization customization saved",
      config: nextConfig,
    });
  } catch (error) {
    console.error("[updateMyOrgConfig] Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to save organization configuration",
    });
  }
};

const VALID_CONFIG_SECTIONS = new Set([
  "branding",
  "locale",
  "terminology",
  "crm",
  "followups",
  "ai",
  "comms",
  "calls",
  "salesCoach",
  "notifications",
]);

export const resetMyOrgConfigSection = async (req, res) => {
  try {
    const orgId = req.user?.organizationId;
    const section = String(req.params.section || "").trim();
    if (!orgId) {
      return res.status(400).json({
        success: false,
        message: "No organization associated with this account",
      });
    }
    if (!VALID_CONFIG_SECTIONS.has(section)) {
      return res.status(400).json({
        success: false,
        message: `Invalid configuration section: ${section}`,
      });
    }

    const { Organization } = getMasterModels();
    const org = await Organization.findById(orgId);
    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    const current = resolveOrgConfig(org.orgConfig || {});
    current[section] = resolveOrgConfig({})[section];
    org.orgConfig = current;
    org.markModified("orgConfig");
    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("org_config:updated", {
        organizationId: org._id.toString(),
        config: current,
      });
    }

    return res.status(200).json({
      success: true,
      message: `Reset ${section} settings to default`,
      config: current,
    });
  } catch (error) {
    console.error("[resetMyOrgConfigSection] Error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to reset configuration section",
    });
  }
};
