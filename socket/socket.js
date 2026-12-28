import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { getTenantModels, getMasterModels } from "../services/tenantManager.js";
import { isSeatAccessPaused, isAddonActive } from "../services/addonEntitlementService.js";
import { GeminiLiveSessionManager } from "../ai/assistant/geminiLiveGateway.js";
import {
  SalesCoachLiveSessionManager,
  SalesCoachDebriefLiveSessionManager,
} from "../ai/salesCoach/salesCoachLiveGateway.js";
import { checkAiQuotaAvailable, recordAiUsage } from "../services/aiUsageService.js";
import { registerConversationSocketHandlers } from "../sockets/conversationSocket.js";

let io;

export const disconnectPausedSeat = (id, message = "Your seat access has been paused.") => {
  if (!io) return;
  for (const namespace of [io.of("/"), io.of("/api")]) {
    namespace.to(`user_${id}`).emit("seat_access_paused", { message });
    namespace.in(`user_${id}`).disconnectSockets(true);
  }
};

// A renewal can schedule a pause while representatives already have sockets
// connected. Recheck the saved schedule when it takes effect.
export const scheduleSeatAccessDisconnect = (organization) => {
  const schedule = organization?.seatAccessSchedule;
  if (!io || !schedule?.effectiveAt || !schedule.pausedUserIds?.length) return;
  const effectiveAt = new Date(schedule.effectiveAt).getTime();
  if (!Number.isFinite(effectiveAt)) return;
  const enforce = async () => {
    const delay = effectiveAt - Date.now();
    if (delay > 0) {
      const timer = setTimeout(enforce, Math.min(delay, 2147483647));
      timer.unref?.();
      return;
    }
    try {
      const { Organization } = getMasterModels();
      const current = await Organization.findById(organization._id)
        .select("seatAccessSchedule manualSeatPausedUserIds").lean();
      if (!current) return;
      for (const id of current.seatAccessSchedule?.pausedUserIds || []) {
        if (!isSeatAccessPaused(current, { _id: id, role: "sales person" })) continue;
        disconnectPausedSeat(id);
      }
    } catch (error) {
      console.error("Scheduled seat disconnect failed:", error.message);
    }
  };
  const timer = setTimeout(enforce, Math.max(0, Math.min(effectiveAt - Date.now(), 2147483647)));
  timer.unref?.();
};

/**
 * Socket.IO Authentication Middleware
 * Validates JWT before allowing any socket connection
 */
export const socketAuthMiddleware = async (socket, next) => {
  try {
    const authHeader =
      socket.handshake.auth?.token ||
      socket.handshake.headers?.authorization;

    if (!authHeader) {
      return next(new Error("Authentication error: Token required"));
    }

    const token = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : authHeader.trim();

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded.role === "sales person" && decoded.organizationId) {
      const { Organization } = getMasterModels();
      const org = await Organization.findById(decoded.organizationId)
        .select("seatAccessSchedule manualSeatPausedUserIds")
        .lean();
      const socketUser = { _id: decoded.id || decoded._id, role: decoded.role };
      if (isSeatAccessPaused(org, socketUser)) {
        return next(new Error("Seat access is paused. Ask your organization manager to add a seat or restore your access."));
      }

      const schedule = org?.seatAccessSchedule;
      const userId = String(socketUser._id || "");
      const effectiveAt = schedule?.effectiveAt
        ? new Date(schedule.effectiveAt)
        : null;
      const isScheduledForPause =
        effectiveAt &&
        effectiveAt > new Date() &&
        Array.isArray(schedule.pausedUserIds) &&
        schedule.pausedUserIds.some((id) => String(id) === userId);
      if (isScheduledForPause) {
        let pauseTimer;
        const enforcePause = async () => {
          const delay = effectiveAt.getTime() - Date.now();
          if (delay > 0) {
            pauseTimer = setTimeout(enforcePause, Math.min(delay, 2147483647));
            pauseTimer.unref?.();
            return;
          }
          let current;
          try {
            const { Organization } = getMasterModels();
            current = await Organization.findById(decoded.organizationId)
              .select("seatAccessSchedule manualSeatPausedUserIds").lean();
          } catch {
            return;
          }
          if (socket.connected && isSeatAccessPaused(current, socketUser)) {
            socket.emit("seat_access_paused", {
              message: "Your seat is not included in the renewed plan. Ask your organization manager to add a seat or restore your access.",
            });
            socket.disconnect(true);
          }
        };
        pauseTimer = setTimeout(
          enforcePause,
          Math.min(effectiveAt.getTime() - Date.now(), 2147483647)
        );
        pauseTimer.unref?.();
        socket.once("disconnect", () => clearTimeout(pauseTimer));
      }
    }
    socket.user = decoded;
    next();
  } catch (err) {
    // console.warn(`[Socket Security] Connection rejected: ${err.message}`);
    return next(new Error("Authentication error: Invalid or expired token"));
  }
};

