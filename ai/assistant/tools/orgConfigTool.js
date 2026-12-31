import { tool } from "@langchain/core/tools";
import { z } from "zod";

/**
 * Creates Organization Configuration & Integrations tool bound to authenticated tenant context
 */
export const createOrgConfigTool = ({ organization, tenantModels }) => {
  return tool(
    async () => {
      try {
        if (!organization) {
          return JSON.stringify({ error: "Organization context not available" });
        }

        const { WhatsAppSession: SessionModel } = tenantModels;

        // 1. WhatsApp Cloud API Status
        const cloud = organization.whatsappCloudSettings || {};
        const isCloudConfigured = Boolean(cloud.isConfigured);
        const cloudDetails = isCloudConfigured
          ? {
              status: "Connected",
              type: "Meta WhatsApp Cloud API (Official)",
              displayPhoneNumber: cloud.displayPhoneNumber || "Configured",
              verifiedName: cloud.verifiedName || organization.name,
              qualityRating: cloud.qualityRating || "UNKNOWN",
              messagingLimitTier: cloud.messagingLimitTier || "TIER_1K",
            }
          : { status: "Not Connected" };

        // 2. WhatsApp Connections (Meta Cloud API & Coexistence)
        let activeAccountsCount = 0;
        let activeNumbers = [];
        try {
          const WAAccount = (await import("../../../models/WhatsAppAccount.js")).default;
          const accounts = await WAAccount.find({
            organizationId: organization._id,
            status: { $in: ["connected", "syncing"] },
          }).select("displayPhone businessName status").lean();
          activeAccountsCount = accounts.length;
          activeNumbers = accounts.map((a) => a.displayPhone || "Connected");
        } catch (e) {}

        // 3. AI / Gemini Integration
        const ai = organization.aiSettings || {};
        const isAiConfigured = Boolean(ai.isAiConfigured);
        const knowledgeDocsCount = Array.isArray(ai.knowledgeDocs) ? ai.knowledgeDocs.length : 0;
        const catalogServicesCount = Array.isArray(ai.services) ? ai.services.length : 0;

        // 4. Subscription & Workspace
        const subscriptionPlan = organization.subscriptionPlan || "monthly";
        const totalSeats = organization.seats || 1;
        const expiryDateIST = organization.subscriptionEndDate
          ? new Date(organization.subscriptionEndDate).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })
          : "N/A";
        const orgStatus = organization.status || "active";

        // 5. Lead Customization Summary (Statuses, Pipelines, Services, Custom Fields)
        let customization = {
          leadStatusesCount: 0,
          customStatuses: [],
          pipelinesCount: 0,
          configuredServicesCount: 0,
          customFieldsCount: 0,
        };
        try {
          if (tenantModels?.CrmLeadStatus) {
            const st = await tenantModels.CrmLeadStatus.find({ organizationId: organization._id, isActive: true })
              .select("key label category")
              .lean();
            customization.leadStatusesCount = st.length;
            customization.customStatuses = st.map((s) => `${s.label} (${s.category})`);
          }
          if (tenantModels?.CrmPipeline) {
            customization.pipelinesCount = await tenantModels.CrmPipeline.countDocuments({ organizationId: organization._id, isActive: true });
          }
          if (tenantModels?.CrmServiceConfig) {
            customization.configuredServicesCount = await tenantModels.CrmServiceConfig.countDocuments({ organizationId: organization._id, isActive: true });
          }
          if (tenantModels?.CrmFieldDefinition) {
            customization.customFieldsCount = await tenantModels.CrmFieldDefinition.countDocuments({ organizationId: organization._id, objectKey: "leads", isCustom: true, isActive: true });
          }
        } catch {}

        return JSON.stringify({
          organizationName: organization.name,
          workspaceStatus: orgStatus,
          subscription: {
            plan: subscriptionPlan,
            seatsAllocated: totalSeats,
            subscriptionExpiresOnIST: expiryDateIST,
          },
          customization,
          integrations: {
            metaWhatsAppCloudAPI: cloudDetails,
            whatsappConnections: {
              activeConnectedLines: activeAccountsCount,
              lineLimit: organization.whatsappLineLimit || 1,
              connectedNumbers: activeNumbers,
            },
            googleGeminiAI: {
              status: isAiConfigured ? "Configured & Active" : "Not Configured",
              knowledgeBaseDocumentsIndexed: knowledgeDocsCount,
              catalogProductsServicesCount: catalogServicesCount,
              dailyQuotaLimit: ai.dailyAiUsage?.dailyQuotaLimit || 1500,
              usedTodayCalls: ai.dailyAiUsage?.totalApiCalls || 0,
            },
          },
        });
      } catch (error) {
        return JSON.stringify({ error: `Organization config query failed: ${error.message}` });
      }
    },
    {
      name: "get_org_integrations_and_config",
      description:
        "Returns active integrations (WhatsApp Cloud API, WhatsApp Web devices, Gemini AI, Knowledge Base docs) and subscription details for this organization. Answers: 'Which integrations are connected to our organization?' and 'What is our subscription status?'.",
      schema: z.object({}),
    }
  );
};
