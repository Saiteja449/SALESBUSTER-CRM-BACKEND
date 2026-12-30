import mongoose from "mongoose";
import crypto from "crypto";

// Import all base models
import User from "../models/User.js";
import Lead from "../models/Lead.js";
import Followup from "../models/Followup.js";
import Notification from "../models/Notification.js";
import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";
import AILimit from "../models/AILimit.js";
import AssignmentState from "../models/AssignmentState.js";
import TelecallerAnalytics from "../models/TelecallerAnalytics.js";
import SystemSettings from "../models/SystemSettings.js";
import WhatsAppAuthState from "../models/WhatsAppAuthState.js";
import WhatsAppTemplate from "../models/WhatsAppTemplate.js";
import WhatsAppCampaign from "../models/WhatsAppCampaign.js";
import WhatsAppCampaignRecipient from "../models/WhatsAppCampaignRecipient.js";
import WhatsAppOptOut from "../models/WhatsAppOptOut.js";
import AIAssistantChat from "../models/AIAssistantChat.js";
import Event from "../models/Event.js";
import EventContact from "../models/EventContact.js";
import ResolvedProspect from "../models/ResolvedProspect.js";
import TargetSearch from "../models/TargetSearch.js";
import TargetCompany from "../models/TargetCompany.js";
import TargetContact from "../models/TargetContact.js";
import TargetList from "../models/TargetList.js";
import ProviderUsage from "../models/ProviderUsage.js";
import CallRecord from "../models/CallRecord.js";
import SalesCoachSession from "../models/SalesCoachSession.js";
import SalesCoachAssignment from "../models/SalesCoachAssignment.js";
import SalesCoachInsight from "../models/SalesCoachInsight.js";
import SalesCoachMaterial from "../models/SalesCoachMaterial.js";
import SalesCoachMaterialChunk from "../models/SalesCoachMaterialChunk.js";
import Organization, { organizationSchema } from "../models/Organization.js";
import AuthUser, { authUserSchema } from "../models/AuthUser.js";
import AppRelease, { appReleaseSchema } from "../models/AppRelease.js";
import WAAccount, { waAccountSchema } from "../models/WhatsAppAccount.js";
import WAContact, { waContactSchema } from "../models/WhatsAppContact.js";
import WAWebhookEvent, { waWebhookEventSchema } from "../models/WhatsAppWebhookEvent.js";
import ShowcaseService, { showcaseServiceSchema } from "../models/ShowcaseService.js";
import ShortUrl, { shortUrlSchema } from "../models/ShortUrl.js";
import AppGuideVideo, { appGuideVideoSchema } from "../models/AppGuideVideo.js";
import InstagramAccount, { instagramAccountSchema } from "../models/InstagramAccount.js";
import InstagramContact, { instagramContactSchema } from "../models/InstagramContact.js";
import InstagramAutomationRule, { instagramAutomationRuleSchema } from "../models/InstagramAutomationRule.js";
import InstagramMessage, { instagramMessageSchema } from "../models/InstagramMessage.js";
import MarketingCampaign, { marketingCampaignSchema } from "../models/MarketingCampaign.js";
import CashfreeOrder, { cashfreeOrderSchema } from "../models/CashfreeOrder.js";
import CashfreeWebhookEvent, { cashfreeWebhookEventSchema } from "../models/CashfreeWebhookEvent.js";
import ApiActivityLog, { apiActivityLogSchema } from "../models/ApiActivityLog.js";
import UserSession, { userSessionSchema } from "../models/UserSession.js";
import WalletTransaction, { walletTransactionSchema } from "../models/WalletTransaction.js";
import { crmObjectSchema } from "../models/customFields/CrmObject.js";
import { crmFieldGroupSchema } from "../models/customFields/CrmFieldGroup.js";
import { crmFieldDefinitionSchema } from "../models/customFields/CrmFieldDefinition.js";
import { crmFieldOptionSchema } from "../models/customFields/CrmFieldOption.js";
import { crmFieldValueSchema } from "../models/customFields/CrmFieldValue.js";
import { crmFieldPermissionSchema } from "../models/customFields/CrmFieldPermission.js";
import { crmFieldConditionSchema } from "../models/customFields/CrmFieldCondition.js";
import { crmFieldHistorySchema } from "../models/customFields/CrmFieldHistory.js";
import { crmFormLayoutSchema } from "../models/customFields/CrmFormLayout.js";
import { crmCustomObjectRecordSchema } from "../models/customFields/CrmCustomObjectRecord.js";
import { crmObjectAssociationSchema } from "../models/customFields/CrmObjectAssociation.js";
import { crmTemplateInstallationSchema } from "../models/customFields/CrmTemplateInstallation.js";
import { crmPropertyMappingSchema } from "../models/customFields/CrmPropertyMapping.js";
import { crmSavedViewSchema } from "../models/customFields/CrmSavedView.js";
import { crmPipelineSchema } from "../models/orgCustomization/CrmPipeline.js";
import { crmLeadStatusSchema } from "../models/orgCustomization/CrmLeadStatus.js";
import { crmServiceConfigSchema } from "../models/orgCustomization/CrmServiceConfig.js";
import { crmLeadActivitySchema } from "../models/orgCustomization/CrmLeadActivity.js";
import { crmAutomationRuleSchema } from "../models/orgCustomization/CrmAutomationRule.js";
import { crmCoachAndCallConfigSchema } from "../models/orgCustomization/CrmCoachAndCallConfig.js";
import { crmDashboardLayoutSchema } from "../models/orgCustomization/CrmDashboardLayout.js";

