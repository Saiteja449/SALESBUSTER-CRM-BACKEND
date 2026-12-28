import mongoose from "mongoose";
import Lead from "../models/Lead.js";
import Message from "../models/Message.js";
import Conversation from "../models/Conversation.js";
import User from "../models/User.js";
import { getMasterModels } from "../services/tenantManager.js";
import { getIO } from "../socket/socket.js";
import WAAccount from "../models/WhatsAppAccount.js";
import { sendTextMessage, sendTemplateMessage, isMetaPaymentError } from "../services/whatsappCloudService.js";
import { getMetaPaymentStatus } from "../services/whatsappPaymentGuardService.js";
import { clearAIPauseForLead, getSystemSettings, updateSystemSettings } from "../whatsapp/whatsappService.js";
import { decryptApiKey } from "../utils/encryption.js";
import { findActiveWhatsAppAccount } from "../utils/whatsappAccountLookup.js";
import { toInternationalPhone } from "./whatsappWebhookController.js";

const getModels = (req) => {
  const hasDb = mongoose.connection && mongoose.connection.readyState === 1;
  return {
    LeadModel: req.tenantModels?.Lead || (hasDb ? Lead : null),
    MessageModel: req.tenantModels?.Message || (hasDb ? Message : null),
    ConversationModel: req.tenantModels?.Conversation || (hasDb ? Conversation : null),
    UserModel: req.tenantModels?.User || (hasDb ? User : null),
  };
};

const isLeadAssignedToUser = (lead, user) => {
  if (!lead || !user) return false;
  const userIdStr = (user._id || user.id || "").toString();
  const userName = user.name || "";
  const assigned = lead.assignedTo;
  if (!assigned) return false;
  if (typeof assigned === "object") {
    const assignedId = (assigned._id || assigned.id || "").toString();
    const assignedName = assigned.name || "";
    return (userIdStr && assignedId === userIdStr) || (userName && assignedName === userName);
  }
  const assignedStr = assigned.toString();
  return (userIdStr && assignedStr === userIdStr) || (userName && assignedStr === userName);
};


