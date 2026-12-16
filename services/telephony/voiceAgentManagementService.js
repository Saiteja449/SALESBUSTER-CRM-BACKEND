import { getMasterModels } from "../tenantManager.js";
import { toInternationalPhone } from "../../utils/phoneUtils.js";
import {
  SARVAM_SYSTEM_PROMPT,
  SARVAM_POST_CALL_PROMPT,
} from "../../configs/sarvamVoiceAgentSpec.js";

function createHttpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export async function listVoiceAgents(tenantModels) {
  const { VoiceAgent } = tenantModels;
  return VoiceAgent.find({}).sort({ isDefault: -1, createdAt: -1 }).lean();
}

export async function createVoiceAgent(tenantModels, organizationId, payload = {}) {
  const { VoiceAgent } = tenantModels;
  const name = String(payload.name || "").trim();
  if (!name) throw createHttpError("Agent name is required.", 400);

  const existingCount = await VoiceAgent.countDocuments({});
  const isDefault = payload.isDefault !== undefined ? Boolean(payload.isDefault) : existingCount === 0;

  if (isDefault) {
    await VoiceAgent.updateMany({}, { $set: { isDefault: false } });
  }

  const agentPhoneNumber = String(payload.agentPhoneNumber || "").trim();
  const agentPhoneNormalized = agentPhoneNumber ? toInternationalPhone(agentPhoneNumber) : "";
  const direction = payload.direction || "both";
  const status = payload.status || "active";

  if (agentPhoneNormalized && status === "active" && ["inbound", "both"].includes(direction)) {
    const conflict = await VoiceAgent.findOne({
      agentPhoneNormalized,
      status: "active",
      direction: { $in: ["inbound", "both"] },
    }).lean();
    if (conflict) {
      throw createHttpError(
        `Phone number ${agentPhoneNumber} is already connected to active inbound agent "${conflict.name}".`,
        409
      );
    }
  }

  const agent = await VoiceAgent.create({
    organizationId,
    name,
    persona: String(payload.persona || "Ananya").trim(),
    role: payload.role || "sales",
    direction,
    status,
    sarvamAppId: String(payload.sarvamAppId || "").trim(),
    sarvamAppVersion: Number(payload.sarvamAppVersion) || 1,
    connectionId: String(payload.connectionId || "").trim(),
    agentPhoneNumber,
    agentPhoneNormalized,
    defaultLanguage: String(payload.defaultLanguage || "English").trim(),
    languages: Array.isArray(payload.languages) && payload.languages.length
      ? payload.languages
      : ["English", "Telugu", "Hindi", "Tamil", "Kannada", "Malayalam"],
    speakingSpeed: Number(payload.speakingSpeed) || 1.0,
    llmTemperature: Number(payload.llmTemperature) || 0.3,
    systemPrompt: payload.systemPrompt !== undefined ? String(payload.systemPrompt) : SARVAM_SYSTEM_PROMPT,
    postCallPrompt: payload.postCallPrompt !== undefined ? String(payload.postCallPrompt) : SARVAM_POST_CALL_PROMPT,
    knowledgeBaseRef: String(payload.knowledgeBaseRef || "salesbuster_kb_2026-12-16").trim(),
    isDefault,
  });

  return agent.toObject ? agent.toObject() : agent;
}