let _masterModelsOverride = null;
let _tenantModelsOverride = null;
const _tenantModelsCache = new Map();

export const setMasterModelsMock = (mockFn) => {
  _masterModelsOverride = mockFn;
};

export const setTenantModelsMock = (mockFn) => {
  _tenantModelsOverride = mockFn;
  _tenantModelsCache.clear();
};

export const clearTenantModelsCache = (tenantDbName) => {
  if (tenantDbName) {
    _tenantModelsCache.delete(tenantDbName);
  }
};

/**
 * Gets master database connection and models
 */
export const getMasterModels = () => {
  if (typeof _masterModelsOverride === "function") {
    return _masterModelsOverride();
  }
  const masterDbName = process.env.MASTER_DB_NAME;
  const masterDb = mongoose.connection.useDb(masterDbName);

  const MasterOrg =
    masterDb.models.Organization ||
    masterDb.model("Organization", organizationSchema);
  const MasterAuthUser =
    masterDb.models.AuthUser || masterDb.model("AuthUser", authUserSchema);
  const MasterAppRelease =
    masterDb.models.AppRelease ||
    masterDb.model("AppRelease", appReleaseSchema);
  const MasterWAAccount =
    masterDb.models.WAAccount ||
    masterDb.model("WAAccount", waAccountSchema);
  const MasterWAWebhookEvent =
    masterDb.models.WAWebhookEvent ||
    masterDb.model("WAWebhookEvent", waWebhookEventSchema);
  const MasterShowcaseService =
    masterDb.models.ShowcaseService ||
    masterDb.model("ShowcaseService", showcaseServiceSchema);
  const MasterShortUrl =
    masterDb.models.ShortUrl ||
    masterDb.model("ShortUrl", shortUrlSchema);
  const MasterAppGuideVideo =
    masterDb.models.AppGuideVideo ||
    masterDb.model("AppGuideVideo", appGuideVideoSchema);
  const MasterInstagramAccount =
    masterDb.models.InstagramAccount ||
    masterDb.model("InstagramAccount", instagramAccountSchema);

  return {
    Organization: MasterOrg,
    AuthUser: MasterAuthUser,
    AppRelease: MasterAppRelease,
    WAAccount: MasterWAAccount,
    WAWebhookEvent: MasterWAWebhookEvent,
    ShowcaseService: MasterShowcaseService,
    ShortUrl: MasterShortUrl,
    AppGuideVideo: MasterAppGuideVideo,
    InstagramAccount: MasterInstagramAccount,
    MarketingCampaign:
      masterDb.models.MarketingCampaign ||
      masterDb.model("MarketingCampaign", marketingCampaignSchema),
    CashfreeOrder:
      masterDb.models.CashfreeOrder ||
      masterDb.model("CashfreeOrder", cashfreeOrderSchema),
    SystemSettings:
      masterDb.models.SystemSettings ||
      masterDb.model("SystemSettings", SystemSettings.schema),
    CashfreeWebhookEvent:
      masterDb.models.CashfreeWebhookEvent ||
      masterDb.model("CashfreeWebhookEvent", cashfreeWebhookEventSchema),
    ApiActivityLog:
      masterDb.models.ApiActivityLog ||
      masterDb.model("ApiActivityLog", apiActivityLogSchema),
    UserSession:
      masterDb.models.UserSession ||
      masterDb.model("UserSession", userSessionSchema),
    WalletTransaction:
      masterDb.models.WalletTransaction ||
      masterDb.model("WalletTransaction", walletTransactionSchema),
    masterDb,
  };
};

/**
 * Gets isolated tenant database connection
 */
export const getTenantConnection = (tenantDbName) => {
  if (!tenantDbName) {
    return mongoose.connection;
  }
  return mongoose.connection.useDb(tenantDbName, { useCache: true });
};

