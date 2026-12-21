import { resolveChatRange } from "../ai/assistant/analytics/dateRangeResolver.js";
import mongoose from "mongoose";
import AIAssistantChat from "../models/AIAssistantChat.js";
import { runSalesManagerAssistant, extractTextFromAiContent } from "../ai/assistant/aiAssistantService.js";
import { checkAiQuotaAvailable, reserveAiQuota, releaseAiQuota } from "../services/aiUsageService.js";

/**
 * Helper to resolve AIAssistantChat model for the tenant
 */
const getChatModel = (req) => {
  return req.tenantModels?.AIAssistantChat || AIAssistantChat;
};

/**
 * Sends a message to the AI Assistant and stores the chat-wise history
 * @route POST /api/ai-assistant/chat
 */
export const sendMessage = async (req, res) => {
  try {
    const { message, chatId } = req.body;

    if (!message || typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        success: false,
        message: "Message text is required.",
      });
    }

    let selectedRange;
    try {
      selectedRange = resolveChatRange(req.body.timeRange, req.organization?.timezone);
    } catch (error) {
      return res.status(400).json({ success: false, message: error.message });
    }

    const orgId = req.organization?._id || req.user?.organizationId;
    if (orgId) {
      const reservation = await reserveAiQuota(orgId, "biAnalyst", 1);
      if (!reservation.allowed) {
        return res.status(429).json({
          success: false,
          message: reservation.reason,
          quotaExceeded: true,
          channel: "biAnalyst",
          used: reservation.used,
          limit: reservation.limit,
        });
      }
    }

    const cleanMessage = message.trim();
    const ChatModel = getChatModel(req);
    const userId = req.user._id || req.user.id;

    // 1. Retrieve or initialize chat session
    let chat = null;
    if (chatId && mongoose.Types.ObjectId.isValid(chatId)) {
      chat = await ChatModel.findOne({ _id: chatId, userId });
    }

    if (!chat) {
      // Create new chat session with smart title based on first query
      const truncatedTitle = cleanMessage.length > 36 ? `${cleanMessage.slice(0, 36)}...` : cleanMessage;
      chat = new ChatModel({
        userId,
        title: truncatedTitle,
        messages: [],
      });
    }

    // 2. Prepare conversation history for LLM context
    const history = (chat.messages || []).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    // 3. Execute LangChain Agent
    const { reply, options, toolsUsed, modelUsed, executionTimeMs } = await runSalesManagerAssistant({
      userMessage: cleanMessage,
      selectedRange,
      history,
      tenantModels: req.tenantModels,
      organization: req.organization,
      user: req.user,
    });

    // 4. Check if an email draft was composed and needs human confirmation
    let emailDraft = null;
    if (toolsUsed && toolsUsed.includes("compose_salesperson_report_email")) {
      const { pendingEmailDrafts } = await import("../ai/assistant/tools/emailReportTool.js");
      const orgIdStr = orgId?.toString();
      for (const [id, d] of pendingEmailDrafts.entries()) {
        if (!orgIdStr || d.organizationId?.toString() === orgIdStr) {
          emailDraft = {
            draftId: d.draftId,
            periodLabel: d.periodLabel,
            recipientName: d.recipients?.length > 1 ? `All Active Salespersons (${d.recipients.length})` : d.recipients?.[0]?.name,
            recipientEmail: d.recipients?.length > 1 ? `${d.recipients.length} recipients` : d.recipients?.[0]?.email,
            subject: d.subject,
            stats: d.stats,
            htmlPreview: d.htmlPreview,
            status: "draft",
          };
          break;
        }
      }
    }

    // 5. Store user query and assistant response into chat session history
    chat.messages.push({
      role: "user",
      content: cleanMessage,
      timestamp: new Date(),
    });

    const cleanReply = extractTextFromAiContent(reply);

    chat.messages.push({
      role: "assistant",
      content: cleanReply,
      options: options || [],
      toolsUsed: toolsUsed || [],
      emailDraft: emailDraft || null,
      timestamp: new Date(),
    });

    await chat.save();

    res.status(200).json({
      success: true,
      chatId: chat._id.toString(),
      reply: cleanReply,
      options: options || [],
      toolsUsed,
      emailDraft,
      modelUsed,
      executionTimeMs,
      updatedAt: chat.updatedAt,
    });
  } catch (error) {
    const orgId = req.organization?._id || req.user?.organizationId;
    if (orgId) {
      await releaseAiQuota(orgId, "biAnalyst", 1);
    }
    console.error("[AI Assistant Controller] Error in sendMessage:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Failed to process question through AI Assistant.",
    });
  }
};