export async function updateVoiceAgent(tenantModels, organizationId, agentId, payload = {}) {
  const { VoiceAgent } = tenantModels;
  const existing = await VoiceAgent.findById(agentId).lean();
  if (!existing) throw createHttpError("Voice agent not found.", 404);

  const updates = {};
  const fields = [
    "name", "persona", "role", "direction", "status",
    "sarvamAppId", "sarvamAppVersion", "connectionId", "agentPhoneNumber",
    "defaultLanguage", "languages", "speakingSpeed", "llmTemperature",
    "systemPrompt", "postCallPrompt", "knowledgeBaseRef", "isDefault",
  ];
  for (const f of fields) {
    if (payload[f] !== undefined) updates[f] = payload[f];
  }

  const nextPhone = updates.agentPhoneNumber !== undefined
    ? String(updates.agentPhoneNumber || "").trim()
    : existing.agentPhoneNumber;
  const nextNorm = nextPhone ? toInternationalPhone(nextPhone) : "";
  const nextDir = updates.direction || existing.direction;
  const nextStatus = updates.status || existing.status;

  if (nextNorm && nextStatus === "active" && ["inbound", "both"].includes(nextDir)) {
    const conflict = await VoiceAgent.findOne({
      _id: { $ne: existing._id },
      agentPhoneNormalized: nextNorm,
      status: "active",
      direction: { $in: ["inbound", "both"] },
    }).lean();
    if (conflict) {
      throw createHttpError(
        `Phone number ${nextPhone} is already connected to active inbound agent "${conflict.name}".`,
        409
      );
    }
  }

  if (updates.agentPhoneNumber !== undefined) {
    updates.agentPhoneNormalized = nextNorm;
  }

  if (updates.isDefault === true) {
    await VoiceAgent.updateMany({ _id: { $ne: existing._id } }, { $set: { isDefault: false } });
  }

  return VoiceAgent.findByIdAndUpdate(
    agentId,
    { $set: updates },
    { returnDocument: "after", runValidators: true }
  ).lean();
}

export async function deleteVoiceAgent(tenantModels, agentId) {
  const { VoiceAgent } = tenantModels;
  const deleted = await VoiceAgent.findByIdAndDelete(agentId).lean();
  if (!deleted) throw createHttpError("Voice agent not found.", 404);
  return deleted;
}

export async function connectAgentToNumber(
  tenantModels,
  organizationId,
  agentId,
  { connectionId = "", agentPhoneNumber = "" } = {},
  masterModelsOverride = null
) {
  const { VoiceAgent } = tenantModels;
  const phone = String(agentPhoneNumber || "").trim();
  const connId = String(connectionId || "").trim();

  if (!phone) throw createHttpError("Agent phone number (Caller ID) is required.", 400);

  const existing = await VoiceAgent.findById(agentId).lean();
  if (!existing) throw createHttpError("Voice agent not found.", 404);

  const normalized = toInternationalPhone(phone);
  if (existing.status === "active" && ["inbound", "both"].includes(existing.direction)) {
    const conflict = await VoiceAgent.findOne({
      _id: { $ne: existing._id },
      agentPhoneNormalized: normalized,
      status: "active",
      direction: { $in: ["inbound", "both"] },
    }).lean();
    if (conflict) {
      throw createHttpError(
        `Phone number ${phone} is already connected to active inbound agent "${conflict.name}".`,
        409
      );
    }
  }

  const updated = await VoiceAgent.findByIdAndUpdate(
    agentId,
    {
      $set: {
        agentPhoneNumber: phone,
        agentPhoneNormalized: normalized,
        ...(connId ? { connectionId: connId } : {}),
      },
    },
    { returnDocument: "after" }
  ).lean();

  if (updated?.isDefault) {
    const { TelephonyConfig } = masterModelsOverride || getMasterModels();
    if (TelephonyConfig) {
      await TelephonyConfig.updateOne(
        { organizationId },
        {
          $set: {
            "sarvam.agentPhoneNumber": phone,
            ...(connId ? { "sarvam.connectionId": connId } : {}),
          },
        }
      ).catch(() => {});
    }
  }

  return updated;
}

export async function disconnectAgentNumber(tenantModels, agentId) {
  const { VoiceAgent } = tenantModels;
  const updated = await VoiceAgent.findByIdAndUpdate(
    agentId,
    { $set: { agentPhoneNumber: "", agentPhoneNormalized: "", connectionId: "" } },
    { returnDocument: "after" }
  ).lean();
  if (!updated) throw createHttpError("Voice agent not found.", 404);
  return updated;
}
