import { getMasterModels, getTenantModels } from "../services/tenantManager.js";

/**
 * Authenticates server-to-server custom tool requests from Sarvam AI Voice Agents
 * and resolves the strict tenant context (req.organization, req.organizationId, req.tenantModels).
 */
export const voiceAuthMiddleware = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || "";
    const bearerToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";

    const providedSecret = String(
      req.headers["x-voice-api-key"] ||
        req.headers["x-webhook-secret"] ||
        req.headers["x-api-key"] ||
        bearerToken ||
        ""
    ).trim();

    if (!providedSecret) {
      return res.status(401).json({
        success: false,
        code: "VOICE_AUTH_REQUIRED",
        message: "Missing voice agent authentication key.",
      });
    }

    const requestedOrgId = String(
      req.headers["x-organization-id"] ||
        req.headers["x-org-id"] ||
        req.query?.orgId ||
        req.query?.organizationId ||
        req.body?.organizationId ||
        req.body?.orgId ||
        ""
    ).trim();

    const { Organization, TelephonyConfig } = getMasterModels();

    let org = await Organization.findOne({ webhookKey: providedSecret }).lean();

    if (!org) {
      const cfg = await TelephonyConfig.findOne({
        $or: [
          { webhookSecret: providedSecret },
          { "sarvam.apiKey": providedSecret },
        ],
      }).lean();

      if (cfg?.organizationId) {
        org = await Organization.findById(cfg.organizationId).lean();
      }
    }

    if (
      !org &&
      process.env.VOICE_AGENT_API_KEY &&
      providedSecret === process.env.VOICE_AGENT_API_KEY &&
      requestedOrgId
    ) {
      org = await Organization.findById(requestedOrgId).lean();
    }

    if (!org) {
      return res.status(401).json({
        success: false,
        code: "VOICE_AUTH_INVALID",
        message: "Invalid voice agent authentication key.",
      });
    }

    // Strict tenant isolation: never allow a key for Org A to query/mutate Org B
    if (requestedOrgId && String(org._id) !== requestedOrgId) {
      return res.status(403).json({
        success: false,
        code: "TENANT_ISOLATION_VIOLATION",
        message: "Authenticated organization does not match requested organizationId.",
      });
    }

    if (!org.tenantDbName) {
      return res.status(400).json({
        success: false,
        code: "TENANT_DB_MISSING",
        message: "Organization tenant database is not configured.",
      });
    }

    const tenantModels = await getTenantModels(org.tenantDbName);

    req.organization = org;
    req.organizationId = org._id;
    req.tenantDbName = org.tenantDbName;
    req.tenantModels = tenantModels;

    return next();
  } catch (error) {
    return res.status(500).json({
      success: false,
      code: "VOICE_AUTH_ERROR",
      message: "Failed to authenticate voice agent request.",
    });
  }
};
