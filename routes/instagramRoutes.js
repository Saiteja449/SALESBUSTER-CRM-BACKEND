import express from "express";
import {
  verifyInstagramWebhook,
  handleInstagramWebhook,
  onboardInstagramAccount,
  getInstagramStatus,
  disconnectInstagramAccount,
  resubscribeInstagramWebhooks,
  syncInstagramCommentsHandler,
  getAutomationRules,
  createAutomationRule,
  updateAutomationRule,
  deleteAutomationRule,
  getInstagramConversations,
  getInstagramMessages,
  markInstagramConversationRead,
  sendInstagramAgentMessage,
  getPagePostsAndEngagement,
  replyToInstagramCommentHandler,
} from "../controllers/instagramController.js";
import { protect, requireCrmAccount, requireManagerOrOwner } from "../middleware/authMiddleware.js";
import { requireChannelAccess } from "../services/channelConnectionService.js";

const router = express.Router();

// Public Webhook endpoints for Meta
router.get("/webhook", verifyInstagramWebhook);
router.post("/webhook", handleInstagramWebhook);

// Protected Account & Status endpoints
router.post("/onboard", protect, requireCrmAccount, requireManagerOrOwner, onboardInstagramAccount);
router.get("/status", protect, requireCrmAccount, getInstagramStatus);
router.post("/disconnect", protect, requireCrmAccount, requireManagerOrOwner, disconnectInstagramAccount);
router.post("/subscribe-webhooks", protect, requireCrmAccount, requireManagerOrOwner, resubscribeInstagramWebhooks);
router.post("/sync-comments", protect, requireCrmAccount, requireManagerOrOwner, requireChannelAccess("instagram"), syncInstagramCommentsHandler);
router.get("/page-posts", protect, requireCrmAccount, getPagePostsAndEngagement);

// Protected Automation Rules CRUD
router.get("/rules", protect, requireCrmAccount, requireManagerOrOwner, getAutomationRules);
router.post("/rules", protect, requireCrmAccount, requireManagerOrOwner, createAutomationRule);
router.put("/rules/:id", protect, requireCrmAccount, requireManagerOrOwner, updateAutomationRule);
router.delete("/rules/:id", protect, requireCrmAccount, requireManagerOrOwner, deleteAutomationRule);

// Protected Unified Inbox Conversation & Message endpoints
router.get("/conversations", protect, requireCrmAccount, getInstagramConversations);
router.get("/conversation/:contactId/messages", protect, requireCrmAccount, getInstagramMessages);
router.patch("/conversation/:contactId/read", protect, requireCrmAccount, markInstagramConversationRead);
router.post("/message/send", protect, requireCrmAccount, requireChannelAccess("instagram"), sendInstagramAgentMessage);
router.post("/comment/reply", protect, requireCrmAccount, requireChannelAccess("instagram"), replyToInstagramCommentHandler);

export default router;