// @desc    Get WhatsApp connection status (Meta Cloud API)
// @route   GET /api/whatsapp/status
// @access  Protected
export const getStatus = async (req, res) => {
  try {
    const orgId = req.user?.organizationId
      ? req.user.organizationId.toString()
      : req.organization?._id
        ? req.organization._id.toString()
        : null;

    const normalizedRole = String(req.user?.role || "").toLowerCase().trim();
    const isSalesRep = ["sales person", "sales representative", "sales_person"].includes(
      normalizedRole
    );

    let waAccount = null;
    const AccountModel = req.tenantModels?.WAAccount || WAAccount;
    if (orgId) {
      try {
        const { WAAccount: MasterWA } = getMasterModels();
        // Search for an active line in every database scope. A stale disconnected
        // tenant copy must not mask the connected master/default copy.
        waAccount = await findActiveWhatsAppAccount(
          [AccountModel, MasterWA, WAAccount],
          orgId
        );
        // Fallback 3: Check Organization.whatsappCloudSettings
        if (!waAccount) {
          const org = req.organization || (await getMasterModels().Organization.findById(orgId).lean());
          if (org?.whatsappCloudSettings?.isConfigured && org.whatsappCloudSettings.phoneNumberId) {
            waAccount = {
              phoneNumberId: org.whatsappCloudSettings.phoneNumberId,
              displayPhone: org.whatsappCloudSettings.displayPhoneNumber,
              status: "connected",
              businessName: org.whatsappCloudSettings.verifiedName || "WhatsApp Business (Official)",
              organizationId: orgId,
              wabaId: org.whatsappCloudSettings.wabaId,
            };
          }
        }
      } catch (e) {
        console.warn("[getStatus] Account resolution error:", e.message);
      }
    }

    if (waAccount && (waAccount.status === "connected" || waAccount.status === "syncing")) {
      return res.status(200).json({
        success: true,
        isCoexistence: true,
        sessions: [
          {
            sessionId: `coexist_${waAccount.phoneNumberId}`,
            organizationId: orgId,
            status: waAccount.status,
            qrCode: "",
            connectedPhone: waAccount.displayPhone || waAccount.phoneNumberId,
            connectedName: waAccount.businessName || "WhatsApp Business (Official)",
            isPrimary: true,
            label: "Official WhatsApp Line",
            isRepSession: false,
            isCoexistence: true,
            phoneNumberId: waAccount.phoneNumberId,
            syncDeadline: waAccount.syncDeadline,
            historyProgress: waAccount.historyProgress,
          },
        ],
        isRepSession: false,
        whatsappLineLimit: 1,
      });
    }

    // Default disconnected state
    return res.status(200).json({
      success: true,
      sessions: [
        {
          sessionId: orgId ? `org_${orgId}` : "device_1",
          organizationId: orgId,
          status: "disconnected",
          qrCode: "",
          connectedPhone: "",
          connectedName: "",
          isPrimary: true,
          label: "Company WhatsApp Line",
          isRepSession: false,
          isCoexistence: true,
        },
      ],
      isRepSession: false,
      whatsappLineLimit: 1,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Disconnect WhatsApp (Meta Cloud API)
// @route   POST /api/whatsapp/logout
// @access  Protected
export const logoutClient = async (req, res) => {
  try {
    const orgId = req.user?.organizationId
      ? req.user.organizationId.toString()
      : req.organization?._id
        ? req.organization._id.toString()
        : null;

    if (orgId) {
      await WAAccount.updateMany({ organizationId: orgId }, { $set: { status: "disconnected" } });
    }

    res.status(200).json({
      message: "WhatsApp disconnected successfully.",
      sessionId: orgId ? `org_${orgId}` : "device_1",
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};


// @desc    Get all WhatsApp conversations
// @route   GET /api/whatsapp/conversations
// @access  Public
export const getConversations = async (req, res) => {
  try {
    const { ConversationModel, LeadModel } = getModels(req);
    const userRole = req.user?.role;
    const isSalesRep = userRole === "sales person";

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 30));
    const skip = (page - 1) * limit;
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const unreadOnly = req.query.unreadOnly === "true";

    const populateOptions = { path: "leadId" };
    let leadFilter = {};
    let mustFilterByLeadIds = false;

    if (isSalesRep) {
      // Security: Strictly enforce authenticated user's ID/name. Ignore req.query overrides.
      const matchArray = [
        String(req.user._id),
        new mongoose.Types.ObjectId(req.user._id),
      ];
      if (req.user.name) {
        matchArray.push(new RegExp("^" + req.user.name.trim() + "$", "i"));
      }
      populateOptions.match = {
        assignedTo: { $in: matchArray },
      };
      leadFilter.assignedTo = { $in: matchArray };
      mustFilterByLeadIds = true;
    } else if (req.query.userId || req.query.name) {
      // Admins and managers can filter by rep
      const matchArray = [];
      if (req.query.userId) {
        matchArray.push(String(req.query.userId));
        if (mongoose.Types.ObjectId.isValid(req.query.userId)) {
          matchArray.push(new mongoose.Types.ObjectId(req.query.userId));
        }
      }
      if (req.query.name) {
        matchArray.push(new RegExp("^" + req.query.name.trim() + "$", "i"));
      }
      populateOptions.match = {
        assignedTo: matchArray.length === 1 ? matchArray[0] : { $in: matchArray },
      };
      leadFilter.assignedTo = matchArray.length === 1 ? matchArray[0] : { $in: matchArray };
      mustFilterByLeadIds = true;
    }

    if (search) {
      mustFilterByLeadIds = true;
      const cleanPhone = search.replace(/\D/g, "");
      const searchConditions = [
        { name: { $regex: search, $options: "i" } },
      ];
      if (cleanPhone) {
        searchConditions.push({ phone: { $regex: cleanPhone, $options: "i" } });
      }
      if (leadFilter.$or) {
        leadFilter.$and = [{ $or: leadFilter.$or }, { $or: searchConditions }];
        delete leadFilter.$or;
      } else {
        leadFilter.$or = searchConditions;
      }
    }

    const conversationQuery = {};

    if (req.query.channel && req.query.channel !== "all") {
      conversationQuery.channel = req.query.channel;
    }

    if (unreadOnly) {
      conversationQuery.unreadCount = { $gt: 0 };
    }

    if (
      mustFilterByLeadIds &&
      LeadModel &&
      typeof LeadModel.find === "function" &&
      mongoose.connection &&
      mongoose.connection.readyState === 1
    ) {
      try {
        const matchingLeadIds = await LeadModel.find(leadFilter).distinct("_id");
        conversationQuery.leadId = { $in: matchingLeadIds };
      } catch (err) {
        console.warn("[getConversations] Lead pre-filtering warning:", err.message);
      }
    }

    const total =
      typeof ConversationModel.countDocuments === "function"
        ? await ConversationModel.countDocuments(conversationQuery)
        : null;

    let query = ConversationModel.find(conversationQuery).populate(populateOptions);

    if (query && typeof query.sort === "function") {
      query = query.sort({ lastMessageTime: -1 });
    }
    if (query && typeof query.skip === "function") {
      query = query.skip(skip);
    }
    if (query && typeof query.limit === "function") {
      query = query.limit(limit);
    }

    let conversations = (await query) || [];

    // Filter out conversations where leadId is null (due to population match failure or deleted lead)
    if (isSalesRep || req.query.userId || req.query.name || search) {
      conversations = conversations.filter((c) => c.leadId != null);
    }

    const effectiveTotal = total !== null ? total : conversations.length;
    const hasMore = effectiveTotal > skip + conversations.length;

    res.status(200).json({
      success: true,
      conversations,
      total: effectiveTotal,
      page,
      limit,
      hasMore,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get messages for a specific lead
// @route   GET /api/whatsapp/conversation/:leadId
// @access  Public
export const getMessages = async (req, res) => {
  try {
    const { leadId } = req.params;
    if (!leadId) {
      return res.status(400).json({ message: "leadId is required." });
    }

    const { ConversationModel, MessageModel, LeadModel } = getModels(req);

    // 1. Try finding by LeadModel first
    let lead = null;
    if (mongoose.Types.ObjectId.isValid(leadId)) {
      lead = await LeadModel.findById(leadId).select("assignedTo phone").lean();
    }

    if (lead) {
      if (req.user?.role === "sales person") {
        const repId = req.user._id.toString();
        const repName = req.user.name;
        const isAssigned =
          lead.assignedTo?.toString() === repId ||
          (repName && lead.assignedTo === repName);
        if (!isAssigned) {
          return res.status(403).json({
            message: "Access denied. You are not assigned to this conversation.",
          });
        }
      }

      // Reset unread count for this conversation since the agent is loading it
      await ConversationModel.findOneAndUpdate({ leadId }, { unreadCount: 0 });

      const messages = await MessageModel.find({ leadId }).sort({ timestamp: 1 });
      return res.status(200).json(messages);
    }

    // 2. Fallback: check if leadId corresponds to a Prospect / Non-Lead Conversation
    const convConditions = [];
    if (mongoose.Types.ObjectId.isValid(leadId)) {
      convConditions.push({ _id: leadId });
      convConditions.push({ leadId });
    }
    const cleanPhone = String(leadId).replace(/\D/g, "");
    if (cleanPhone.length >= 10) {
      convConditions.push({ phone: cleanPhone });
      const last10 = cleanPhone.slice(-10);
      convConditions.push({ phone: "91" + last10 });
      convConditions.push({ phone: last10 });
    }

    let conversation = null;
    if (ConversationModel && typeof ConversationModel.findOne === "function") {
      try {
        conversation = await ConversationModel.findOne({
          $or: convConditions,
        }).lean();
      } catch (convErr) {
        // In mock or disconnected DB environment, continue gracefully
      }
    }

    if (!conversation) {
      return res.status(404).json({ message: "Lead not found." });
    }

    // If conversation is linked to a lead that wasn't found by direct ID
    if (conversation.leadId) {
      const linkedLead = await LeadModel.findById(conversation.leadId).select("assignedTo phone").lean();
      if (linkedLead) {
        if (req.user?.role === "sales person") {
          const repId = req.user._id.toString();
          const repName = req.user.name;
          const isAssigned =
            linkedLead.assignedTo?.toString() === repId ||
            (repName && linkedLead.assignedTo === repName);
          if (!isAssigned) {
            return res.status(403).json({
              message: "Access denied. You are not assigned to this conversation.",
            });
          }
        }

        await ConversationModel.findByIdAndUpdate(conversation._id, { unreadCount: 0 });
        const messages = await MessageModel.find({
          $or: [{ leadId: conversation.leadId }, { leadId: conversation._id }],
        }).sort({ timestamp: 1 });
        return res.status(200).json(messages);
      }
    }

    // Non-lead prospect conversation (isLead: false):
    if (req.user?.role === "sales person") {
      return res.status(403).json({
        message: "Access denied. You are not assigned to this prospect conversation.",
      });
    }

    // Reset unread count
    await ConversationModel.findByIdAndUpdate(conversation._id, { unreadCount: 0 });

    const messageConditions = [{ leadId: conversation._id }];
    if (conversation.phone) {
      messageConditions.push({ contactPhone: conversation.phone });
      messageConditions.push({ to: conversation.phone });
      messageConditions.push({ from: conversation.phone });
      const last10 = conversation.phone.slice(-10);
      if (last10 && last10 !== conversation.phone) {
        messageConditions.push({ contactPhone: last10 });
        messageConditions.push({ to: last10 });
        messageConditions.push({ from: last10 });
      }
    }

    const messages = await MessageModel.find({
      $or: messageConditions,
    }).sort({ timestamp: 1 });

    return res.status(200).json(messages);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Send manual WhatsApp message
// @route   POST /api/whatsapp/message/send
// @access  Protected
export const sendMessage = async (req, res) => {
  try {
    const { leadId, text, senderName } = req.body;
    if (!leadId || !text) {
      return res
        .status(400)
        .json({ message: "leadId and text are required fields." });
    }

    const { LeadModel, MessageModel, UserModel, ConversationModel } = getModels(req);
    let lead = null;
    let prospectConversation = null;

    if (mongoose.Types.ObjectId.isValid(leadId)) {
      lead = await LeadModel.findById(leadId).lean();
    }

    if (!lead) {
      const convQuery = [];
      if (mongoose.Types.ObjectId.isValid(leadId)) {
        convQuery.push({ _id: leadId });
      }
      const cleanP = String(leadId).replace(/\D/g, "");
      if (cleanP.length >= 10) {
        convQuery.push({ phone: cleanP });
        convQuery.push({ phone: "91" + cleanP.slice(-10) });
      }
      if (convQuery.length > 0) {
        prospectConversation = await ConversationModel.findOne({ $or: convQuery }).lean();
      }
      if (!prospectConversation) {
        return res.status(404).json({ message: "Lead not found." });
      }
    }

    const senderRole = req.user?.role;
    const orgId = req.user?.organizationId
      ? req.user.organizationId.toString()
      : req.organization?._id
        ? req.organization._id.toString()
        : null;

    if (prospectConversation) {
      if (senderRole === "sales person") {
        return res.status(403).json({
          message: "Access denied. Only managers can send messages to prospect conversations.",
        });
      }
      const targetSessionId = orgId ? `org_${orgId}` : null;
      const messageRecord = await sendMessageFromCRM(
        prospectConversation._id,
        text,
        senderName || req.user?.name || "Manager",
        {
          organizationId: orgId,
          tenantModels: req.tenantModels,
          sessionId: targetSessionId,
        }
      );
      return res.status(200).json(messageRecord);
    }

    // ================================================================
    // SALES REP ASSIGNMENT ENFORCEMENT
    // Sales reps can ONLY send messages to leads assigned to them.
    // ================================================================
    const targetSessionId = orgId ? `org_${orgId}` : null;
    if (senderRole === "sales person") {
      const repId = req.user._id.toString();
      const repName = req.user.name;
      const isAssigned =
        lead.assignedTo?.toString() === repId ||
        (repName && lead.assignedTo === repName);

      if (!isAssigned) {
        return res.status(403).json({
          message:
            "Access denied. You are only authorized to send messages to leads assigned to you.",
        });
      }

    }

    // ================================================================
    // META CLOUD API COEXISTENCE OUTBOUND ROUTING
    // ================================================================
    let waAccount = null;
    const AccountModel = req.tenantModels?.WAAccount || WAAccount;
    if (orgId && AccountModel && typeof AccountModel.findOne === "function") {
      try {
        waAccount = await findActiveWhatsAppAccount(
          [AccountModel, getMasterModels().WAAccount, WAAccount], orgId
        );
      } catch (_) {}
    }

    if (waAccount && waAccount.accessTokenEncrypted) {
      // 24-hour customer service window check
      const now = new Date();
      const serviceExpires = lead.serviceWindowExpiresAt
        ? new Date(lead.serviceWindowExpiresAt)
        : lead.lastCloudInboundAt
        ? new Date(new Date(lead.lastCloudInboundAt).getTime() + 24 * 60 * 60 * 1000)
        : null;

      const isWindowExpired = serviceExpires && now.getTime() > serviceExpires.getTime();

      if (isWindowExpired) {
        return res.status(400).json({
          success: false,
          windowExpired: true,
          message:
            "The 24-hour customer service window has expired. WhatsApp policy requires sending an approved template to initiate contact.",
        });
      }

      const accessToken = decryptApiKey(waAccount.accessTokenEncrypted);
      // Fix #2 – derive canonical international number without double-prefixing.
      // Prefer the stored phoneNormalized (set on inbound), fall back to
      // deriving it from lead.phone via toInternationalPhone.
      const recipientPhone = toInternationalPhone(
        lead.phoneNormalized || lead.phone
      );

      const sendResult = await sendTextMessage({
        phoneNumberId: waAccount.phoneNumberId,
        accessToken,
        toPhone: recipientPhone,
        textBody: text,
      });

      const messageRecord = await MessageModel.create({
        messageId: sendResult.metaMessageId || `out_cloud_${Date.now()}`,
        wamid: sendResult.metaMessageId || null,
        leadId,
        sender: senderName || req.user?.name || "Agent",
        senderName: senderName || req.user?.name || "Agent",
        direction: "outgoing",
        messageType: "text",
        text,
        timestamp: new Date(),
        source: "cloud_api",
        status: "sent",
        salesRepId: waAccount.userId || (senderRole === "sales person" ? req.user._id : null),
      });

      const { ConversationModel } = getModels(req);
      await ConversationModel.findOneAndUpdate(
        { leadId },
        {
          lastMessage: text,
          lastMessageTime: new Date(),
        },
        { upsert: true }
      );

      const io = getIO();
      if (io) {
        io.to(leadId.toString()).emit("new_message", messageRecord);
        if (orgId) {
          io.to(`org_${orgId}`).emit("conversation_updated", {
            leadId,
            lastMessage: text,
            lastMessageTime: new Date(),
          });
        }
      }

      return res.status(200).json(messageRecord);
    }

    // No active WhatsApp Cloud API connection found
    return res.status(400).json({
      success: false,
      message:
        "No active WhatsApp Cloud API connection found for this organization. Please connect your WhatsApp Business account via Meta Embedded Signup.",
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Send WhatsApp document (PDF/Word) with text/caption
// @route   POST /api/whatsapp/send-document
// @access  Protected / Tenant Webhook API
export const sendDocumentMessage = async (req, res) => {
  try {
    const file = req.file;
    const fileUrl = req.body?.fileUrl || req.body?.documentUrl;

    if (!file && !fileUrl) {
      return res.status(400).json({
        success: false,
        message: "A document file (.pdf, .docx, .doc) or valid fileUrl is required.",
      });
    }

    const phoneOrLeadId =
      req.body?.phone ||
      req.body?.phoneNumber ||
      req.body?.mobile ||
      req.body?.to ||
      req.body?.leadId;

    if (!phoneOrLeadId) {
      return res.status(400).json({
        success: false,
        message: "Recipient phone number or leadId is required.",
      });
    }

    // Resolve organization from authenticated CRM session (JWT)
    const orgId = req.user?.organizationId
      ? req.user.organizationId.toString()
      : req.organization?._id
        ? req.organization._id.toString()
        : null;

    if (!orgId) {
      return res.status(401).json({
        success: false,
        message: "Organization authentication required. Please provide a valid Bearer token.",
      });
    }

    const captionText = req.body?.caption || req.body?.text || req.body?.message || "";
    const senderName = req.body?.senderName || req.user?.name || req.organization?.name || "Organization";

    const targetSessionId = orgId ? `org_${orgId}` : null;
    const senderRole = req.user?.role;
    let salesRepId = null;

    if (senderRole === "sales person" && req.user?._id) {
      salesRepId = req.user._id.toString();
    }

    if (salesRepId) {
      const { LeadModel } = getModels(req);
      const lead = mongoose.Types.ObjectId.isValid(phoneOrLeadId)
        ? await LeadModel.findById(phoneOrLeadId).lean()
        : null;
      if (!lead || !isLeadAssignedToUser(lead, req.user)) {
        return res.status(403).json({ success: false, message: "You can only send documents to leads assigned to you." });
      }
    }

    const documentData = file
      ? {
          filePath: file.path,
          fileName: req.body?.fileName || file.originalname,
          originalName: file.originalname,
          mimetype: file.mimetype,
          mediaUrl: `/uploads/documents/${file.filename}`,
        }
      : {
          fileUrl,
          fileName: req.body?.fileName || "document.pdf",
        };

    const result = await sendDocumentMessageFromCRM(
      phoneOrLeadId,
      documentData,
      captionText,
      senderName,
      {
        organizationId: orgId,
        tenantModels: req.tenantModels,
        sessionId: targetSessionId,
        salesRepId,
        recipientName: req.body?.recipientName || req.body?.name || "",
      }
    );

    return res.status(200).json({
      success: true,
      message: "WhatsApp document sent successfully",
      data: result,
    });
  } catch (error) {
    console.error("[WhatsApp sendDocumentMessage error]:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to send WhatsApp document",
    });
  }
};

// @desc    Toggle AI status for a lead
// @route   POST /api/whatsapp/ai/toggle
// @access  Public
export const toggleAI = async (req, res) => {
  try {
    const { leadId, aiEnabled } = req.body;
    if (leadId === undefined || aiEnabled === undefined) {
      return res
        .status(400)
        .json({ message: "leadId and aiEnabled are required fields." });
    }

    const { LeadModel } = getModels(req);

    const lead = await LeadModel.findById(leadId);
    if (!lead) {
      return res.status(404).json({ message: "Lead not found" });
    }

    // Role-based / lead assignment check: sales reps can only toggle AI for assigned leads
    if (req.user?.role === "sales person" && !req.user?.isOrgOwner) {
      if (!isLeadAssignedToUser(lead, req.user)) {
        return res.status(403).json({
          message: "Access denied: You are not assigned to this lead.",
        });
      }
    }

    lead.aiEnabled = aiEnabled;
    if (aiEnabled) {
      lead.aiPausedUntil = null;
    }
    await lead.save();

    // Cancel the in-memory pause timer if enabling AI
    if (aiEnabled) {
      try {
        const orgId = req.user?.organizationId || req.organization?._id;
        await clearAIPauseForLead(leadId, req.tenantModels, orgId);
      } catch (clearErr) {
        console.warn("Error clearing AI pause timer:", clearErr.message);
      }
    }

    res.status(200).json({
      message: `AI response state set to ${aiEnabled} for ${lead.name}`,
      lead,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Test AI Response without WhatsApp
// @route   POST /api/whatsapp/test-ai
// @access  Public
export const testAI = async (req, res) => {
  try {
    // Role check: sales reps cannot access test AI or reset leads
    if (req.user?.role === "sales person" && !req.user?.isOrgOwner) {
      return res.status(403).json({
        message: "Access denied: Only managers and administrators can access AI testing.",
      });
    }

    const { message, leadId, reset } = req.body;
    const { LeadModel, MessageModel } = getModels(req);

    if (!message && !reset) {
      return res.status(400).json({ message: "message is required." });
    }

    let lead;
    if (leadId) {
      lead = await LeadModel.findById(leadId);
      if (!lead) {
        return res.status(404).json({ message: "Lead not found" });
      }

      // Check lead assignment/ownership if caller is sales rep
      if (req.user?.role === "sales person" && !req.user?.isOrgOwner) {
        if (!isLeadAssignedToUser(lead, req.user)) {
          return res.status(403).json({
            message: "Access denied: You are not assigned to this lead.",
          });
        }
        if (reset) {
          return res.status(403).json({
            message: "Access denied: Sales representatives cannot reset lead data.",
          });
        }
      }
    } else {
      // Find or create dummy lead
      lead = await LeadModel.findOne({ phone: "0000000000" });
      if (!lead) {
        lead = await LeadModel.create({
          name: "Test User",
          phone: "0000000000",
          service: "General Enquiry",
          source: "Manual Entry",
        });
      }
    }

    if (!lead) {
      return res.status(404).json({ message: "Lead not found" });
    }

    if (reset) {
      await MessageModel.deleteMany({ leadId: lead._id });
      const resetQual = {
        city: "",
        intent: "",
        urgency: "Medium",
        interestScore: 0,
        preferredCallDate: "",
        preferredCallTime: "",
      };
      const configuredFields = req.organization?.aiSettings?.qualificationFields;
      if (Array.isArray(configuredFields) && configuredFields.length > 0) {
        for (const f of configuredFields) {
          if (f.key) resetQual[f.key] = "";
        }
      }
      await LeadModel.findByIdAndUpdate(lead._id, {
        aiQualification: resetQual,
        aiEnabled: true,
        disableAI: false,
      });

      try {
        const FollowupModel =
          req.tenantModels?.Followup || (await import("../models/Followup.js")).default;
        await FollowupModel.deleteMany({ leadId: lead._id });
      } catch (err) {
        console.warn("Error cleaning up test lead followups:", err.message);
      }

      return res.status(200).json({ message: "Test lead reset successfully." });
    }

    const { generateAIResponse } = await import("../ai/aiService.js");

    // Save incoming
    const incoming = await MessageModel.create({
      messageId: `test-in-${Date.now()}`,
      sender: lead.phone,
      leadId: lead._id,
      text: message,
      direction: "incoming",
      timestamp: new Date(),
    });

    const aiResponseResult = await generateAIResponse(
      lead._id,
      message,
      req.tenantModels,
      req.organization,
    );
    const aiResponseText =
      typeof aiResponseResult === "object" && aiResponseResult !== null
        ? aiResponseResult.reply
        : aiResponseResult;

    // Save outgoing
    const outgoing = await MessageModel.create({
      messageId: `test-out-${Date.now()}`,
      sender: "AI Agent",
      leadId: lead._id,
      text: aiResponseText,
      direction: "outgoing",
      timestamp: new Date(),
    });

    const updatedLead = await LeadModel.findById(lead._id);

    res.status(200).json({
      incoming,
      outgoing,
      aiQualification: updatedLead.aiQualification,
      qualificationFields: req.organization?.aiSettings?.qualificationFields || [],
      leadId: lead._id,
      sendServiceImages:
        typeof aiResponseResult === "object" && aiResponseResult !== null
          ? aiResponseResult.sendServiceImages || null
          : null,
      serviceImages:
        typeof aiResponseResult === "object" && aiResponseResult !== null
          ? aiResponseResult.serviceImagesToSend || []
          : [],
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getTestAIHistory = async (req, res) => {
  try {
    if (req.user?.role === "sales person" && !req.user?.isOrgOwner) {
      return res.status(403).json({
        message: "Access denied: Only managers and administrators can access AI testing.",
      });
    }

    const { LeadModel, MessageModel } = getModels(req);
    let lead = await LeadModel.findOne({ phone: "0000000000" });
    if (!lead) {
      lead = await LeadModel.create({
        name: "Test User",
        phone: "0000000000",
        service: "General Enquiry",
        source: "Manual Entry",
      });
    }

    const messages = await MessageModel.find({ leadId: lead._id }).sort({
      timestamp: 1,
    });

    res.status(200).json({
      leadId: lead._id,
      aiQualification: lead.aiQualification,
      qualificationFields: req.organization?.aiSettings?.qualificationFields || [],
      messages: messages.map((m) => ({
        text: m.text,
        role: m.direction === "incoming" ? "user" : "ai",
      })),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

export const getGlobalSettings = async (req, res) => {
  try {
    const settings = await getSystemSettings(req.tenantModels);
    const orgId = req.user?.organizationId || req.organization?._id;
    let orgData = null;
    if (orgId) {
      const { Organization } = getMasterModels();
      orgData = await Organization.findById(orgId).select("name aiSettings").lean();
    }
    const companyName = orgData?.aiSettings?.companyName || orgData?.name || "";
    const primaryService = orgData?.aiSettings?.services?.[0]?.name || "";

    res.status(200).json({
      success: true,
      data: {
        ...settings,
        welcomeMessageEnabled:
          orgData?.aiSettings?.welcomeMessageEnabled === true &&
          settings.welcomeMessageEnabled !== false,
        welcomeTemplateName: orgData?.aiSettings?.welcomeTemplateName || "",
        welcomeHeaderMediaUrl: orgData?.aiSettings?.welcomeHeaderMediaUrl || "",
        missedCallTemplateName: orgData?.aiSettings?.missedCallTemplateName || "",
        missedCallHeaderMediaUrl: orgData?.aiSettings?.missedCallHeaderMediaUrl || "",
        unansweredFollowupEnabled: orgData?.aiSettings?.unansweredFollowupEnabled === true,
        unansweredFollowupTemplateName: orgData?.aiSettings?.unansweredFollowupTemplateName || "",
        unansweredFollowupHeaderMediaUrl: orgData?.aiSettings?.unansweredFollowupHeaderMediaUrl || "",
        companyName,
        primaryService,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const updateGlobalSettings = async (req, res) => {
  try {
    if (req.user?.role === "sales person" && !req.user?.isOrgOwner) {
      return res.status(403).json({
        success: false,
        message: "Access denied: Only managers or administrators can update global WhatsApp settings.",
      });
    }

    const updates = req.body || {};
    const updatedBy = req.user?.name || "Dashboard User";
    const orgId = req.user?.organizationId
      ? req.user.organizationId.toString()
      : req.organization?._id
        ? req.organization._id.toString()
        : null;
    const settings = await updateSystemSettings(updates, updatedBy, req.tenantModels, orgId);
    res.status(200).json({ success: true, data: settings });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    AI Chat Summarization — analyze and summarize a lead's WhatsApp conversation
// @route   POST /api/whatsapp/conversation/:leadId/summarize
// @access  Protected
export const summarizeConversation = async (req, res) => {
  try {
    const { leadId } = req.params;
    const { forceRefresh } = req.body;

    if (!leadId) {
      return res.status(400).json({ success: false, message: "leadId is required." });
    }

    const { ConversationModel, LeadModel } = getModels(req);

    // Security: Check lead existence and sales rep assignment
    const lead = await LeadModel.findById(leadId).select("assignedTo").lean();
    if (!lead) {
      return res.status(404).json({ success: false, message: "Lead not found." });
    }

    if (req.user?.role === "sales person") {
      const repId = req.user._id.toString();
      const repName = req.user.name;
      const isAssigned =
        lead.assignedTo?.toString() === repId ||
        (repName && lead.assignedTo === repName);
      if (!isAssigned) {
        return res.status(403).json({
          success: false,
          message: "Access denied. You are not authorized to summarize this conversation.",
        });
      }
    }

    // Force refresh: clear any existing cached summary so the service re-generates
    if (forceRefresh) {
      await ConversationModel.findOneAndUpdate(
        { leadId },
        { $unset: { chatSummary: 1 } }
      );
    }

    const { summarizeChatConversation } = await import("../ai/aiService.js");
    const summary = await summarizeChatConversation({
      leadId,
      tenantModels: req.tenantModels,
      organization: req.organization,
    });

    res.status(200).json({ success: true, data: summary });
  } catch (error) {
    // console.error("[WhatsApp] summarizeConversation error:", error.message);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get WhatsApp connection status for all sales reps (Admin/Manager overview)
// @route   GET /api/whatsapp/team-status
// @access  Protected (Admin / Sales Manager only)
export const getTeamWhatsAppStatuses = async (req, res) => {
  try {
    // Only admins and managers can access team WhatsApp statuses
    const role = (req.user?.role || "").toLowerCase().trim();
    const isManagerOrAdmin =
      role === "sales manager" ||
      role === "super_admin" ||
      role === "super admin" ||
      role === "admin" ||
      Boolean(req.user?.isOrgOwner);

    if (!isManagerOrAdmin) {
      return res.status(403).json({
        success: false,
        message: "Access denied: Manager or Administrator privileges required.",
      });
    }

    const orgId = req.user?.organizationId?.toString() || req.organization?._id?.toString();
    if (!orgId) {
      return res.status(400).json({ success: false, message: "Organization context is required." });
    }

    const { UserModel } = getModels(req);

    // Fetch all active sales reps (case-insensitive and handles spelling variations)
    const reps = await UserModel.find({
      role: { $regex: /^sales\s*(person|rep)/i },
      status: "active",
    })
      .select("name phone email _id")
      .lean();

    // Team entries describe lead assignment, never separate WhatsApp connections.
    const { WAAccount: MasterWA } = getMasterModels();
    const account = mongoose.connection.readyState === 1 || req.tenantModels?.WAAccount
      ? await findActiveWhatsAppAccount([req.tenantModels?.WAAccount, MasterWA, WAAccount], orgId)
      : null;
    const cloud = req.organization?.whatsappCloudSettings;
    const connected = account || (cloud?.isConfigured && cloud?.phoneNumberId);
    const result = reps.map((rep) => ({
      userId: rep._id,
      name: rep.name || "Unknown",
      email: rep.email || "",
      profilePhone: rep.phone || "",
      sessionId: account ? `coexist_${account.phoneNumberId}` : `org_${orgId}`,
      status: account?.status || (connected ? "connected" : "disconnected"),
      connectedPhone: account?.displayPhone || cloud?.displayPhoneNumber || "",
      connectedName: account?.businessName || cloud?.verifiedName || "Company WhatsApp",
      isSharedConnection: true,
      isCoexistence: true,
    }));

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    // console.error("[WhatsApp] getTeamWhatsAppStatuses error:", error.message);
    res.status(500).json({ success: false, message: error.message });
  }
};


const parseTemplateKey = (rawKey = "") => {
  const trimmed = String(rawKey || "").trim();
  if (!trimmed) return { name: "", language: "" };
  const [name, language] = trimmed.split("::");
  return {
    name: String(name || "").trim(),
    language: String(language || "").trim(),
  };
};

const getLeadServiceWindowExpired = (lead) => {
  const serviceExpires = lead?.serviceWindowExpiresAt
    ? new Date(lead.serviceWindowExpiresAt)
    : lead?.lastCloudInboundAt
      ? new Date(new Date(lead.lastCloudInboundAt).getTime() + 24 * 60 * 60 * 1000)
      : null;
  return Boolean(serviceExpires && Date.now() > serviceExpires.getTime());
};

const resolveOrgAiSettings = async (req, orgId) => {
  if (req.organization?.aiSettings) {
    return req.organization.aiSettings;
  }
  if (orgId && mongoose.connection?.readyState === 1) {
    try {
      const { Organization } = getMasterModels();
      const org = await Organization.findById(orgId).select("aiSettings").lean();
      if (org?.aiSettings) return org.aiSettings;
    } catch (_) {}
  }
  return {};
};

const findMediaHeaderComponent = (templateDoc) =>
  templateDoc?.components?.find(
    (c) =>
      String(c.type || "").toUpperCase() === "HEADER" &&
      ["IMAGE", "VIDEO", "DOCUMENT"].includes(String(c.format || "").toUpperCase())
  ) || null;

// @desc    Get approved templates for chat selector
// @route   GET /api/whatsapp/templates
// @access  Protected
export const getApprovedTemplatesForChat = async (req, res) => {
  try {
    const { WhatsAppTemplate } = req.tenantModels || {};
    const orgId = req.user?.organizationId
      ? req.user.organizationId.toString()
      : req.organization?._id
        ? req.organization._id.toString()
        : null;

    const purpose = String(req.query?.purpose || "").trim().toLowerCase();
    const isReengagement = purpose === "reengagement";

    let activeWabaId = req.organization?.whatsappCloudSettings?.isConfigured
      ? String(req.organization.whatsappCloudSettings.wabaId || "").trim()
      : "";

    if (!activeWabaId && orgId && mongoose.connection?.readyState === 1) {
      try {
        const waForScope = await findActiveWhatsAppAccount(
          [req.tenantModels?.WAAccount, getMasterModels().WAAccount, WAAccount],
          orgId
        );
        if (waForScope?.wabaId) activeWabaId = String(waForScope.wabaId).trim();
      } catch (_) {}
    }

    // When an organization context is present and no WABA is connected, return empty list
    if (req.organization && !activeWabaId) {
      return res.status(200).json({
        success: true,
        data: [],
        ...(isReengagement
          ? {
              reengagement: {
                enabled: false,
                configured: false,
                templateName: "",
                headerMediaUrl: "",
                reason: "waba_not_connected",
              },
            }
          : {}),
      });
    }

    const filter = { status: "APPROVED" };
    if (activeWabaId) {
      filter.wabaId = activeWabaId;
      filter.isActive = true;
    }

    let templates = [];
    if (WhatsAppTemplate) {
      templates = await WhatsAppTemplate.find(filter)
        .select("wabaId name language category components variableCount variableNames status isActive")
        .sort({ name: 1 })
        .lean();
    }
    if (!templates || templates.length === 0) {
      try {
        if (mongoose.connection && mongoose.connection.readyState === 1) {
          const { WhatsAppTemplate: MasterTpl } = getMasterModels();
          if (MasterTpl && typeof MasterTpl.find === "function") {
            templates = await MasterTpl.find(filter)
              .select("wabaId name language category components variableCount variableNames status isActive")
              .sort({ name: 1 })
              .lean();
          }
        }
      } catch (_) {}
    }

    const payment = req.organization
      ? await getMetaPaymentStatus(req.organization, {
          forceRefresh: req.query?.refresh === "true",
        }).catch(() => null)
      : null;

    if (isReengagement) {
      const aiSettings = await resolveOrgAiSettings(req, orgId);
      const enabled = aiSettings?.unansweredFollowupEnabled === true;
      const rawTemplateKey = String(aiSettings?.unansweredFollowupTemplateName || "").trim();
      const headerMediaUrl = String(aiSettings?.unansweredFollowupHeaderMediaUrl || "").trim();
      const { name: targetName, language: targetLang } = parseTemplateKey(rawTemplateKey);

      if (!enabled) {
        return res.status(200).json({
          success: true,
          data: [],
          payment,
          reengagement: {
            enabled: false,
            configured: Boolean(targetName),
            templateName: targetName,
            language: targetLang,
            headerMediaUrl,
            reason: "disabled",
          },
        });
      }

      if (!targetName) {
        return res.status(200).json({
          success: true,
          data: [],
          payment,
          reengagement: {
            enabled: true,
            configured: false,
            templateName: "",
            language: "",
            headerMediaUrl: "",
            reason: "not_configured",
          },
        });
      }

      const matched = (templates || []).find((tpl) => {
        if (tpl.name !== targetName) return false;
        if (targetLang && tpl.language) {
          return tpl.language === targetLang;
        }
        return true;
      });

      if (!matched) {
        return res.status(200).json({
          success: true,
          data: [],
          payment,
          reengagement: {
            enabled: true,
            configured: true,
            templateName: targetName,
            language: targetLang,
            headerMediaUrl,
            reason: "template_unavailable",
          },
        });
      }

      return res.status(200).json({
        success: true,
        data: [matched],
        payment,
        reengagement: {
          enabled: true,
          configured: true,
          templateName: matched.name,
          language: matched.language || targetLang || "en_US",
          headerMediaUrl,
          reason: null,
        },
      });
    }

    return res.status(200).json({ success: true, data: templates || [], payment });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// @desc    Send approved WhatsApp template to an individual lead (Customer Window bypass)
// @route   POST /api/whatsapp/template/send
// @access  Protected
export const sendTemplateToLead = async (req, res) => {
  try {
    const { leadId, templateName, languageCode, variables, parameters, components: customComponents, headerMediaUrl } = req.body;

    if (!leadId) {
      return res.status(400).json({ success: false, message: "leadId is required." });
    }
    if (!templateName) {
      return res.status(400).json({ success: false, message: "templateName is required." });
    }

    const { LeadModel, MessageModel, ConversationModel, UserModel } = getModels(req);
    const lead = await LeadModel.findById(leadId);
    if (!lead) {
      return res.status(404).json({ success: false, message: "Lead not found." });
    }

    const senderRole = req.user?.role;
    const orgId = req.user?.organizationId
      ? req.user.organizationId.toString()
      : req.organization?._id
        ? req.organization._id.toString()
        : null;

    // Sales rep assignment enforcement
    if (senderRole === "sales person") {
      const repId = req.user._id.toString();
      const repName = req.user.name;
      const isAssigned =
        lead.assignedTo?.toString() === repId ||
        (repName && lead.assignedTo === repName);

      if (!isAssigned) {
        return res.status(403).json({
          success: false,
          message:
            "Access denied. You are only authorized to send messages to leads assigned to you.",
        });
      }
    }

    // Enforce Unanswered Lead Follow-up template restriction after the 24-hour window expires
    const isWindowExpired = getLeadServiceWindowExpired(lead);
    let reengagementHeaderMediaUrl = "";
    if (isWindowExpired) {
      const aiSettings = await resolveOrgAiSettings(req, orgId);
      const enabled = aiSettings?.unansweredFollowupEnabled === true;
      const { name: allowedName, language: allowedLang } = parseTemplateKey(
        aiSettings?.unansweredFollowupTemplateName
      );
      reengagementHeaderMediaUrl = String(aiSettings?.unansweredFollowupHeaderMediaUrl || "").trim();

      if (!enabled) {
        return res.status(400).json({
          success: false,
          message:
            "Unanswered Lead Follow-up automation is paused. Enable it in WhatsApp Automations to re-engage leads after the 24-hour window.",
        });
      }
      if (!allowedName) {
        return res.status(400).json({
          success: false,
          message:
            "No template is configured for Unanswered Lead Follow-up. Please select an approved template in WhatsApp Automations.",
        });
      }
      const requestedLang = String(languageCode || "").trim();
      const nameMatches = String(templateName).trim() === allowedName;
      const langMatches = !allowedLang || !requestedLang || requestedLang === allowedLang;
      if (!nameMatches || !langMatches) {
        return res.status(403).json({
          success: false,
          message: `Only the configured Unanswered Lead Follow-up template ("${allowedName}") can be sent after the 24-hour customer service window expires.`,
        });
      }
    }

    // Validate template
    const { WhatsAppTemplate } = req.tenantModels || {};
    const orgIdForWaba = orgId;
    let activeWabaId = req.organization?.whatsappCloudSettings?.isConfigured
      ? String(req.organization.whatsappCloudSettings.wabaId || "").trim()
      : "";
    if (!activeWabaId && orgIdForWaba && mongoose.connection?.readyState === 1) {
      try {
        const waForScope = await findActiveWhatsAppAccount(
          [req.tenantModels?.WAAccount, getMasterModels().WAAccount, WAAccount],
          orgIdForWaba
        );
        if (waForScope?.wabaId) activeWabaId = String(waForScope.wabaId).trim();
      } catch (_) {}
    }

    const templateQuery = { name: templateName };
    if (languageCode) {
      templateQuery.language = languageCode;
    }
    if (activeWabaId) {
      templateQuery.wabaId = activeWabaId;
      templateQuery.isActive = true;
    }

    let templateDoc = null;
    if (WhatsAppTemplate) {
      templateDoc = await WhatsAppTemplate.findOne(templateQuery);
      if (!templateDoc && templateQuery.language) {
        const fallbackQuery = { ...templateQuery };
        delete fallbackQuery.language;
        templateDoc = await WhatsAppTemplate.findOne(fallbackQuery);
      }
    }

    if (!templateDoc) {
      try {
        if (mongoose.connection && mongoose.connection.readyState === 1) {
          const { WhatsAppTemplate: MasterTemplate } = getMasterModels();
          if (MasterTemplate && typeof MasterTemplate.findOne === "function") {
            templateDoc = await MasterTemplate.findOne(templateQuery);
          }
        }
      } catch (_) {}
    }

    if (!templateDoc) {
      return res.status(400).json({
        success: false,
        message: `Template "${templateName}" not found. Please sync templates with Meta.`,
      });
    }

    if (templateDoc.isActive === false) {
      return res.status(400).json({
        success: false,
        message: `Template "${templateDoc.name}" is no longer active on the connected WhatsApp Business Account. Please sync templates and select an active one.`,
      });
    }

    if (activeWabaId && templateDoc.wabaId && templateDoc.wabaId !== activeWabaId) {
      return res.status(400).json({
        success: false,
        message: `Template "${templateDoc.name}" belongs to a previously connected WhatsApp Business Account. Please select a template from the currently connected account.`,
      });
    }

    if (String(templateDoc.status).toUpperCase() !== "APPROVED") {
      return res.status(400).json({
        success: false,
        message: `Template "${templateDoc.name}" is not approved by Meta (current status: ${templateDoc.status}). Only APPROVED templates can be sent.`,
      });
    }

    // Resolve WhatsApp Cloud API account
    let waAccount = null;
    const hasDbConnection = mongoose.connection && mongoose.connection.readyState === 1;
    const AccountModel = req.tenantModels?.WAAccount || (hasDbConnection ? WAAccount : null);
    if (orgId && AccountModel && typeof AccountModel.findOne === "function") {
      try {
        waAccount = await findActiveWhatsAppAccount(
          [AccountModel, getMasterModels().WAAccount, WAAccount], orgId
        );
      } catch (_) {}
    }

    let phoneNumberId = waAccount?.phoneNumberId;
    let encryptedToken = waAccount?.accessTokenEncrypted;

    if (!phoneNumberId || !encryptedToken) {
      const org = req.organization || (orgId && hasDbConnection ? await getMasterModels().Organization.findById(orgId).lean() : null);
      if (org?.whatsappCloudSettings?.isConfigured && org.whatsappCloudSettings.phoneNumberId) {
        phoneNumberId = org.whatsappCloudSettings.phoneNumberId;
        encryptedToken = org.whatsappCloudSettings.accessTokenEncrypted;
      }
    }

    if (!phoneNumberId || !encryptedToken) {
      return res.status(400).json({
        success: false,
        message: "No active WhatsApp Cloud API connection found for this organization. Please connect your WhatsApp Business account via Meta Embedded Signup.",
      });
    }

    const accessToken = decryptApiKey(encryptedToken);

    // Map components / variables
    let metaComponents = [];
    if (Array.isArray(customComponents) && customComponents.length > 0) {
      metaComponents = customComponents;
    } else {
      const mediaHeaderComp = findMediaHeaderComponent(templateDoc);
      const effectiveHeaderMediaUrl = String(
        headerMediaUrl || (isWindowExpired ? reengagementHeaderMediaUrl : "") || ""
      ).trim();

      if (mediaHeaderComp && !effectiveHeaderMediaUrl) {
        const formatLabel = String(mediaHeaderComp.format || "IMAGE").toLowerCase();
        return res.status(400).json({
          success: false,
          message: `This template requires a header ${formatLabel} URL. Provide one or configure it in WhatsApp Automations.`,
        });
      }

      if (effectiveHeaderMediaUrl) {
        const mediaType = mediaHeaderComp
          ? String(mediaHeaderComp.format || "IMAGE").toLowerCase()
          : "image";
        metaComponents.push({
          type: "header",
          parameters: [
            {
              type: mediaType,
              [mediaType]: { link: effectiveHeaderMediaUrl },
            },
          ],
        });
      }

      let paramsArray = [];
      if (Array.isArray(variables)) {
        paramsArray = variables;
      } else if (Array.isArray(parameters)) {
        paramsArray = parameters;
      } else if (typeof variables === "object" && variables !== null) {
        const keys = Object.keys(variables).sort((a, b) => Number(a) - Number(b));
        paramsArray = keys.map((k) => variables[k]);
      }

      const bodyCompForCount = templateDoc.components?.find(
        (c) => String(c.type).toUpperCase() === "BODY"
      );
      let expectedBodyParamCount = null;
      if (typeof bodyCompForCount?.text === "string") {
        const matches = bodyCompForCount.text.match(/\{\{(\d+)\}\}/g) || [];
        expectedBodyParamCount = new Set(matches.map((m) => m.replace(/\D/g, ""))).size;
      } else if (typeof templateDoc.variableCount === "number") {
        expectedBodyParamCount = templateDoc.variableCount;
      } else if (Array.isArray(templateDoc.variableNames)) {
        expectedBodyParamCount = templateDoc.variableNames.length;
      }

      if (expectedBodyParamCount === 0) {
        paramsArray = [];
      } else if (
        expectedBodyParamCount !== null &&
        paramsArray.length > expectedBodyParamCount
      ) {
        paramsArray = paramsArray.slice(0, expectedBodyParamCount);
      } else if (
        paramsArray.length === 0 &&
        (expectedBodyParamCount === 1 ||
          templateDoc.variableCount === 1 ||
          templateDoc.variableNames?.length === 1)
      ) {
        paramsArray = [lead.name || "Customer"];
      }

      if (paramsArray.length > 0) {
        metaComponents.push({
          type: "body",
          parameters: paramsArray.map((val) => ({
            type: "text",
            text: String(val ?? ""),
          })),
        });
      }
    }

    // Build human-readable text for chat message
    let renderedText = "";
    const bodyComp = templateDoc.components?.find((c) => String(c.type).toUpperCase() === "BODY");
    if (bodyComp?.text) {
      renderedText = bodyComp.text;
      const bodyParams = metaComponents.find((c) => String(c.type).toLowerCase() === "body")?.parameters || [];
      bodyParams.forEach((param, idx) => {
        const placeholder = new RegExp(`\\{\\{?${idx + 1}\\}?\\}`, "g");
        renderedText = renderedText.replace(placeholder, param.text || "");
      });
    } else {
      renderedText = `[Template: ${templateDoc.name}]`;
    }

    const recipientPhone = toInternationalPhone(lead.phoneNormalized || lead.phone);
    const now = new Date();

    // Stage and pre-validate message record before calling Meta to prevent sending if DB/schema invalid
    const stagedMessage = new MessageModel({
      messageId: `pending_${Date.now()}`,
      leadId,
      sender: req.user?.name || "Agent",
      senderName: req.user?.name || "Agent",
      direction: "outgoing",
      messageType: "template",
      text: renderedText,
      timestamp: now,
      source: "cloud_api",
      status: "sending",
      salesRepId: waAccount?.userId || (senderRole === "sales person" ? req.user._id : null),
      rawPayload: {
        template: templateDoc.name,
        components: metaComponents,
      },
    });

    if (typeof stagedMessage.validateSync === "function") {
      const validationErr = stagedMessage.validateSync();
      if (validationErr) {
        return res.status(400).json({
          success: false,
          message: `Failed to prepare template message: ${validationErr.message}`,
        });
      }
    }

    // Send through Meta
    let sendResult;
    try {
      sendResult = await sendTemplateMessage({
        phoneNumberId,
        accessToken,
        toPhone: recipientPhone,
        templateName: templateDoc.name,
        languageCode: languageCode || templateDoc.language || "en_US",
        components: metaComponents,
      });
    } catch (metaErr) {
      console.error("[sendTemplateToLead] Meta API send error:", metaErr);
      const metaMsg = metaErr.meta?.message || metaErr.message || "Meta failed to send template message.";
      return res.status(400).json({
        success: false,
        message: `Meta error: ${metaMsg}`,
        error: metaErr.meta || null,
      });
    }

    // Persist outgoing message in tenant DB with Meta messageId
    stagedMessage.messageId = sendResult.metaMessageId || `out_template_${Date.now()}`;
    stagedMessage.wamid = sendResult.metaMessageId || null;
    stagedMessage.status = "sent";
    stagedMessage.rawPayload = {
      template: templateDoc.name,
      metaMessageId: sendResult.metaMessageId,
      components: metaComponents,
    };
    const messageRecord = typeof stagedMessage.save === "function" ? await stagedMessage.save() : stagedMessage;

    // Update conversation
    await ConversationModel.findOneAndUpdate(
      { leadId },
      {
        lastMessage: renderedText,
        lastMessageTime: now,
      },
      { upsert: true }
    );

    // Socket.io live updates
    const io = getIO();
    if (io) {
      io.to(leadId.toString()).emit("new_message", messageRecord);
      if (orgId) {
        io.to(`org_${orgId}`).emit("conversation_updated", {
          leadId,
          lastMessage: renderedText,
          lastMessageTime: now,
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: "Template sent successfully",
      data: messageRecord,
    });
  } catch (error) {
    console.error("[sendTemplateToLead error]:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to send template message",
    });
  }
};

/**
 * Helper to resolve active WABA ID for an organization
 */
const resolveActiveWabaId = async (req, orgId) => {
  let activeWabaId = req.organization?.whatsappCloudSettings?.isConfigured
    ? String(req.organization.whatsappCloudSettings.wabaId || "").trim()
    : "";

  if (!activeWabaId && orgId && mongoose.connection?.readyState === 1) {
    try {
      const waForScope = await findActiveWhatsAppAccount(
        [req.tenantModels?.WAAccount, getMasterModels().WAAccount, WAAccount],
        orgId
      );
      if (waForScope?.wabaId) activeWabaId = String(waForScope.wabaId).trim();
    } catch (_) {}
  }

  return activeWabaId;
};

/**
 * Helper to extract expected body variable count from a template document
 */
const getTemplateBodyVarCount = (templateDoc) => {
  const bodyComp = templateDoc?.components?.find(
    (c) => String(c.type || "").toUpperCase() === "BODY"
  );
  if (typeof bodyComp?.text === "string") {
    const matches = bodyComp.text.match(/\{\{(\d+)\}\}/g) || [];
    return new Set(matches.map((m) => m.replace(/\D/g, ""))).size;
  }
  if (typeof templateDoc?.variableCount === "number") {
    return templateDoc.variableCount;
  }
  if (Array.isArray(templateDoc?.variableNames)) {
    return templateDoc.variableNames.length;
  }
  return 0;
};

// @desc    List approved WhatsApp templates for an organization's external panel (Webhook API)
// @route   GET /api/whatsapp/webhook/templates
// @access  Webhook (x-webhook-secret / x-api-key)
export const getApprovedTemplatesForWebhook = async (req, res) => {
  try {
    const orgId = req.organization?._id?.toString() || req.user?.organizationId?.toString() || null;
    if (!orgId) {
      return res.status(401).json({
        success: false,
        code: "WEBHOOK_AUTH_REQUIRED",
        message: "Valid Organization Webhook Secret is required in the 'x-webhook-secret' header.",
      });
    }

    const activeWabaId = await resolveActiveWabaId(req, orgId);
    if (!activeWabaId) {
      return res.status(200).json({
        success: true,
        message:
          "WhatsApp Business Account is not connected yet. Please connect your WhatsApp Business Account in CRM Settings before fetching templates.",
        count: 0,
        data: [],
      });
    }

    const { WhatsAppTemplate } = req.tenantModels || {};
    const filter = {
      status: "APPROVED",
      wabaId: activeWabaId,
      isActive: true,
    };

    let templates = [];
    if (WhatsAppTemplate && typeof WhatsAppTemplate.find === "function") {
      templates = await WhatsAppTemplate.find(filter)
        .select("wabaId name language category components variableCount variableNames status isActive")
        .sort({ name: 1 })
        .lean();
    }

    if ((!templates || templates.length === 0) && mongoose.connection?.readyState === 1) {
      try {
        const { WhatsAppTemplate: MasterTpl } = getMasterModels();
        if (MasterTpl && typeof MasterTpl.find === "function") {
          templates = await MasterTpl.find(filter)
            .select("wabaId name language category components variableCount variableNames status isActive")
            .sort({ name: 1 })
            .lean();
        }
      } catch (_) {}
    }

    const formatted = (templates || []).map((tpl) => {
      const headerComp = tpl.components?.find(
        (c) => String(c.type || "").toUpperCase() === "HEADER"
      );
      const bodyComp = tpl.components?.find(
        (c) => String(c.type || "").toUpperCase() === "BODY"
      );
      const footerComp = tpl.components?.find(
        (c) => String(c.type || "").toUpperCase() === "FOOTER"
      );
      const buttonsComp = tpl.components?.find(
        (c) => String(c.type || "").toUpperCase() === "BUTTONS"
      );
      const headerFormat = headerComp ? String(headerComp.format || "TEXT").toUpperCase() : "NONE";
      const requiresHeaderMedia = ["IMAGE", "VIDEO", "DOCUMENT"].includes(headerFormat);

      return {
        name: tpl.name,
        language: tpl.language || "en_US",
        category: tpl.category,
        headerFormat,
        requiresHeaderMedia,
        bodyText: bodyComp?.text || "",
        footerText: footerComp?.text || "",
        variableCount: getTemplateBodyVarCount(tpl),
        variableNames: Array.isArray(tpl.variableNames) ? tpl.variableNames : [],
        buttons: Array.isArray(buttonsComp?.buttons) ? buttonsComp.buttons : [],
      };
    });

    return res.status(200).json({
      success: true,
      message:
        formatted.length > 0
          ? `Found ${formatted.length} approved WhatsApp template(s) ready to send.`
          : "No approved templates found. Create or sync templates in CRM → WhatsApp Templates.",
      count: formatted.length,
      data: formatted,
    });
  } catch (err) {
    console.error("[getApprovedTemplatesForWebhook error]:", err);
    return res.status(500).json({
      success: false,
      code: "TEMPLATES_FETCH_FAILED",
      message: "Unable to load approved WhatsApp templates right now. Please try again.",
    });
  }
};

// @desc    Send an approved WhatsApp template (text, image, video, or document header) via Webhook API
// @route   POST /api/whatsapp/webhook/send-template
// @access  Webhook (x-webhook-secret / x-api-key)
export const sendTemplateByWebhook = async (req, res) => {
  try {
    const orgId = req.organization?._id?.toString() || req.user?.organizationId?.toString() || null;
    if (!orgId) {
      return res.status(401).json({
        success: false,
        code: "WEBHOOK_AUTH_REQUIRED",
        message: "Valid Organization Webhook Secret is required in the 'x-webhook-secret' header.",
      });
    }

    const {
      phone,
      phoneNumber,
      mobile,
      to,
      leadId,
      templateName,
      languageCode,
      language,
      variables,
      parameters,
      components: customComponents,
      headerMediaUrl,
      documentUrl,
      fileUrl,
      headerFileName,
      fileName,
      recipientName,
      name,
      createLeadIfMissing = true,
      senderName,
    } = req.body || {};

    const rawPhone = String(phone || phoneNumber || mobile || to || "").trim();
    const effectiveTemplateName = String(templateName || "").trim();
    const effectiveLanguage = String(languageCode || language || "").trim();

    if (!rawPhone && !leadId) {
      return res.status(400).json({
        success: false,
        code: "RECIPIENT_REQUIRED",
        message: "Please provide the recipient's 'phone' number (or an existing 'leadId').",
      });
    }

    if (!effectiveTemplateName) {
      return res.status(400).json({
        success: false,
        code: "TEMPLATE_NAME_REQUIRED",
        message:
          "Please provide 'templateName' (an approved template from GET /api/whatsapp/webhook/templates).",
      });
    }

    const cleanDigits = rawPhone.replace(/\D/g, "");
    const last10Digits = cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;

    if (rawPhone && cleanDigits.length < 7) {
      return res.status(400).json({
        success: false,
        code: "INVALID_PHONE",
        message: "Please provide a valid phone number with at least 7 digits (e.g. '9876543210' or '919876543210').",
      });
    }

    const { LeadModel, MessageModel, ConversationModel } = getModels(req);
    if (!LeadModel || !MessageModel || !ConversationModel) {
      return res.status(500).json({
        success: false,
        code: "TENANT_DB_UNAVAILABLE",
        message: "Organization database is temporarily unavailable. Please try again.",
      });
    }

    // 1. Locate existing lead by leadId or phone number
    let lead = null;
    let leadCreated = false;

    if (leadId && mongoose.Types.ObjectId.isValid(leadId)) {
      lead = await LeadModel.findById(leadId);
    }

    if (!lead && rawPhone) {
      const orConditions = [
        { phone: rawPhone },
        { phone: cleanDigits },
        { phoneNormalized: last10Digits },
      ];
      if (last10Digits.length >= 7) {
        orConditions.push({ phone: new RegExp(last10Digits + "$") });
      }
      lead = await LeadModel.findOne({ $or: orConditions });
    }

    // 2. Auto-create lead with default status "Converted" if missing and createLeadIfMissing !== false
    if (!lead) {
      if (createLeadIfMissing === false) {
        return res.status(404).json({
          success: false,
          code: "LEAD_NOT_FOUND",
          message:
            "No lead found with this phone number. Omit 'createLeadIfMissing' (or set it to true) to automatically create the lead with status 'Converted'.",
        });
      }

      if (!rawPhone) {
        return res.status(404).json({
          success: false,
          code: "LEAD_NOT_FOUND",
          message: "No lead found for the provided 'leadId'. Pass a valid 'phone' number to create a new lead.",
        });
      }

      lead = await LeadModel.create({
        name: String(recipientName || name || "").trim() || `Contact ${last10Digits}`,
        phone: cleanDigits.length === 10 ? cleanDigits : rawPhone,
        phoneNormalized: last10Digits,
        status: "Converted",
        source: "WhatsApp Template Webhook",
        notes: `Lead auto-created via WhatsApp template webhook (${effectiveTemplateName}).`,
        joinedAt: new Date(),
      });
      leadCreated = true;
    }

    // 3. Validate template against organization's connected WABA
    const activeWabaId = await resolveActiveWabaId(req, orgId);
    const { WhatsAppTemplate } = req.tenantModels || {};

    const templateQuery = { name: effectiveTemplateName };
    if (effectiveLanguage) {
      templateQuery.language = effectiveLanguage;
    }
    if (activeWabaId) {
      templateQuery.wabaId = activeWabaId;
      templateQuery.isActive = true;
    }

    let templateDoc = null;
    if (WhatsAppTemplate && typeof WhatsAppTemplate.findOne === "function") {
      templateDoc = await WhatsAppTemplate.findOne(templateQuery);
      if (!templateDoc && templateQuery.language) {
        const fallbackQuery = { ...templateQuery };
        delete fallbackQuery.language;
        templateDoc = await WhatsAppTemplate.findOne(fallbackQuery);
      }
    }

    if (!templateDoc && mongoose.connection?.readyState === 1) {
      try {
        const { WhatsAppTemplate: MasterTemplate } = getMasterModels();
        if (MasterTemplate && typeof MasterTemplate.findOne === "function") {
          templateDoc = await MasterTemplate.findOne(templateQuery);
          if (!templateDoc && templateQuery.language) {
            const fallbackQuery = { ...templateQuery };
            delete fallbackQuery.language;
            templateDoc = await MasterTemplate.findOne(fallbackQuery);
          }
        }
      } catch (_) {}
    }

    if (!templateDoc) {
      return res.status(400).json({
        success: false,
        code: "TEMPLATE_NOT_FOUND",
        message: `Template "${effectiveTemplateName}" was not found for your connected WhatsApp Business Account. Call GET /api/whatsapp/webhook/templates to see available approved templates, or sync templates in CRM.`,
      });
    }

    if (templateDoc.isActive === false) {
      return res.status(400).json({
        success: false,
        code: "TEMPLATE_INACTIVE",
        message: `Template "${templateDoc.name}" is no longer active on your WhatsApp Business Account. Please sync templates in CRM and choose an active template.`,
      });
    }

    if (activeWabaId && templateDoc.wabaId && templateDoc.wabaId !== activeWabaId) {
      return res.status(400).json({
        success: false,
        code: "TEMPLATE_WABA_MISMATCH",
        message: `Template "${templateDoc.name}" belongs to a previously connected WhatsApp Business Account. Please select a template from your currently connected account.`,
      });
    }

    if (String(templateDoc.status).toUpperCase() !== "APPROVED") {
      return res.status(400).json({
        success: false,
        code: "TEMPLATE_NOT_APPROVED",
        message: `Template "${templateDoc.name}" cannot be sent because its Meta status is "${templateDoc.status}". Only APPROVED templates can be sent.`,
      });
    }

    // 4. Resolve active WhatsApp Cloud API credentials
    let waAccount = null;
    const hasDbConnection = mongoose.connection && mongoose.connection.readyState === 1;
    const AccountModel = req.tenantModels?.WAAccount || (hasDbConnection ? WAAccount : null);
    if (orgId && AccountModel && typeof AccountModel.findOne === "function") {
      try {
        waAccount = await findActiveWhatsAppAccount(
          [AccountModel, getMasterModels().WAAccount, WAAccount],
          orgId
        );
      } catch (_) {}
    }

    let phoneNumberId = waAccount?.phoneNumberId;
    let encryptedToken = waAccount?.accessTokenEncrypted;

    if (!phoneNumberId || !encryptedToken) {
      const org =
        req.organization ||
        (orgId && hasDbConnection
          ? await getMasterModels().Organization.findById(orgId).lean()
          : null);
      if (org?.whatsappCloudSettings?.isConfigured && org.whatsappCloudSettings.phoneNumberId) {
        phoneNumberId = org.whatsappCloudSettings.phoneNumberId;
        encryptedToken = org.whatsappCloudSettings.accessTokenEncrypted;
      }
    }

    if (!phoneNumberId || !encryptedToken) {
      return res.status(400).json({
        success: false,
        code: "WHATSAPP_NOT_CONNECTED",
        message:
          "No active WhatsApp Cloud API connection found for your organization. Please connect your WhatsApp Business Account in CRM Settings before sending templates.",
      });
    }

    const accessToken = decryptApiKey(encryptedToken);

    // 5. Build Meta components (including DOCUMENT / IMAGE / VIDEO header support)
    let metaComponents = [];
    if (Array.isArray(customComponents) && customComponents.length > 0) {
      metaComponents = customComponents;
    } else {
      const mediaHeaderComp = findMediaHeaderComponent(templateDoc);
      const effectiveHeaderMediaUrl = String(
        headerMediaUrl || documentUrl || fileUrl || ""
      ).trim();
      const effectiveHeaderFileName = String(
        headerFileName || fileName || ""
      ).trim();

      if (mediaHeaderComp && !effectiveHeaderMediaUrl) {
        const formatLabel = String(mediaHeaderComp.format || "DOCUMENT").toUpperCase();
        return res.status(400).json({
          success: false,
          code: "HEADER_MEDIA_REQUIRED",
          message: `Template "${templateDoc.name}" has a ${formatLabel} header and requires a publicly accessible 'headerMediaUrl'${
            formatLabel === "DOCUMENT" ? " (and optional 'headerFileName', e.g. 'Proposal.pdf')" : ""
          }.`,
        });
      }

      if (effectiveHeaderMediaUrl && mediaHeaderComp) {
        if (!/^https?:\/\/\S+$/i.test(effectiveHeaderMediaUrl)) {
          return res.status(400).json({
            success: false,
            code: "INVALID_HEADER_MEDIA_URL",
            message:
              "Please provide a valid publicly accessible 'headerMediaUrl' starting with http:// or https:// (e.g. 'https://example.com/proposal.pdf').",
          });
        }
        const mediaType = String(mediaHeaderComp.format || "DOCUMENT").toLowerCase();
        const mediaObj = { link: effectiveHeaderMediaUrl };
        if (mediaType === "document" && effectiveHeaderFileName) {
          mediaObj.filename = effectiveHeaderFileName;
        }
        metaComponents.push({
          type: "header",
          parameters: [
            {
              type: mediaType,
              [mediaType]: mediaObj,
            },
          ],
        });
      }

      let paramsArray = [];
      if (Array.isArray(variables)) {
        paramsArray = variables;
      } else if (Array.isArray(parameters)) {
        paramsArray = parameters;
      } else if (typeof variables === "object" && variables !== null) {
        const keys = Object.keys(variables).sort((a, b) => Number(a) - Number(b));
        paramsArray = keys.map((k) => variables[k]);
      }

      const expectedBodyParamCount = getTemplateBodyVarCount(templateDoc);
      if (expectedBodyParamCount > 0 && paramsArray.length < expectedBodyParamCount) {
        const varHint =
          Array.isArray(templateDoc.variableNames) && templateDoc.variableNames.length > 0
            ? ` (${templateDoc.variableNames.join(", ")})`
            : "";
        return res.status(400).json({
          success: false,
          code: "MISSING_TEMPLATE_VARIABLES",
          message: `Template "${templateDoc.name}" requires ${expectedBodyParamCount} body variable(s)${varHint}, but ${paramsArray.length} provided. Pass them in the 'variables' array.`,
        });
      }

      if (expectedBodyParamCount === 0) {
        paramsArray = [];
      } else if (paramsArray.length > expectedBodyParamCount) {
        paramsArray = paramsArray.slice(0, expectedBodyParamCount);
      }

      if (paramsArray.length > 0) {
        metaComponents.push({
          type: "body",
          parameters: paramsArray.map((val) => ({
            type: "text",
            text: String(val ?? ""),
          })),
        });
      }
    }

    // 6. Render human-readable text for CRM chat history
    let renderedText = "";
    const bodyComp = templateDoc.components?.find(
      (c) => String(c.type || "").toUpperCase() === "BODY"
    );
    if (bodyComp?.text) {
      renderedText = bodyComp.text;
      const bodyParams =
        metaComponents.find((c) => String(c.type || "").toLowerCase() === "body")?.parameters || [];
      bodyParams.forEach((param, idx) => {
        const placeholder = new RegExp(`\\{\\{?${idx + 1}\\}?\\}`, "g");
        renderedText = renderedText.replace(placeholder, param.text || "");
      });
    } else {
      renderedText = `[Template: ${templateDoc.name}]`;
    }

    const recipientPhone = toInternationalPhone(lead.phoneNormalized || lead.phone || rawPhone);
    const now = new Date();
    const resolvedSenderName = String(
      senderName || req.organization?.name || "Organization Panel"
    ).trim();

    // 7. Dispatch via Meta WhatsApp Cloud API
    let sendResult;
    try {
      sendResult = await sendTemplateMessage({
        phoneNumberId,
        accessToken,
        toPhone: recipientPhone,
        templateName: templateDoc.name,
        languageCode: effectiveLanguage || templateDoc.language || "en_US",
        components: metaComponents,
      });
    } catch (metaErr) {
      console.error("[sendTemplateByWebhook] Meta API send error:", metaErr);
      if (isMetaPaymentError(metaErr)) {
        return res.status(402).json({
          success: false,
          code: "META_PAYMENT_REQUIRED",
          message:
            "WhatsApp message could not be sent because there is a billing or payment method issue in Meta Business Manager. Please add or verify your payment method in Meta Business Suite → Billing & Payments and try again.",
          metaError: metaErr.meta || null,
        });
      }

      const metaMsg =
        metaErr.meta?.userMsg ||
        metaErr.meta?.message ||
        metaErr.message ||
        "Meta failed to send the WhatsApp template message.";
      return res.status(400).json({
        success: false,
        code: "META_SEND_FAILED",
        message: `WhatsApp could not deliver the template message: ${metaMsg}`,
        metaError: metaErr.meta || null,
      });
    }

    // 8. Persist outgoing message and update conversation
    const messageRecord = await MessageModel.create({
      messageId: sendResult.metaMessageId || `out_whk_tpl_${Date.now()}`,
      wamid: sendResult.metaMessageId || null,
      leadId: lead._id,
      sender: resolvedSenderName,
      senderName: resolvedSenderName,
      direction: "outgoing",
      messageType: "template",
      text: renderedText,
      timestamp: now,
      source: "cloud_api",
      status: "sent",
      salesRepId: waAccount?.userId || null,
      rawPayload: {
        via: "webhook",
        template: templateDoc.name,
        language: effectiveLanguage || templateDoc.language || "en_US",
        metaMessageId: sendResult.metaMessageId,
        components: metaComponents,
      },
    });

    await ConversationModel.findOneAndUpdate(
      { leadId: lead._id },
      {
        lastMessage: renderedText,
        lastMessageTime: now,
      },
      { upsert: true }
    );

    // 9. Broadcast real-time update via Socket.IO
    const io = getIO();
    if (io) {
      io.to(lead._id.toString()).emit("new_message", messageRecord);
      io.to(`org_${orgId}`).emit("conversation_updated", {
        leadId: lead._id,
        lastMessage: renderedText,
        lastMessageTime: now,
      });
    }

    return res.status(200).json({
      success: true,
      message: leadCreated
        ? `WhatsApp template "${templateDoc.name}" sent successfully and a new lead was created with status "Converted".`
        : `WhatsApp template "${templateDoc.name}" sent successfully.`,
      data: {
        messageId: messageRecord.messageId,
        wamid: messageRecord.wamid,
        leadId: lead._id,
        leadCreated,
        leadStatus: lead.status,
        phone: recipientPhone,
        templateName: templateDoc.name,
        language: effectiveLanguage || templateDoc.language || "en_US",
        status: "sent",
      },
    });
  } catch (error) {
    console.error("[sendTemplateByWebhook error]:", error);
    return res.status(500).json({
      success: false,
      code: "TEMPLATE_SEND_ERROR",
      message: error.message || "An unexpected error occurred while sending the template message.",
    });
  }
};

/**
 * Marks a WhatsApp conversation as read or unread
 * PATCH /api/whatsapp/conversation/:leadId/read
 */
export const markWhatsappConversationRead = async (req, res) => {
  try {
    const { leadId } = req.params;
    const { unread } = req.body || {};
    const { ConversationModel } = getModels(req);

    if (!ConversationModel) {
      return res.status(500).json({ success: false, message: "Conversation model not available" });
    }

    const newUnreadCount = unread ? 1 : 0;
    const queryConditions = [];
    if (mongoose.Types.ObjectId.isValid(leadId)) {
      queryConditions.push({ leadId });
      queryConditions.push({ _id: leadId });
    } else {
      queryConditions.push({ leadId });
    }

    await ConversationModel.updateMany({ $or: queryConditions }, { $set: { unreadCount: newUnreadCount } });

    const io = req.app.get("io") || getIO();
    const organizationId = req.user?.organizationId || req.organization?._id;
    if (io && organizationId) {
      io.to(`org_${organizationId}`).emit("conversation_read_status", {
        leadId,
        unreadCount: newUnreadCount,
      });
    }

    return res.status(200).json({
      success: true,
      unreadCount: newUnreadCount,
      message: unread ? "Conversation marked as unread" : "Conversation marked as read",
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