/**
 * Production handler for joining a lead chat room
 * Fail-closed: Denies join if tenant model cannot be resolved, if lead not found,
 * or if a sales representative is not assigned to the lead.
 */
export const handleJoinLeadChat = async (socket, leadId, options = {}) => {
  if (!leadId || !socket?.user) return;
  try {
    const tenantDbName = socket.user.tenantDbName;
    const models = options.tenantModels || (tenantDbName ? getTenantModels(tenantDbName) : null);
    const LeadModel = options.LeadModel || models?.Lead;

    // Security: Fail-closed if tenant model cannot be resolved
    if (!LeadModel) {
      // console.warn(
      //   `[Socket Security] Access denied: LeadModel could not be resolved for user ${socket.user.id}`
      // );
      socket.emit("security_error", {
        message: "Access denied. Tenant context could not be resolved.",
      });
      return;
    }

    const lead = await LeadModel.findById(leadId).select("assignedTo").lean();
    if (!lead) {
      // console.warn(`[Socket Security] Lead ${leadId} not found for join_lead_chat`);
      socket.emit("security_error", {
        message: "Access denied. Lead not found.",
      });
      return;
    }

    // Sales rep authorization: only leads assigned to this rep
    if (socket.user.role === "sales person") {
      const repId = socket.user.id?.toString();
      const repName = socket.user.name;
      const isAssigned =
        lead.assignedTo?.toString() === repId ||
        (repName && lead.assignedTo === repName);

      if (!isAssigned) {
        // console.warn(
        //   `[Socket Security] Rep ${repId} denied join to unassigned lead chat: ${leadId}`
        // );
        socket.emit("security_error", {
          message: "Access denied. You are not assigned to this conversation.",
        });
        return;
      }
    }

    socket.join(leadId);
    // console.log(`Socket ${socket.id} joined room: ${leadId}`);
  } catch (err) {
    // console.error(`[Socket Security] Error in join_lead_chat for ${leadId}:`, err.message);
    socket.emit("security_error", {
      message: "Internal error verifying lead room access.",
    });
  }
};

/**
 * Production handler for joining an organization room
 * Restricts access to members of the requested organization or super_admins.
 */
export const handleJoinOrganization = (socket, orgId) => {
  if (!orgId || !socket?.user) return;
  const cleanOrgId = String(orgId).replace(/^org_/, "").trim();
  const userOrgId = String(socket.user.organizationId || "").replace(/^org_/, "").trim();
  const userRole = String(socket.user.role || "").toLowerCase().trim();

  const isSuperAdmin =
    userRole === "super_admin" ||
    userRole === "super admin" ||
    userRole === "owner";

  // Cross-tenant protection: Super admin or matching organization only
  if (isSuperAdmin || (cleanOrgId && userOrgId === cleanOrgId)) {
    const roomName = `org_${cleanOrgId}`;
    socket.join(roomName);

    // Join user's personal private room
    const userId = (socket.user.id || socket.user._id || "").toString();
    if (userId) {
      socket.join(`user_${userId}`);
    }

    // Join admin leadership room for authorized managers and super admins
    const isLeadership =
      isSuperAdmin ||
      userRole === "sales manager" ||
      userRole === "sales_manager" ||
      userRole === "admin" ||
      Boolean(socket.user.isOrgOwner) ||
      Boolean(socket.user.isManager);
    if (isLeadership) {
      socket.join(`org_${cleanOrgId}_admins`);
    }

    // console.log(
    //   `Socket ${socket.id} (user: ${userId}, role: ${userRole}) joined organization room: ${roomName}`
    // );
  } else {
    // console.warn(
    //   `[Socket Security] Access denied: User ${socket.user.id} tried to join foreign org room: ${cleanOrgId}`
    // );
    socket.emit("security_error", { message: "Access denied to organization room." });
  }
};

