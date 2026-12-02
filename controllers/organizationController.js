import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import fs from "fs";
import crypto from "crypto";
import {
  getMasterModels,
  getTenantModels,
  generateTenantDbName,
  generateSecurePassword,
} from "../services/tenantManager.js";
import { getDefaultAISettings } from "../models/Organization.js";
import { getEffectiveOrganizationSeats } from "../services/addonEntitlementService.js";
import {
  ingestDocumentForOrg,
  deleteDocumentForOrg,
  listDocumentsForOrg,
} from "../services/knowledgeService.js";
import { sendTenantWelcomeEmail } from "../helpers/emailHelper.js";
import { getIO } from "../socket/socket.js";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { encryptApiKey, decryptApiKey } from "../utils/encryption.js";
import { invalidateVectorStoreForOrg } from "../ai/aiService.js";
import { checkAndResetDailyAiUsage } from "../services/aiUsageService.js";
import { isAddonActive } from "../services/addonEntitlementService.js";

const syncAdminAddonEntitlement = (org, addonId, enabled) => {
  org.addonEntitlements = org.addonEntitlements || [];
  const latest = [...org.addonEntitlements].reverse().find((item) => item.addonId === addonId);
  if (!enabled) {
    if (latest) latest.expiresAt = new Date();
    return;
  }
  const end = org.subscriptionEndDate ? new Date(org.subscriptionEndDate) : null;
  if (!end || end <= new Date()) return;
  if (latest && new Date(latest.expiresAt) > new Date()) {
    latest.expiresAt = end;
    latest.source = "admin";
  } else {
    org.addonEntitlements.push({ addonId, startsAt: new Date(), expiresAt: end, source: "admin" });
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
        cloudTelephony: Boolean(addons?.cloudTelephony),
        ivrSystem: Boolean(addons?.ivrSystem),
      },
      addonEntitlements: [
        ["whatsappCampaigns", "whatsapp_campaigns"],
        ["biAnalyst", "bi_analyst"],
        ["targetIntelligence", "target_intelligence"],
        ["marketingRoi", "marketing_roi"],
        ["cloudTelephony", "cloud_telephony"],
        ["ivrSystem", "ivr_system"],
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
          process.env.FRONTEND_URL || "https://crm.salesbuster.com/login",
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
            process.env.FRONTEND_URL || "https://crm.salesbuster.com/login",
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
    try {
      const tenantModels = getTenantModels(org.tenantDbName);
      usedSeats = await tenantModels.User.countDocuments({
        role: "sales person",
      });
    } catch (e) {
      console.error(`Error counting users for ${org.tenantDbName}:`, e);
    }

    const isExpired =
      org.subscriptionEndDate && new Date() > new Date(org.subscriptionEndDate);

    const effectiveSeats = getEffectiveOrganizationSeats(org);
    res.status(200).json({
      success: true,
      data: {
        ...org.toJSON(),
        whatsappLineLimit: org.whatsappLineLimit || 1,
        whatsappConnectionMode: (org.whatsappLineLimit || 1) === 2 ? "double" : "single",
        seats: effectiveSeats,
        usedSeats,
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
      org.subscriptionEndDate && new Date(org.subscriptionEndDate) > now
        ? new Date(org.subscriptionEndDate)
        : now;

    const newEndDate = calculateSubscriptionEndDate(baseDate, renewalMonths);

    org.subscriptionPlan = targetPlan;
    org.subscriptionStartDate = baseDate;
    org.subscriptionEndDate = newEndDate;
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

    // Accept "single" / "double" aliases
    if (!whatsappLineLimit && whatsappConnectionMode) {
      const mode = String(whatsappConnectionMode).toLowerCase().trim();
      if (mode === "single" || mode === "1") whatsappLineLimit = 1;
      else if (mode === "double" || mode === "dual" || mode === "2") whatsappLineLimit = 2;
    }

    const limit = parseInt(whatsappLineLimit, 10);
    if (![1, 2].includes(limit)) {
      return res.status(400).json({
        success: false,
        message: "whatsappLineLimit must be 1 (Single Line) or 2 (Dual Lines). You can also pass whatsappConnectionMode: 'single' or 'double'.",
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
    const { whatsappCampaigns, biAnalyst, targetIntelligence, marketingRoi, cloudTelephony, ivrSystem } = req.body;

    const { Organization } = getMasterModels();
    const org = await Organization.findById(req.params.id);

    if (!org) {
      return res.status(404).json({
        success: false,
        message: "Organization not found",
      });
    }

    if (!org.addons) {
      org.addons = {
        whatsappCampaigns: false,
        biAnalyst: false,
        targetIntelligence: false,
        marketingRoi: false,
        cloudTelephony: false,
        ivrSystem: false,
      };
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
    if (cloudTelephony !== undefined) {
      org.addons.cloudTelephony = Boolean(cloudTelephony);
      syncAdminAddonEntitlement(org, "cloud_telephony", Boolean(cloudTelephony));
    }
    if (ivrSystem !== undefined) {
      org.addons.ivrSystem = Boolean(ivrSystem);
      syncAdminAddonEntitlement(org, "ivr_system", Boolean(ivrSystem));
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
      loginUrl: process.env.FRONTEND_URL || "https://crm.salesbuster.com/login",
    });

    res.status(200).json({
      success: true,
      message: "Welcome email resent with new temporary credentials.",
      emailSent,
      credentials: {
        email: org.email,
        temporaryPassword,
        loginUrl:
          process.env.FRONTEND_URL || "https://crm.salesbuster.com/login",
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

    const rawGeminiKey = decryptApiKey(aiSettings.geminiApiKey || "");
    const isGeminiKeyConfigured = Boolean(rawGeminiKey);
    const maskedGeminiApiKey = rawGeminiKey
      ? rawGeminiKey.length > 8
        ? rawGeminiKey.slice(0, 4) + "..." + rawGeminiKey.slice(-4)
        : "********"
      : "";

    const effective = {
      geminiApiKey: maskedGeminiApiKey,
      maskedGeminiApiKey,
      isGeminiKeyConfigured,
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
      welcomeMessageTemplate: aiSettings.welcomeMessageTemplate || "",
      welcomeMessageFallbackService: aiSettings.welcomeMessageFallbackService || "",
      missedCallMessageEnabled:
        aiSettings.missedCallMessageEnabled !== undefined
          ? aiSettings.missedCallMessageEnabled
          : true,
      missedCallMessageTemplate: aiSettings.missedCallMessageTemplate || "",
      missedCallDifferentNumberTemplate:
        aiSettings.missedCallDifferentNumberTemplate || "",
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
      geminiApiKey,
      dailyQuotaLimit,
      quotaSplit,
      welcomeMessageTemplate,
      welcomeMessageFallbackService,
      missedCallMessageEnabled,
      missedCallMessageTemplate,
      missedCallDifferentNumberTemplate,
      serviceImagesAutoSendEnabled,
    } = req.body;

    if (!org.aiSettings) org.aiSettings = {};

    // If attempting to mark AI as configured / complete, enforce strict business validations
    if (isAiConfigured === true) {
      // 1. Mandatory Gemini API Key (STRICT: NO GLOBAL FALLBACK)
      const existingDecryptedKey = decryptApiKey(org.aiSettings?.geminiApiKey);
      const targetKey =
        geminiApiKey !== undefined ? geminiApiKey.trim() : existingDecryptedKey;

      if (!targetKey) {
        return res.status(400).json({
          success: false,
          message:
            "A valid Google Gemini API Key is mandatory before activating your AI sales assistant.",
        });
      }

      // 2. Mandatory Services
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

    if (geminiApiKey !== undefined) {
      const trimmed = geminiApiKey.trim();
      // Only update if not the masked placeholder
      if (!trimmed.includes("...") && trimmed !== "********") {
        org.aiSettings.geminiApiKey = trimmed ? encryptApiKey(trimmed) : "";
        invalidateVectorStoreForOrg(org);
      }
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
    if (qdrantCollection !== undefined)
      org.aiSettings.qdrantCollection = qdrantCollection.trim();
    if (dailyQuotaLimit !== undefined) {
      // Daily quota is fixed at 500 for organizations
      checkAndResetDailyAiUsage(org);
      org.aiSettings.dailyAiUsage.dailyQuotaLimit = 500;
      org.markModified("aiSettings");
    }
    if (quotaSplit && typeof quotaSplit === "object") {
      checkAndResetDailyAiUsage(org);
      const calls = Math.max(0, parseInt(quotaSplit.calls, 10) || 0);
      const whatsappAi = Math.max(0, parseInt(quotaSplit.whatsappAi, 10) || 0);
      const isBiActive = isAddonActive(org, "biAnalyst");

      if (!isBiActive && quotaSplit.biAnalyst && parseInt(quotaSplit.biAnalyst, 10) > 0) {
        return res.status(400).json({
          success: false,
          message:
            "Cannot allocate quota to BI Analyst because the BI Analyst add-on is not active for this organization.",
        });
      }

      const biAnalyst = isBiActive ? Math.max(0, parseInt(quotaSplit.biAnalyst, 10) || 0) : 0;
      const totalAllocated = calls + whatsappAi + biAnalyst;

      if (totalAllocated > 500) {
        return res.status(400).json({
          success: false,
          message: `The sum of split allocations (${totalAllocated}) cannot exceed the fixed daily limit of 500 conversations.`,
        });
      }

      org.aiSettings.dailyAiUsage.quotaSplit = {
        calls,
        whatsappAi,
        biAnalyst,
      };
      org.markModified("aiSettings");
    }
    if (welcomeMessageTemplate !== undefined) {
      org.aiSettings.welcomeMessageTemplate =
        typeof welcomeMessageTemplate === "string"
          ? welcomeMessageTemplate.trim()
          : "";
    }
    if (welcomeMessageFallbackService !== undefined) {
      org.aiSettings.welcomeMessageFallbackService =
        typeof welcomeMessageFallbackService === "string"
          ? welcomeMessageFallbackService.trim()
          : "";
    }
    if (missedCallMessageEnabled !== undefined) {
      org.aiSettings.missedCallMessageEnabled = Boolean(missedCallMessageEnabled);
    }
    if (missedCallMessageTemplate !== undefined) {
      org.aiSettings.missedCallMessageTemplate =
        typeof missedCallMessageTemplate === "string"
          ? missedCallMessageTemplate.trim()
          : "";
    }
    if (missedCallDifferentNumberTemplate !== undefined) {
      org.aiSettings.missedCallDifferentNumberTemplate =
        typeof missedCallDifferentNumberTemplate === "string"
          ? missedCallDifferentNumberTemplate.trim()
          : "";
    }
    if (serviceImagesAutoSendEnabled !== undefined) {
      org.aiSettings.serviceImagesAutoSendEnabled = Boolean(serviceImagesAutoSendEnabled);
    }

    await org.save();

    // Cross-sync welcome message settings to tenant database SystemSettings
    if (
      org.tenantDbName &&
      (welcomeMessageTemplate !== undefined ||
        welcomeMessageFallbackService !== undefined ||
        missedCallMessageEnabled !== undefined ||
        missedCallMessageTemplate !== undefined ||
        missedCallDifferentNumberTemplate !== undefined)
    ) {
      try {
        const tenantModels = getTenantModels(org.tenantDbName);
        if (tenantModels?.SystemSettings) {
          let tenantSettings = await tenantModels.SystemSettings.findOne();
          if (!tenantSettings) {
            tenantSettings = new tenantModels.SystemSettings();
          }
          if (welcomeMessageTemplate !== undefined) {
            tenantSettings.welcomeMessageTemplate =
              typeof welcomeMessageTemplate === "string"
                ? welcomeMessageTemplate.trim()
                : "";
          }
          if (welcomeMessageFallbackService !== undefined) {
            tenantSettings.welcomeMessageFallbackService =
              typeof welcomeMessageFallbackService === "string"
                ? welcomeMessageFallbackService.trim()
                : "";
          }
          if (missedCallMessageEnabled !== undefined) {
            tenantSettings.missedCallMessageEnabled = Boolean(missedCallMessageEnabled);
          }
          if (missedCallMessageTemplate !== undefined) {
            tenantSettings.missedCallMessageTemplate =
              typeof missedCallMessageTemplate === "string"
                ? missedCallMessageTemplate.trim()
                : "";
          }
          if (missedCallDifferentNumberTemplate !== undefined) {
            tenantSettings.missedCallDifferentNumberTemplate =
              typeof missedCallDifferentNumberTemplate === "string"
                ? missedCallDifferentNumberTemplate.trim()
                : "";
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
    responseSettings.geminiApiKey = decryptApiKey(org.aiSettings.geminiApiKey);
    responseSettings.isGeminiKeyConfigured = Boolean(responseSettings.geminiApiKey);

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

// @desc    Validate a Google Gemini API Key live
// @route   POST /api/organizations/my-org/validate-gemini-key
// @access  Protected (Org Owner / Manager)
export const validateGeminiApiKey = async (req, res) => {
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
    let targetKey = req.body?.apiKey ? req.body.apiKey.trim() : null;

    if (!targetKey && orgId) {
      const { Organization } = getMasterModels();
      const org = await Organization.findById(orgId);
      if (org?.aiSettings?.geminiApiKey) {
        targetKey = decryptApiKey(org.aiSettings.geminiApiKey);
      }
    }

    if (!targetKey) {
      return res.status(400).json({
        success: false,
        message: "Please enter a Google Gemini API Key to test.",
      });
    }

    const genAI = new GoogleGenerativeAI(targetKey);
    const candidateModels = [
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
      "gemini-2.5-flash",
    ];

    let validated = false;
    let lastError = null;

    for (const modelName of candidateModels) {
      try {
        const model = genAI.getGenerativeModel({ model: modelName });
        await model.countTokens("SalesBuster health check");
        validated = true;
        break;
      } catch (err) {
        lastError = err;
        const errMsg = err.message?.toLowerCase() || "";
        if (
          errMsg.includes("api key not valid") ||
          errMsg.includes("api_key_invalid") ||
          errMsg.includes("unauthenticated")
        ) {
          throw err;
        }
      }
    }

    if (!validated && lastError) {
      throw lastError;
    }

    res.status(200).json({
      success: true,
      message: "Google Gemini API Key is valid and active!",
    });
  } catch (error) {
    console.error("[Validate Gemini Key] Error:", error.message);
    const msg =
      error.message?.toLowerCase().includes("api key not valid") ||
      error.message?.includes("API_KEY_INVALID")
        ? "Invalid Google Gemini API Key. Please verify your key in Google AI Studio."
        : error.message || "Failed to validate Gemini API Key.";
    res.status(400).json({
      success: false,
      message: msg,
    });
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
      geminiApiKey: decryptApiKey(aiSettings.geminiApiKey || ""),
      isGeminiKeyConfigured: Boolean(decryptApiKey(aiSettings.geminiApiKey || "")),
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
      welcomeMessageTemplate: aiSettings.welcomeMessageTemplate || "",
      welcomeMessageFallbackService: aiSettings.welcomeMessageFallbackService || "",
      missedCallMessageEnabled:
        aiSettings.missedCallMessageEnabled !== undefined
          ? aiSettings.missedCallMessageEnabled
          : true,
      missedCallMessageTemplate: aiSettings.missedCallMessageTemplate || "",
      missedCallDifferentNumberTemplate:
        aiSettings.missedCallDifferentNumberTemplate || "",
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
      geminiApiKey,
      dailyQuotaLimit,
      welcomeMessageTemplate,
      welcomeMessageFallbackService,
      missedCallMessageEnabled,
      missedCallMessageTemplate,
      missedCallDifferentNumberTemplate,
      serviceImagesAutoSendEnabled,
    } = req.body;

    if (!org.aiSettings) org.aiSettings = {};

    if (geminiApiKey !== undefined) {
      const trimmed = geminiApiKey.trim();
      org.aiSettings.geminiApiKey = trimmed ? encryptApiKey(trimmed) : "";
      invalidateVectorStoreForOrg(org);
    }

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
    if (qdrantCollection !== undefined)
      org.aiSettings.qdrantCollection = qdrantCollection.trim();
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
    if (welcomeMessageTemplate !== undefined) {
      org.aiSettings.welcomeMessageTemplate =
        typeof welcomeMessageTemplate === "string"
          ? welcomeMessageTemplate.trim()
          : "";
    }
    if (welcomeMessageFallbackService !== undefined) {
      org.aiSettings.welcomeMessageFallbackService =
        typeof welcomeMessageFallbackService === "string"
          ? welcomeMessageFallbackService.trim()
          : "";
    }
    if (missedCallMessageEnabled !== undefined) {
      org.aiSettings.missedCallMessageEnabled = Boolean(missedCallMessageEnabled);
    }
    if (missedCallMessageTemplate !== undefined) {
      org.aiSettings.missedCallMessageTemplate =
        typeof missedCallMessageTemplate === "string"
          ? missedCallMessageTemplate.trim()
          : "";
    }
    if (missedCallDifferentNumberTemplate !== undefined) {
      org.aiSettings.missedCallDifferentNumberTemplate =
        typeof missedCallDifferentNumberTemplate === "string"
          ? missedCallDifferentNumberTemplate.trim()
          : "";
    }
    if (serviceImagesAutoSendEnabled !== undefined) {
      org.aiSettings.serviceImagesAutoSendEnabled = Boolean(serviceImagesAutoSendEnabled);
    }

    await org.save();

    // Cross-sync welcome message settings to tenant database SystemSettings
    if (
      org.tenantDbName &&
      (welcomeMessageTemplate !== undefined ||
        welcomeMessageFallbackService !== undefined ||
        missedCallMessageEnabled !== undefined ||
        missedCallMessageTemplate !== undefined ||
        missedCallDifferentNumberTemplate !== undefined)
    ) {
      try {
        const tenantModels = getTenantModels(org.tenantDbName);
        if (tenantModels?.SystemSettings) {
          let tenantSettings = await tenantModels.SystemSettings.findOne();
          if (!tenantSettings) {
            tenantSettings = new tenantModels.SystemSettings();
          }
          if (welcomeMessageTemplate !== undefined) {
            tenantSettings.welcomeMessageTemplate =
              typeof welcomeMessageTemplate === "string"
                ? welcomeMessageTemplate.trim()
                : "";
          }
          if (welcomeMessageFallbackService !== undefined) {
            tenantSettings.welcomeMessageFallbackService =
              typeof welcomeMessageFallbackService === "string"
                ? welcomeMessageFallbackService.trim()
                : "";
          }
          if (missedCallMessageEnabled !== undefined) {
            tenantSettings.missedCallMessageEnabled = Boolean(missedCallMessageEnabled);
          }
          if (missedCallMessageTemplate !== undefined) {
            tenantSettings.missedCallMessageTemplate =
              typeof missedCallMessageTemplate === "string"
                ? missedCallMessageTemplate.trim()
                : "";
          }
          if (missedCallDifferentNumberTemplate !== undefined) {
            tenantSettings.missedCallDifferentNumberTemplate =
              typeof missedCallDifferentNumberTemplate === "string"
                ? missedCallDifferentNumberTemplate.trim()
                : "";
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

/**
 * @desc    Update organization daily conversation quota split (Calls, BI Analyst, WhatsApp AI)
 * @route   PUT /api/organizations/my-org/quota-split
 * @access  Sales Manager / Owner / Super Admin
 */
export const updateQuotaSplit = async (req, res) => {
  try {
    const orgId = req.user?.organizationId;
    if (!orgId) {
      return res.status(400).json({
        success: false,
        message: "Organization ID is required",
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

    const { calls, whatsappAi, biAnalyst } = req.body || {};

    const parsedCalls = Math.max(0, parseInt(calls, 10) || 0);
    const parsedWhatsApp = Math.max(0, parseInt(whatsappAi, 10) || 0);
    const isBiActive = isAddonActive(org, "biAnalyst");

    if (!isBiActive && biAnalyst && parseInt(biAnalyst, 10) > 0) {
      return res.status(400).json({
        success: false,
        message:
          "Cannot allocate quota to BI Analyst because the BI Analyst add-on is not active for this organization.",
      });
    }

    const parsedBI = isBiActive ? Math.max(0, parseInt(biAnalyst, 10) || 0) : 0;
    const totalAllocated = parsedCalls + parsedWhatsApp + parsedBI;

    if (totalAllocated > 500) {
      return res.status(400).json({
        success: false,
        message: `Total allocated quota (${totalAllocated}) cannot exceed the daily limit of 500 conversations.`,
      });
    }

    checkAndResetDailyAiUsage(org);
    org.aiSettings.dailyAiUsage.dailyQuotaLimit = 500;
    org.aiSettings.dailyAiUsage.quotaSplit = {
      calls: parsedCalls,
      whatsappAi: parsedWhatsApp,
      biAnalyst: parsedBI,
    };

    org.markModified("aiSettings");
    await org.save();

    // Real-time broadcast
    try {
      const io = getIO();
      if (io) {
        io.to(`org_${org._id}`).emit("daily_ai_usage_updated", {
          orgId: org._id.toString(),
          dailyAiUsage: org.aiSettings.dailyAiUsage,
        });
      }
    } catch (e) {
      // non-blocking
    }

    return res.status(200).json({
      success: true,
      message: "Daily conversation quota split updated successfully",
      data: {
        dailyAiUsage: org.aiSettings.dailyAiUsage,
        quotaSplit: org.aiSettings.dailyAiUsage.quotaSplit,
      },
    });
  } catch (error) {
    console.error("Error updating quota split:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to update quota split",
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
        cloudTelephony: Boolean(addons.cloudTelephony ?? org.addons?.cloudTelephony),
        ivrSystem: Boolean(addons.ivrSystem ?? org.addons?.ivrSystem),
      };
      for (const [key, addonId] of [
        ["whatsappCampaigns", "whatsapp_campaigns"],
        ["biAnalyst", "bi_analyst"],
        ["targetIntelligence", "target_intelligence"],
        ["marketingRoi", "marketing_roi"],
        ["cloudTelephony", "cloud_telephony"],
        ["ivrSystem", "ivr_system"],
      ]) {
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
          loginUrl: process.env.FRONTEND_URL || "https://crm.salesbuster.ai/login",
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
        loginUrl: process.env.FRONTEND_URL || "https://crm.salesbuster.ai/login",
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
      InstagramAccount,
      MarketingCampaign,
      CashfreeOrder,
      ApiActivityLog,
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

    // 1. Drop isolated tenant database if present
    if (tenantDbName) {
      try {
        const tenantConn = mongoose.connection.useDb(tenantDbName);
        await tenantConn.dropDatabase();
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
      InstagramAccount?.deleteMany({ organizationId: org._id }),
      MarketingCampaign?.deleteMany({ organizationId: org._id }),
      CashfreeOrder?.deleteMany({ organizationId: org._id }),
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
// LEAD WORKFLOW & AUTOMATION SETTINGS APIS
// ==========================================

// @desc    Get current organization's Lead Workflow Settings
// @route   GET /api/organizations/my-org/workflow-settings
// @access  Protected
export const getMyWorkflowSettings = async (req, res) => {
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
    res.status(200).json({
      success: true,
      data: org.workflowSettings || {},
    });
  } catch (error) {
    console.error("Error in getMyWorkflowSettings:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to fetch workflow settings",
    });
  }
};

// @desc    Update current organization's Lead Workflow Settings
// @route   PUT /api/organizations/my-org/workflow-settings
// @access  Protected (Org Owner / Manager)
export const updateMyWorkflowSettings = async (req, res) => {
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

    if (!org.workflowSettings) {
      org.workflowSettings = {};
    }

    const allowedFields = [
      "leadAttendanceSlaHours",
      "enableAutoAttendanceEscalation",
      "retriggerAutoMsgOnBreach",
      "callerReminderMinutesBefore",
      "clientReminderMinutesBefore",
      "callerOverdueThresholdMinutes",
      "notRespondingMaxFollowups",
      "notRespondingWindowDays",
      "notRespondingIntervalDays",
      "notRespondingFallbackFolder",
      "futureLeadsDripIntervalDays",
      "futureLeadsMaxDrips",
      "collabNotificationPhone",
      "jobNotificationPhone",
      "dndKeywords",
      "reactivationKeywords",
    ];

    allowedFields.forEach((field) => {
      if (req.body[field] !== undefined) {
        org.workflowSettings[field] = req.body[field];
      }
    });

    await org.save();

    const io = getIO();
    if (io) {
      io.to(`org_${org._id}`).emit("workflow_settings_updated", org.workflowSettings);
      io.to(`org_${org._id}`).emit("organization_updated", org.toJSON());
    }

    res.status(200).json({
      success: true,
      message: "Lead workflow settings updated successfully.",
      data: org.workflowSettings,
    });
  } catch (error) {
    console.error("Error in updateMyWorkflowSettings:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to update workflow settings",
    });
  }
};
