import { fetchTemplates } from "./whatsappCloudService.js";
import { getMasterModels } from "./tenantManager.js";
import { getIO } from "../socket/socket.js";

/**
 * Extracts parameter count and variable names like {{1}}, {{2}} from template components.
 */
export const extractTemplateVariables = (components) => {
  let count = 0;
  const variableNames = [];

  if (!Array.isArray(components)) return { count, variableNames };

  for (const comp of components) {
    if (comp.text && typeof comp.text === "string") {
      const matches = comp.text.match(/\{\{(\d+)\}\}/g);
      if (matches) {
        matches.forEach((m) => {
          const num = m.replace(/\D/g, "");
          if (!variableNames.includes(num)) {
            variableNames.push(num);
            count++;
          }
        });
      }
    }
  }

  return {
    count,
    variableNames: variableNames.sort((a, b) => Number(a) - Number(b)),
  };
};

/**
 * Resolves the currently active WABA ID from an organization or WAAccount record.
 */
export const resolveActiveWabaId = (org = null, waAccount = null) => {
  if (waAccount?.wabaId) return String(waAccount.wabaId).trim();
  const cloud = org?.whatsappCloudSettings;
  if (cloud?.isConfigured && cloud?.wabaId) {
    return String(cloud.wabaId).trim();
  }
  return "";
};

/**
 * Synchronizes message templates from Meta for a specific WABA and reconciles removed ones.
 * - Upserts all templates returned by Meta keyed by { wabaId, name, language } with isActive: true.
 * - Marks templates belonging to this wabaId that are no longer returned by Meta as isActive: false.
 * - Templates belonging to other wabaIds are left archived/scoped under their own wabaId.
 */
export const syncTemplatesForWaba = async ({
  organizationId,
  wabaId,
  accessToken,
  tenantModels,
  emitSocket = true,
}) => {
  const cleanWabaId = String(wabaId || "").trim();
  if (!cleanWabaId || !accessToken) {
    throw new Error("wabaId and accessToken are required to sync templates.");
  }

  const WhatsAppTemplate = tenantModels?.WhatsAppTemplate;
  if (!WhatsAppTemplate) {
    throw new Error("WhatsAppTemplate tenant model is required to sync templates.");
  }

  const metaTemplates = await fetchTemplates(cleanWabaId, accessToken);
  const now = new Date();
  const syncedTemplates = [];
  const activeKeys = new Set();

  for (const mt of metaTemplates) {
    const language = mt.language || "en_US";
    const { count, variableNames } = extractTemplateVariables(mt.components);

    const templateData = {
      wabaId: cleanWabaId,
      metaTemplateId: mt.id,
      name: mt.name,
      language,
      category: mt.category || "UTILITY",
      status: mt.status || "APPROVED",
      isActive: true,
      components: mt.components || [],
      variableCount: count,
      variableNames,
      lastSyncedAt: now,
    };

    const doc = await WhatsAppTemplate.findOneAndUpdate(
      { wabaId: cleanWabaId, name: mt.name, language },
      { $set: templateData },
      { upsert: true, returnDocument: "after" }
    );
    syncedTemplates.push(doc);
    activeKeys.add(`${mt.name}::${language}`);
  }

  // Reconcile: mark any template for this WABA that Meta no longer returned as inactive
  const existingForWaba = await WhatsAppTemplate.find({
    wabaId: cleanWabaId,
    isActive: true,
  })
    .select("_id name language")
    .lean();

  const deactivatedIds = existingForWaba
    .filter((doc) => !activeKeys.has(`${doc.name}::${doc.language || "en_US"}`))
    .map((doc) => doc._id);

  let deactivatedCount = 0;
  if (deactivatedIds.length > 0) {
    const updateRes = await WhatsAppTemplate.updateMany(
      { _id: { $in: deactivatedIds } },
      { $set: { isActive: false, lastSyncedAt: now } }
    );
    deactivatedCount = updateRes?.modifiedCount ?? deactivatedIds.length;
  }

  // Update lastSyncedAt on Organization if available
  if (organizationId) {
    try {
      const { Organization } = getMasterModels();
      if (Organization) {
        await Organization.findByIdAndUpdate(organizationId, {
          $set: { "whatsappCloudSettings.lastSyncedAt": now },
        });
      }
    } catch (orgErr) {
      console.warn(
        "[syncTemplatesForWaba] Could not update Organization.lastSyncedAt:",
        orgErr.message
      );
    }
  }

  // Notify connected clients for this org so the UI updates automatically
  if (emitSocket && organizationId) {
    try {
      const io = getIO();
      if (io) {
        io.to(`org_${organizationId}`).emit("whatsapp:templates_synced", {
          wabaId: cleanWabaId,
          count: syncedTemplates.length,
          deactivatedCount,
          syncedAt: now.toISOString(),
        });
      }
    } catch (_) {
      // Socket emission is best-effort
    }
  }

  return {
    wabaId: cleanWabaId,
    count: syncedTemplates.length,
    deactivatedCount,
    syncedTemplates,
  };
};

/**
 * Pauses Scheduled/Queued/Running campaigns whose template belongs to a different WABA.
 */
export const pauseCampaignsForWabaMismatch = async ({
  organizationId,
  activeWabaId,
  tenantModels,
}) => {
  const WhatsAppCampaign = tenantModels?.WhatsAppCampaign;
  const cleanWabaId = String(activeWabaId || "").trim();
  if (!WhatsAppCampaign || !cleanWabaId) {
    return { pausedCount: 0 };
  }

  const res = await WhatsAppCampaign.updateMany(
    {
      status: { $in: ["Scheduled", "Queued", "Running"] },
      wabaId: { $exists: true, $nin: ["", cleanWabaId] },
    },
    {
      $set: {
        status: "Paused",
      },
    }
  );

  const pausedCount = res?.modifiedCount ?? 0;
  if (pausedCount > 0) {
    console.log(
      `[WABASwitch] Paused ${pausedCount} campaign(s) for org ${organizationId} due to WABA mismatch (new WABA: ${cleanWabaId}).`
    );
  }
  return { pausedCount };
};