export const initSocket = (server) => {
  io = new Server(server, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
    },
  });

  const setupNamespace = (nsp) => {
    // Apply authentication middleware
    nsp.use(socketAuthMiddleware);

    nsp.on("connection", (socket) => {
      const userId = (socket.user?.id || socket.user?._id || "").toString();
      if (userId) {
        socket.join(`user_${userId}`);
      }
      const userRole = String(socket.user?.role || "").toLowerCase().trim();
      const userOrgId = String(socket.user?.organizationId || "").replace(/^org_/, "").trim();
      const isLeadership =
        userRole === "super_admin" ||
        userRole === "super admin" ||
        userRole === "sales manager" ||
        userRole === "sales_manager" ||
        userRole === "admin" ||
        userRole === "owner" ||
        Boolean(socket.user?.isOrgOwner) ||
        Boolean(socket.user?.isManager);

      if (userOrgId) {
        socket.join(`org_${userOrgId}`);
      }
      if (userOrgId && isLeadership) {
        socket.join(`org_${userOrgId}_admins`);
      }

      // console.log(
      //   `Socket.IO client connected on namespace '${socket.nsp.name}': ${socket.id} (user: ${userId})`
      // );

      socket.on("join_lead_chat", (leadId) => handleJoinLeadChat(socket, leadId));

      socket.on("leave_lead_chat", (leadId) => {
        if (leadId) {
          socket.leave(leadId);
          // console.log(`Socket ${socket.id} left room: ${leadId}`);
        }
      });

      socket.on("join_organization", (orgId) => handleJoinOrganization(socket, orgId));

      socket.on("leave_organization", (orgId) => {
        if (orgId) {
          const cleanOrgId = String(orgId).replace(/^org_/, "").trim();
          const roomName = `org_${cleanOrgId}`;
          socket.leave(roomName);
          // console.log(`Socket ${socket.id} left organization room: ${roomName}`);
        }
      });

      // =========================================================================
      // INTELLIGENT REAL-TIME CONVERSATION CAPTURE SYSTEM (3-MODEL PIPELINE)
      // =========================================================================
      registerConversationSocketHandlers(socket);

      // =========================================================================
      // BI ANALYST - GEMINI MULTIMODAL LIVE REAL-TIME VOICE CHAT
      // =========================================================================
      socket.on("bi_voice_start", async ({ voiceName = "Aoede", chatId = null } = {}) => {
        try {
          // console.log(`[Socket Voice] bi_voice_start requested by user ${socket.user?.id || socket.user?._id} (${socket.user?.name}), role: "${socket.user?.role}", voice: "${voiceName}" on socket ${socket.id}`);
          const roleNormalized = String(socket.user?.role || "").toLowerCase().trim();
          const isAuthorized =
            roleNormalized === "super_admin" ||
            roleNormalized === "super admin" ||
            roleNormalized === "sales manager" ||
            roleNormalized === "sales_manager" ||
            roleNormalized === "admin" ||
            roleNormalized === "owner" ||
            Boolean(socket.user?.isOrgOwner) ||
            Boolean(socket.user?.isManager);

          if (!isAuthorized) {
            // console.warn(`[Socket Voice] Access denied: User ${socket.user?.id} with role "${socket.user?.role}" is not authorized for Voice BI Analyst`);
            socket.emit("bi_voice_error", {
              message: "Unauthorized. Voice BI Analyst is restricted to Sales Managers.",
            });
            return;
          }

          // Close any pre-existing session on this socket
          if (socket.geminiLiveSession) {
            console.log(`[Socket Voice] Closing existing session on socket ${socket.id} before starting new one`);
            socket.geminiLiveSession.close();
            socket.geminiLiveSession = null;
          }

          const tenantDbName = socket.user?.tenantDbName;
          const tenantModels = tenantDbName ? getTenantModels(tenantDbName) : null;
          if (!tenantModels) {
            // console.error(`[Socket Voice] Failed to resolve tenant database for tenantDbName: "${tenantDbName}"`);
            socket.emit("bi_voice_error", {
              message: "Tenant database context could not be resolved.",
            });
            return;
          }

          const { Organization: MasterOrg } = getMasterModels();
          const orgId = socket.user?.organizationId;
          const organization = orgId ? await MasterOrg.findById(orgId).lean() : null;

          const isSuperAdmin =
            roleNormalized === "super_admin" ||
            roleNormalized === "super admin" ||
            roleNormalized === "owner";

          if (!isSuperAdmin && !Boolean(organization?.addons?.biAnalyst)) {
            // console.warn(`[Socket Voice] BI Analyst add-on not active for org ${orgId}`);
            socket.emit("bi_voice_error", {
              message:
                "The BI Analyst add-on is not active for your organization. Please contact your administrator to enable this feature.",
              addonRequired: "biAnalyst",
            });
            return;
          }

          // Voice agent calling is exempt from BI agent quota deductions.
          // Note: organization.addons.biAnalyst check above still ensures active add-on access.

          const liveSession = new GeminiLiveSessionManager({
            socket,
            user: socket.user,
            organization,
            tenantModels,
            voiceName,
            chatId,
          });
          socket.geminiLiveSession = liveSession;

          await liveSession.start();
        } catch (err) {
          if (socket.geminiLiveSession) {
            socket.geminiLiveSession.close();
            socket.geminiLiveSession = null;
          }
          // console.error(`[Socket Voice] Error starting BI voice session for socket ${socket.id}:`, err);
          socket.emit("bi_voice_error", {
            message: err.message || "Failed to initialize Gemini Live voice session.",
          });
        }
      });

      socket.on("bi_voice_audio_in", (base64Chunk) => {
        if (socket.geminiLiveSession) {
          socket.geminiLiveSession.sendAudioChunk(base64Chunk);
        } else {
          if (!socket._hasWarnedNoSession) {
            socket._hasWarnedNoSession = true;
            // console.warn(`[Socket Voice] bi_voice_audio_in received but no geminiLiveSession on socket ${socket.id}`);
          }
        }
      });

      socket.on("bi_voice_stop", () => {
        // console.log(`[Socket Voice] bi_voice_stop received for socket ${socket.id}`);
        if (socket.geminiLiveSession) {
          socket.geminiLiveSession.close();
          socket.geminiLiveSession = null;
        }
      });

      socket.on("bi_voice_action_confirm", async ({ action, draftId, confirmed }, callback) => {
        try {
          // console.log(`[Socket Voice] bi_voice_action_confirm received on socket ${socket.id}: draftId=${draftId}, confirmed=${confirmed}`);
          if (socket.geminiLiveSession) {
            const res = await socket.geminiLiveSession.handleActionConfirmation({ draftId, confirmed });
            if (typeof callback === "function") callback({
              success: res?.success !== false && res?.status !== "error",
              result: res,
              error: res?.status === "error" ? res?.message || res?.error : undefined,
            });
          } else {
            // console.log(`[Socket Voice] bi_voice_action_confirm fallback to executeConfirmEmailReport`);
            const { executeConfirmEmailReport } = await import("../ai/assistant/tools/emailReportTool.js");
            const res = await executeConfirmEmailReport({ draftId, confirmed, socket });
            if (typeof callback === "function") callback({ success: res.success !== false, result: res });
          }
        } catch (actionErr) {
          // console.error(`[Socket Voice] Error handling action confirmation:`, actionErr);
          if (typeof callback === "function") callback({ success: false, error: actionErr.message });
        }
      });

      // =========================================================================
      // SALES COACH - LIVE VOICE CALL ROLEPLAY (GEMINI 4 LIVE, NO WALLET GATE)
      // =========================================================================
      socket.on("coach_voice_start", async ({ sessionId } = {}) => {
        try {
          if (socket.coachLiveSession) {
            await socket.coachLiveSession.close();
            socket.coachLiveSession = null;
          }

          const tenantDbName = socket.user?.tenantDbName;
          const tenantModels = tenantDbName ? getTenantModels(tenantDbName) : null;
          if (!tenantModels?.SalesCoachSession) {
            socket.emit("coach_voice_error", { message: "Tenant database context could not be resolved." });
            return;
          }

          const coachSession = sessionId
            ? await tenantModels.SalesCoachSession.findById(sessionId)
            : null;
          if (!coachSession) {
            socket.emit("coach_voice_error", { message: "Sales Coach session not found." });
            return;
          }

          const { Organization: MasterOrg } = getMasterModels();
          const orgId = socket.user?.organizationId;
          const organization = orgId ? await MasterOrg.findById(orgId).lean() : null;

          const roleNorm = String(socket.user?.role || "").toLowerCase().trim();
          const isElevated = roleNorm === "super_admin" || roleNorm === "super admin" || roleNorm === "developer";
          if (!isElevated && !isAddonActive(organization, "salesCoach")) {
            socket.emit("coach_voice_error", {
              message:
                "The AI Sales Coach add-on is not active for your organization. Please contact your administrator to enable this feature.",
              addonRequired: "salesCoach",
            });
            return;
          }

          const liveCoach = new SalesCoachLiveSessionManager({
            socket,
            user: socket.user,
            organization,
            tenantModels,
            coachSession,
          });
          socket.coachLiveSession = liveCoach;
          await liveCoach.start();
        } catch (err) {
          if (socket.coachLiveSession) {
            await socket.coachLiveSession.close();
            socket.coachLiveSession = null;
          }
          socket.emit("coach_voice_error", {
            message: err.message || "Failed to start Sales Coach live voice call.",
          });
        }
      });

      socket.on("coach_voice_audio_in", (base64Chunk) => {
        if (socket.coachLiveSession) {
          socket.coachLiveSession.sendAudioChunk(base64Chunk);
        }
      });

      socket.on("coach_voice_stop", async () => {
        if (socket.coachLiveSession) {
          await socket.coachLiveSession.close();
          socket.coachLiveSession = null;
        }
      });

      // =========================================================================
      // SALES COACH - LIVE POST-CALL AI COACH HELPER (DETAILED REVIEW DRAWER)
      // =========================================================================
      socket.on("coach_debrief_start", async ({ sessionId } = {}) => {
        try {
          if (socket.coachDebriefSession) {
            await socket.coachDebriefSession.close();
            socket.coachDebriefSession = null;
          }

          const tenantDbName = socket.user?.tenantDbName;
          const tenantModels = tenantDbName ? getTenantModels(tenantDbName) : null;
          if (!tenantModels?.SalesCoachSession) {
            socket.emit("coach_debrief_error", { message: "Tenant database context could not be resolved." });
            return;
          }

          const coachSession = sessionId
            ? await tenantModels.SalesCoachSession.findById(sessionId).lean()
            : null;
          if (!coachSession) {
            socket.emit("coach_debrief_error", { message: "Sales Coach session not found." });
            return;
          }

          const { Organization: MasterOrg } = getMasterModels();
          const orgId = socket.user?.organizationId;
          const organization = orgId ? await MasterOrg.findById(orgId).lean() : null;

          const roleNorm = String(socket.user?.role || "").toLowerCase().trim();
          const isElevated = roleNorm === "super_admin" || roleNorm === "super admin" || roleNorm === "developer";
          if (!isElevated && !isAddonActive(organization, "salesCoach")) {
            socket.emit("coach_debrief_error", {
              message:
                "The AI Sales Coach add-on is not active for your organization. Please contact your administrator to enable this feature.",
              addonRequired: "salesCoach",
            });
            return;
          }

          const isManagerOrOwner =
            isElevated ||
            roleNorm === "sales manager" ||
            roleNorm === "admin" ||
            Boolean(socket.user?.isOrgOwner);
          const userId = String(socket.user?.id || socket.user?._id || "");
          if (!isManagerOrOwner && String(coachSession.userId) !== userId) {
            socket.emit("coach_debrief_error", {
              message: "You can only start the AI Coach Helper for your own call review.",
            });
            return;
          }

          const liveDebrief = new SalesCoachDebriefLiveSessionManager({
            socket,
            user: socket.user,
            organization,
            tenantModels,
            coachSession,
          });
          socket.coachDebriefSession = liveDebrief;
          await liveDebrief.start();
        } catch (err) {
          if (socket.coachDebriefSession) {
            await socket.coachDebriefSession.close();
            socket.coachDebriefSession = null;
          }
          socket.emit("coach_debrief_error", {
            message: err.message || "Failed to start Live AI Coach Helper.",
          });
        }
      });

      socket.on("coach_debrief_audio_in", (base64Chunk) => {
        if (socket.coachDebriefSession) {
          socket.coachDebriefSession.sendAudioChunk(base64Chunk);
        }
      });

      socket.on("coach_debrief_stop", async () => {
        if (socket.coachDebriefSession) {
          await socket.coachDebriefSession.close();
          socket.coachDebriefSession = null;
        }
      });

      socket.on("disconnect", () => {
        if (socket.coachDebriefSession) {
          socket.coachDebriefSession.close().catch(() => {});
          socket.coachDebriefSession = null;
        }
        if (socket.coachLiveSession) {
          socket.coachLiveSession.close().catch(() => {});
          socket.coachLiveSession = null;
        }
        if (socket.geminiLiveSession) {
          // console.log(`[Socket Voice] Client disconnected (${socket.id}). Closing active voice session.`);
          socket.geminiLiveSession.close();
          socket.geminiLiveSession = null;
        }
        // console.log(`Socket.IO client disconnected: ${socket.id}`);
      });
    });
  };

  // Register on both root namespace ("/") and "/api" namespace to guarantee compatibility
  setupNamespace(io.of("/"));
  setupNamespace(io.of("/api"));

  return io;
};

export const getIO = () => {
  return io;
};