/**
 * Registers and returns all models scoped to the specified tenant database
 */
export const getTenantModels = (tenantDbName) => {
  if (typeof _tenantModelsOverride === "function") {
    return _tenantModelsOverride(tenantDbName);
  }
  const effectiveDbName = tenantDbName || process.env.MASTER_DB_NAME;
  if (_tenantModelsCache.has(effectiveDbName)) {
    return _tenantModelsCache.get(effectiveDbName);
  }
  const db = getTenantConnection(effectiveDbName);

  const models = {
    User: db.models.User || db.model("User", User.schema),
    Lead: db.models.Lead || db.model("Lead", Lead.schema),
    Followup: db.models.Followup || db.model("Followup", Followup.schema),
    Notification:
      db.models.Notification || db.model("Notification", Notification.schema),
    Conversation:
      db.models.Conversation || db.model("Conversation", Conversation.schema),
    Message: db.models.Message || db.model("Message", Message.schema),
    AILimit: db.models.AILimit || db.model("AILimit", AILimit.schema),
    AssignmentState:
      db.models.AssignmentState ||
      db.model("AssignmentState", AssignmentState.schema),
    TelecallerAnalytics:
      db.models.TelecallerAnalytics ||
      db.model("TelecallerAnalytics", TelecallerAnalytics.schema),
    SystemSettings:
      db.models.SystemSettings ||
      db.model("SystemSettings", SystemSettings.schema),
    WhatsAppAuthState:
      db.models.WhatsAppAuthState ||
      db.model("WhatsAppAuthState", WhatsAppAuthState.schema),
    WhatsAppTemplate:
      db.models.WhatsAppTemplate ||
      db.model("WhatsAppTemplate", WhatsAppTemplate.schema),
    WhatsAppCampaign:
      db.models.WhatsAppCampaign ||
      db.model("WhatsAppCampaign", WhatsAppCampaign.schema),
    WhatsAppCampaignRecipient:
      db.models.WhatsAppCampaignRecipient ||
      db.model("WhatsAppCampaignRecipient", WhatsAppCampaignRecipient.schema),
    WhatsAppOptOut:
      db.models.WhatsAppOptOut ||
      db.model("WhatsAppOptOut", WhatsAppOptOut.schema),
    AIAssistantChat:
      db.models.AIAssistantChat ||
      db.model("AIAssistantChat", AIAssistantChat.schema),
    WAAccount:
      db.models.WAAccount || db.model("WAAccount", waAccountSchema),
    WAContact:
      db.models.WAContact || db.model("WAContact", waContactSchema),
    WAWebhookEvent:
      db.models.WAWebhookEvent || db.model("WAWebhookEvent", waWebhookEventSchema),
    InstagramAccount:
      db.models.InstagramAccount ||
      db.model("InstagramAccount", instagramAccountSchema),
    InstagramContact:
      db.models.InstagramContact ||
      db.model("InstagramContact", instagramContactSchema),
    InstagramAutomationRule:
      db.models.InstagramAutomationRule ||
      db.model("InstagramAutomationRule", instagramAutomationRuleSchema),
    InstagramMessage:
      db.models.InstagramMessage ||
      db.model("InstagramMessage", instagramMessageSchema),
    Event:
      db.models.Event || db.model("Event", Event.schema),
    EventContact:
      db.models.EventContact ||
      db.model("EventContact", EventContact.schema),
    ResolvedProspect:
      db.models.ResolvedProspect ||
      db.model("ResolvedProspect", ResolvedProspect.schema),
    TargetSearch:
      db.models.TargetSearch ||
      db.model("TargetSearch", TargetSearch.schema),
    TargetCompany:
      db.models.TargetCompany ||
      db.model("TargetCompany", TargetCompany.schema),
    TargetContact:
      db.models.TargetContact ||
      db.model("TargetContact", TargetContact.schema),
    TargetList:
      db.models.TargetList ||
      db.model("TargetList", TargetList.schema),
    ProviderUsage:
      db.models.ProviderUsage ||
      db.model("ProviderUsage", ProviderUsage.schema),
    CallRecord:
      db.models.CallRecord ||
      db.model("CallRecord", CallRecord.schema),
    SalesCoachSession:
      db.models.SalesCoachSession ||
      db.model("SalesCoachSession", SalesCoachSession.schema),
    SalesCoachAssignment:
      db.models.SalesCoachAssignment ||
      db.model("SalesCoachAssignment", SalesCoachAssignment.schema),
    SalesCoachInsight:
      db.models.SalesCoachInsight ||
      db.model("SalesCoachInsight", SalesCoachInsight.schema),
    SalesCoachMaterial:
      db.models.SalesCoachMaterial ||
      db.model("SalesCoachMaterial", SalesCoachMaterial.schema),
    SalesCoachMaterialChunk:
      db.models.SalesCoachMaterialChunk ||
      db.model("SalesCoachMaterialChunk", SalesCoachMaterialChunk.schema),
    MarketingCampaign:
      db.models.MarketingCampaign ||
      db.model("MarketingCampaign", marketingCampaignSchema),
    CashfreeOrder:
      db.models.CashfreeOrder ||
      db.model("CashfreeOrder", cashfreeOrderSchema),
    CashfreeWebhookEvent:
      db.models.CashfreeWebhookEvent ||
      db.model("CashfreeWebhookEvent", cashfreeWebhookEventSchema),
    CrmObject:
      db.models.CrmObject || db.model("CrmObject", crmObjectSchema),
    CrmFieldGroup:
      db.models.CrmFieldGroup || db.model("CrmFieldGroup", crmFieldGroupSchema),
    CrmFieldDefinition:
      db.models.CrmFieldDefinition || db.model("CrmFieldDefinition", crmFieldDefinitionSchema),
    CrmFieldOption:
      db.models.CrmFieldOption || db.model("CrmFieldOption", crmFieldOptionSchema),
    CrmFieldValue:
      db.models.CrmFieldValue || db.model("CrmFieldValue", crmFieldValueSchema),
    CrmFieldPermission:
      db.models.CrmFieldPermission || db.model("CrmFieldPermission", crmFieldPermissionSchema),
    CrmFieldCondition:
      db.models.CrmFieldCondition || db.model("CrmFieldCondition", crmFieldConditionSchema),
    CrmFieldHistory:
      db.models.CrmFieldHistory || db.model("CrmFieldHistory", crmFieldHistorySchema),
    CrmFormLayout:
      db.models.CrmFormLayout || db.model("CrmFormLayout", crmFormLayoutSchema),
    CrmCustomObjectRecord:
      db.models.CrmCustomObjectRecord || db.model("CrmCustomObjectRecord", crmCustomObjectRecordSchema),
    CrmObjectAssociation:
      db.models.CrmObjectAssociation || db.model("CrmObjectAssociation", crmObjectAssociationSchema),
    CrmTemplateInstallation:
      db.models.CrmTemplateInstallation || db.model("CrmTemplateInstallation", crmTemplateInstallationSchema),
    CrmPropertyMapping:
      db.models.CrmPropertyMapping || db.model("CrmPropertyMapping", crmPropertyMappingSchema),
    CrmSavedView:
      db.models.CrmSavedView || db.model("CrmSavedView", crmSavedViewSchema),
    CrmPipeline:
      db.models.CrmPipeline || db.model("CrmPipeline", crmPipelineSchema),
    CrmLeadStatus:
      db.models.CrmLeadStatus || db.model("CrmLeadStatus", crmLeadStatusSchema),
    CrmServiceConfig:
      db.models.CrmServiceConfig || db.model("CrmServiceConfig", crmServiceConfigSchema),
    CrmLeadActivity:
      db.models.CrmLeadActivity || db.model("CrmLeadActivity", crmLeadActivitySchema),
    CrmAutomationRule:
      db.models.CrmAutomationRule || db.model("CrmAutomationRule", crmAutomationRuleSchema),
    CrmCoachAndCallConfig:
      db.models.CrmCoachAndCallConfig || db.model("CrmCoachAndCallConfig", crmCoachAndCallConfigSchema),
    CrmDashboardLayout:
      db.models.CrmDashboardLayout || db.model("CrmDashboardLayout", crmDashboardLayoutSchema),
    db,
  };
  _tenantModelsCache.set(effectiveDbName, models);
  return models;
};

/**
 * Generates a clean, unique MongoDB database name for a new tenant
 */
export const generateTenantDbName = (orgName) => {
  const slug = (orgName || "tenant")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 24)
    .replace(/^_|_$/g, "");

  const randomSuffix = crypto.randomBytes(3).toString("hex");
  return `sb_tenant_${slug}_${randomSuffix}`;
};

/**
 * Generates a secure random initial password for tenant owner onboarding
 */
export const generateSecurePassword = (orgName = "") => {
  const clean = orgName.replace(/[^a-zA-Z]/g, "").slice(0, 4) || "Sales";
  const capitalized =
    clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
  const randomChars = crypto.randomBytes(4).toString("hex");
  const specialChars = ["!", "@", "#", "$", "*"];
  const special = specialChars[Math.floor(Math.random() * specialChars.length)];
  return `${capitalized}#${randomChars}${special}`;
};
