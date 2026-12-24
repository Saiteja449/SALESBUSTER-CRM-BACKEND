import dotenv from "dotenv";
import mongoose from "mongoose";
import { getTenantModels } from "../services/tenantManager.js";
import { getISTDateString } from "../ai/assistant/dateUtils.js";

dotenv.config();

const EXCLUDED_NAMES = new Set(["vijay", "sahil", "saiteja", "test user"]);
const EXCLUDED_PHONES = new Set(["6303132974", "8758396038", "7288909906", "0000000000"]);

const ORGS = [
  {
    name: "Suraksha Life Insurance",
    tenantDb: "sb_tenant_suraksha_life_insurance_1e064f",
    advisorName: "Suraksha Life Advisor",
    followupOutgoing: (lead) =>
      `Hi ${(lead.name || "there").split(" ")[0]}, following up on your ${lead.service} enquiry. Let us know a convenient time for a quick call or if you'd like the updated illustration.`,
    followupIncoming: () => `Thanks for checking in! Please call me tomorrow around 11 AM to finalize.`,
  },
  {
    name: "Crestview Realty",
    tenantDb: "sb_tenant_crestview_realty_47e3cd",
    advisorName: "Crestview Advisor",
    followupOutgoing: (lead) =>
      `Hi ${(lead.name || "there").split(" ")[0]}, checking in on your ${lead.service} enquiry in ${lead.city || "Hyderabad"}. Weekend site visit slots are open—would you like us to reserve one?`,
    followupIncoming: () => `Yes, please share the cost sheet and reserve a Saturday morning slot.`,
  },
  {
    name: "Bharat Precision Manufacturing",
    tenantDb: "sb_tenant_bharat_precision_manufac_7be6be",
    advisorName: "Bharat Precision Sales",
    followupOutgoing: (lead) =>
      `Hi ${(lead.name || "there").split(" ")[0]}, following up on your ${lead.service} RFQ${lead.company ? ` for ${lead.company}` : ""}. Our engineering team is ready to share the revised quote & sample timeline.`,
    followupIncoming: () => `Received, we'll review internally and confirm sample batch quantities shortly.`,
  },
  {
    name: "Deccan Retreats",
    tenantDb: "sb_tenant_deccan_retreats_cf68a6",
    advisorName: "Deccan Retreats",
    followupOutgoing: (lead) =>
      `Hi ${(lead.name || "there").split(" ")[0]}, following up on your ${lead.service} enquiry near ${lead.city || "Moinabad"}. Weekend dates are filling fast—share your guest count to lock availability!`,
    followupIncoming: () => `Thanks! Checking with our group tonight and will confirm tomorrow morning.`,
  },
];

