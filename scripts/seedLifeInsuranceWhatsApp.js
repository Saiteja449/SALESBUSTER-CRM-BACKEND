import dotenv from "dotenv";
import mongoose from "mongoose";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";

dotenv.config();

const parseArg = (flag) => {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
};

const orgEmail = parseArg("--org-email");
const orgId = parseArg("--org-id");
const tenantDbArg = parseArg("--tenant-db") || (!orgEmail && !orgId ? "sb_tenant_suraksha_life_insurance_1e064f" : null);

const CHAT_THREADS = [
  {
    messages: [
      { direction: "incoming", text: "Hi, I saw your ad for a 1 Crore Term Life Insurance plan. Can you share the monthly premium for age 32?" },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: "Hello! For a 32-year-old non-smoker, a ₹1 Crore Term Life cover up to age 65 typically starts around ₹950–₹1,150/month. Are you looking for pure term cover or return of premium?" },
      { direction: "incoming", text: "Pure term cover, and I also want critical illness rider included." },
      { direction: "outgoing", source: "cloud_api_chat", aiGenerated: false, text: "Got it! With a ₹25 Lakh Critical Illness rider, the quote comes to ~₹1,420/month with 80C tax benefits. Shall I schedule a quick 10-minute call with our advisor to finalize your illustration?" },
      { direction: "incoming", text: "Yes, please call me tomorrow around 11 AM." },
    ],
  },
  {
    messages: [
      { direction: "incoming", text: "Hello, looking for a child education & life cover plan for my 4-year-old daughter." },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: "Hi! Our Child Future ULIP combines life protection with market-linked wealth creation for higher education. What annual investment budget are you considering?" },
      { direction: "incoming", text: "Around 1.5 Lakhs per year for 15 years." },
      { direction: "outgoing", source: "cloud_api_chat", aiGenerated: false, text: "At ₹1.5L/year for 15 years, your family gets an immediate ₹15L+ life cover plus waiver-of-premium protection, and tax-free maturity under Section 10(10D). I've shared the benefit illustration PDF—let me know if you'd like to review fund options." },
    ],
  },
  {
    messages: [
      { direction: "incoming", text: "Can you explain how the guaranteed pension / annuity plan works after age 60?" },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: "Sure! You invest during your working years (e.g., 10–15 years) and lock in a guaranteed lifelong monthly pension starting at 60, with 100% purchase price return to your nominee." },
      { direction: "incoming", text: "What if I want joint-life cover for my spouse as well?" },
      { direction: "outgoing", source: "cloud_api_chat", aiGenerated: false, text: "Joint-life annuity is supported—if anything happens to the primary policyholder, your spouse continues receiving 100% of the monthly pension for life. Would you like a customized quote for ₹50,000/month pension?" },
    ],
  },
  {
    messages: [
      { direction: "incoming", text: "Hi, I already have a term plan from work. Do I still need personal life insurance?" },
      { direction: "outgoing", source: "cloud_api_chat", aiGenerated: false, text: "Great question! Employer group cover ends if you switch jobs or retire. A personal Whole Life or Term policy locks in your current age & health rate permanently. Would you like to compare a 99-year Whole Life quote?" },
      { direction: "incoming", text: "Yes, send me the details for 50 Lakh cover." },
    ],
  },
];