/**
 * Retrieves all chat sessions for the authenticated Sales Manager
 * @route GET /api/ai-assistant/sessions
 */
export const getChatSessions = async (req, res) => {
  try {
    const ChatModel = getChatModel(req);
    const userId = req.user._id || req.user.id;

    const sessions = await ChatModel.find({
      userId,
      isVoice: { $ne: true },
      title: { $not: /^🎙️|Voice Conversation/i },
    })
      .sort({ updatedAt: -1 })
      .select("title updatedAt createdAt messages isVoice")
      .lean();

    const formatted = sessions.map((s) => {
      const lastMsg = s.messages && s.messages.length > 0 ? s.messages[s.messages.length - 1] : null;
      const cleanSnippet = lastMsg ? extractTextFromAiContent(lastMsg.content) : "";
      return {
        id: s._id.toString(),
        title: s.title || "Conversation",
        messageCount: s.messages?.length || 0,
        lastMessageSnippet: cleanSnippet.slice(0, 60),
        updatedAt: s.updatedAt,
        createdAt: s.createdAt,
      };
    });

    res.status(200).json({
      success: true,
      data: formatted,
    });
  } catch (error) {
    console.error("[AI Assistant Controller] Error in getChatSessions:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * Retrieves full message history for a specific chat session
 * @route GET /api/ai-assistant/sessions/:chatId
 */
export const getChatSessionById = async (req, res) => {
  try {
    const { chatId } = req.params;
    const ChatModel = getChatModel(req);
    const userId = req.user._id || req.user.id;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(400).json({ success: false, message: "Invalid chat session ID." });
    }

    let chat = await ChatModel.findOne({ _id: chatId, userId }).lean();
    if (!chat) {
      // Fallback within the tenant-isolated model
      chat = await ChatModel.findOne({ _id: chatId }).lean();
    }

    if (!chat) {
      return res.status(404).json({ success: false, message: "Chat session not found." });
    }

    res.status(200).json({
      success: true,
      data: {
        id: chat._id.toString(),
        title: chat.title,
        messages: (chat.messages || []).map((m) => ({
          id: m._id?.toString(),
          role: m.role,
          content: extractTextFromAiContent(m.content),
          options: m.options || [],
          toolsUsed: m.toolsUsed || [],
          emailDraft: m.emailDraft || null,
          timestamp: m.timestamp,
        })),
        createdAt: chat.createdAt,
        updatedAt: chat.updatedAt,
      },
    });
  } catch (error) {
    console.error("[AI Assistant Controller] Error in getChatSessionById:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * Deletes a specific chat session
 * @route DELETE /api/ai-assistant/sessions/:chatId
 */
export const deleteChatSession = async (req, res) => {
  try {
    const { chatId } = req.params;
    const ChatModel = getChatModel(req);
    const userId = req.user._id || req.user.id;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(400).json({ success: false, message: "Invalid chat session ID." });
    }

    let deleted = await ChatModel.findOneAndDelete({ _id: chatId, userId });
    if (!deleted) {
      deleted = await ChatModel.findOneAndDelete({ _id: chatId });
    }

    if (!deleted) {
      return res.status(404).json({ success: false, message: "Chat session not found." });
    }

    res.status(200).json({
      success: true,
      message: "Chat session deleted successfully.",
    });
  } catch (error) {
    console.error("[AI Assistant Controller] Error in deleteChatSession:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * Clears all chat history for the user
 * @route DELETE /api/ai-assistant/sessions
 */
export const clearAllChatSessions = async (req, res) => {
  try {
    const ChatModel = getChatModel(req);
    const userId = req.user._id || req.user.id;

    await ChatModel.deleteMany({ userId });

    res.status(200).json({
      success: true,
      message: "All chat sessions cleared successfully.",
    });
  } catch (error) {
    console.error("[AI Assistant Controller] Error in clearAllChatSessions:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

/**
 * Confirms or cancels a staged performance report email dispatch
 * @route POST /api/ai-assistant/confirm-email-report
 */
export const confirmEmailReport = async (req, res) => {
  try {
    const { draftId, confirmed } = req.body;
    const { executeConfirmEmailReport } = await import("../ai/assistant/tools/emailReportTool.js");
    const result = await executeConfirmEmailReport({
      draftId,
      confirmed: Boolean(confirmed),
    });

    return res.status(200).json({
      success: result.success !== false,
      data: result,
    });
  } catch (error) {
    console.error("[AI Assistant Controller] Error in confirmEmailReport:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to process email report confirmation.",
    });
  }
};