async function runOrg(orgCfg) {
  const { Lead, Conversation, Message, Followup } = getTenantModels(orgCfg.tenantDb);
  const leads = await Lead.find({}).sort({ createdAt: -1 }).lean();
  const todayStr = getISTDateString(new Date());
  const nowMs = Date.now();

  let newConvs = 0;
  let newMsgs = 0;
  let followupMsgs = 0;
  let aiFollowups = 0;

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const nameLower = String(lead.name || "").trim().toLowerCase();
    const phoneDigits = String(lead.phone || "").replace(/\D/g, "").slice(-10);
    if (EXCLUDED_NAMES.has(nameLower) || EXCLUDED_PHONES.has(phoneDigits)) continue;

    const cleanPhone = String(lead.phoneNormalized || lead.phone || "").replace(/\D/g, "");
    const salesRepId = mongoose.Types.ObjectId.isValid(lead.assignedTo) ? lead.assignedTo : null;
    const leadCreatedStr = getISTDateString(new Date(lead.createdAt || nowMs));
    const isNewToday = leadCreatedStr === todayStr;

    const existingConv = await Conversation.findOne({ leadId: lead._id, channel: "whatsapp" }).lean();

    if (!existingConv) {
      // Seed full conversation for newly added leads
      const baseMs = Math.max(new Date(lead.createdAt || nowMs).getTime() + 60000, nowMs - 3600000);
      const msgs = [
        {
          direction: "incoming",
          source: "cloud_api_chat",
          aiGenerated: false,
          text: `Hi, I'm ${(lead.name || "there").split(" ")[0]}. Interested in ${lead.service}. Please share details.`,
        },
        {
          direction: "outgoing",
          source: "ai_agent",
          aiGenerated: true,
          text: orgCfg.followupOutgoing(lead),
        },
        {
          direction: "incoming",
          source: "cloud_api_chat",
          aiGenerated: false,
          text: orgCfg.followupIncoming(),
        },
      ];

      let lastText = "";
      let lastTime = new Date(baseMs);
      for (let mIdx = 0; mIdx < msgs.length; mIdx++) {
        const msg = msgs[mIdx];
        const msgTime = new Date(Math.min(nowMs - 5000, baseMs + mIdx * 120000));
        const messageId = `seed_20261224_wa_${lead._id}_${mIdx + 1}`;
        const exists = await Message.findOne({ messageId }).lean();
        if (!exists) {
          await Message.create({
            messageId,
            leadId: lead._id,
            contactPhone: cleanPhone,
            sender: msg.direction === "incoming" ? cleanPhone : "crm",
            senderName: msg.direction === "incoming" ? (lead.name || "Customer") : orgCfg.advisorName,
            direction: msg.direction,
            messageType: "text",
            text: msg.text,
            timestamp: msgTime,
            aiGenerated: msg.aiGenerated,
            delivered: true,
            read: true,
            status: "read",
            source: msg.source,
            salesRepId,
          });
          newMsgs++;
        }
        lastText = msg.text;
        lastTime = msgTime;
      }

      await Conversation.findOneAndUpdate(
        { leadId: lead._id, channel: "whatsapp" },
        {
          $set: {
            leadId: lead._id,
            phone: cleanPhone,
            customerName: lead.name || "Customer",
            companyName: lead.company || "",
            channel: "whatsapp",
            isLead: true,
            unreadCount: 1,
            lastMessage: lastText,
            lastMessageTime: lastTime,
          },
        },
        { upsert: true, returnDocument: "after" }
      );
      await Lead.updateOne(
        { _id: lead._id },
        { $set: { lastMessage: lastText, lastActivity: lastTime, hasUnread: true, unreadCount: 1 } }
      );
      newConvs++;
    } else if (!isNewToday && ["Follow Up", "Price Issue", "Missed Call", "Not Attended"].includes(lead.status) && followupMsgs < 20) {
      // Append a fresh follow-up WhatsApp message to existing active leads
      const msgId = `seed_20261224_fu_${lead._id}`;
      const exists = await Message.findOne({ messageId: msgId }).lean();
      if (!exists) {
        const msgText = orgCfg.followupOutgoing(lead);
        const msgTime = new Date(nowMs - (i % 15) * 60000);
        await Message.create({
          messageId: msgId,
          leadId: lead._id,
          contactPhone: cleanPhone,
          sender: "crm",
          senderName: orgCfg.advisorName,
          direction: "outgoing",
          messageType: "text",
          text: msgText,
          timestamp: msgTime,
          aiGenerated: true,
          delivered: true,
          read: true,
          status: "read",
          source: "ai_agent",
          salesRepId,
        });
        await Conversation.updateOne(
          { _id: existingConv._id },
          { $set: { lastMessage: msgText, lastMessageTime: msgTime } }
        );
        await Lead.updateOne(
          { _id: lead._id },
          { $set: { lastMessage: msgText, lastActivity: msgTime } }
        );
        followupMsgs++;
      }
    }

    // Seed AI Follow-ups for new leads or active leads (cap 15 per org)
    if (aiFollowups < 15 && ["Follow Up", "Price Issue", "Missed Call", "New"].includes(lead.status)) {
      const key = `seed_20261224_ai_fu_${lead._id}`;
      const exists = await Followup.findOne({ callFollowupKey: key }).lean();
      if (!exists) {
        await Followup.create({
          callFollowupKey: key,
          leadId: lead._id,
          leadName: lead.name,
          type: i % 3 === 0 ? "WhatsApp" : "Call",
          date: getISTDateString(new Date(nowMs + (aiFollowups % 3) * 86400000)),
          time: `${10 + (aiFollowups % 7)}:30`,
          priority: lead.priority || "High",
          notes: `AI Agent follow-up for ${lead.service}: follow up on callback & quote shared on WhatsApp.`,
          author: "AI Agent",
          done: false,
        });
        aiFollowups++;
      }
    }
  }

  console.log(
    `[${orgCfg.name}] newConvs=${newConvs}, newMsgs=${newMsgs}, existingFollowupMsgs=${followupMsgs}, aiFollowups=${aiFollowups}`
  );
}

async function main() {
  const mongoUri = process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI_BETA or MONGODB_URI is not set in .env");

  await mongoose.connect(mongoUri);
  console.log("[UpdateAllOrgs] Connected to MongoDB");

  for (const orgCfg of ORGS) {
    await runOrg(orgCfg);
  }

  console.log("[UpdateAllOrgs] Done!");
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error("[UpdateAllOrgs] Error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