async function run() {
  const mongoUri = process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;
  if (!mongoUri) {
    throw new Error("MONGODB_URI_BETA or MONGODB_URI is not set in .env");
  }

  await mongoose.connect(mongoUri);
  console.log("[SeedLifeInsurance] Connected to MongoDB");

  const { Organization } = getMasterModels();
  let orgQuery = null;
  if (orgId) orgQuery = { _id: orgId };
  else if (orgEmail) orgQuery = { email: orgEmail.toLowerCase().trim() };
  else if (tenantDbArg) orgQuery = { tenantDbName: tenantDbArg };

  const org = await Organization.findOne(orgQuery);
  if (!org?.tenantDbName) {
    throw new Error(`Organization not found for ${orgId || orgEmail || tenantDbArg}`);
  }

  const tenantDbName = org.tenantDbName;
  console.log(`[SeedLifeInsurance] Resolved org "${org.name}" (${org._id}) -> tenant DB: ${tenantDbName}`);

  const { User, Lead, Conversation, Message } = getTenantModels(tenantDbName);

  // 1. Grant call_recording_analysis seats to all active sales reps
  const reps = await User.find({ role: "sales person", status: { $ne: "inactive" } }).select("_id name").lean();
  const repIds = reps.map((r) => r._id);

  if (repIds.length > 0) {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 365 * 86400000);
    const quantity = Math.max(5, repIds.length);

    org.callRecordingUserIds = repIds;
    org.callRecordingAssignmentExpiresAt = expiresAt;
    org.addonEntitlements = org.addonEntitlements || [];

    const existingGrant = org.addonEntitlements.find((g) => g.addonId === "call_recording_analysis");
    if (existingGrant) {
      existingGrant.quantity = quantity;
      existingGrant.userIds = repIds;
      existingGrant.startsAt = now;
      existingGrant.expiresAt = expiresAt;
      existingGrant.source = "admin";
    } else {
      org.addonEntitlements.push({
        addonId: "call_recording_analysis",
        quantity,
        userIds: repIds,
        startsAt: now,
        expiresAt,
        source: "admin",
      });
    }
    org.markModified("addonEntitlements");
    await org.save();
    console.log(`[SeedLifeInsurance] Granted call_recording_analysis (${quantity} seats) to ${repIds.length} reps.`);
  } else {
    console.log("[SeedLifeInsurance] No active sales reps found; skipped recording seat grant.");
  }

  // 2. Seed WhatsApp conversations & messages for leads
  const leads = await Lead.find({ phone: { $exists: true, $ne: "" } })
    .sort({ createdAt: -1 })
    .limit(CHAT_THREADS.length * 3)
    .lean();

  if (!leads.length) {
    console.log("[SeedLifeInsurance] No leads with phone numbers found in this tenant DB.");
    await mongoose.disconnect();
    return;
  }

  let seededConversations = 0;
  let seededMessages = 0;

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const thread = CHAT_THREADS[i % CHAT_THREADS.length];
    const cleanPhone = String(lead.phoneNormalized || lead.phone || "").replace(/\D/g, "");
    const baseTime = Date.now() - (leads.length - i) * 3600 * 1000;
    const salesRepId = mongoose.Types.ObjectId.isValid(lead.assignedTo) ? lead.assignedTo : null;

    let lastMsgText = "";
    let lastMsgTime = new Date(baseTime);

    for (let mIdx = 0; mIdx < thread.messages.length; mIdx++) {
      const msg = thread.messages[mIdx];
      const msgTime = new Date(baseTime + mIdx * 4 * 60 * 1000);
      const messageId = `seed_wa_${lead._id}_${mIdx + 1}`;

      const exists = await Message.findOne({ messageId }).lean();
      if (!exists) {
        await Message.create({
          messageId,
          leadId: lead._id,
          contactPhone: cleanPhone,
          sender: msg.direction === "incoming" ? cleanPhone : "crm",
          senderName: msg.direction === "incoming" ? (lead.name || "Customer") : "SalesBuster Advisor",
          direction: msg.direction,
          messageType: "text",
          text: msg.text,
          timestamp: msgTime,
          aiGenerated: Boolean(msg.aiGenerated),
          delivered: true,
          read: true,
          status: "read",
          source: msg.source || (msg.direction === "incoming" ? "cloud_api_chat" : "crm_manual"),
          salesRepId,
        });
        seededMessages++;
      }

      lastMsgText = msg.text;
      lastMsgTime = msgTime;
    }

    const lastIsIncoming = thread.messages.at(-1)?.direction === "incoming";
    await Conversation.findOneAndUpdate(
      { leadId: lead._id, channel: "whatsapp" },
      {
        $set: {
          leadId: lead._id,
          phone: cleanPhone,
          customerName: lead.name || "Customer",
          channel: "whatsapp",
          isLead: true,
          unreadCount: lastIsIncoming ? 1 : 0,
          lastMessage: lastMsgText,
          lastMessageTime: lastMsgTime,
        },
      },
      { upsert: true, new: true }
    );

    await Lead.updateOne(
      { _id: lead._id },
      {
        $set: {
          lastMessage: lastMsgText,
          lastActivity: lastMsgTime,
          hasUnread: lastIsIncoming,
          unreadCount: lastIsIncoming ? 1 : 0,
        },
      }
    );

    seededConversations++;
  }

  console.log(`[SeedLifeInsurance] Done! Seeded/updated ${seededConversations} WhatsApp conversations and ${seededMessages} messages.`);
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[SeedLifeInsurance] Error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
