import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";
import { getISTDateString } from "../ai/assistant/dateUtils.js";

dotenv.config();

const parseArg = (flag) => {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
};

const tenantDbArg = parseArg("--tenant-db") || "sb_tenant_deccan_retreats_cf68a6";

function buildFarmhouseThread(lead) {
  const firstName = (lead.name || "there").split(" ")[0];
  const area = lead.city || "Moinabad";
  const service = lead.service || "Farmhouse Rentals & Staycations";
  const status = lead.status || "Follow Up";

  if (service === "Day Outings") {
    return [
      { direction: "incoming", text: `Hi, I'm ${firstName}. Looking for a farmhouse day outing near ${area} for our group of 18.` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! We have private pool farmhouses near ${area} for non-overnight day trips with lawns, music, and barbecue. Which date are you planning?` },
      { direction: "incoming", text: "This Sunday. Please share day outing timings and total cost." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Booking confirmed, ${firstName}! Location pin and house rules have been sent.`
          : `Our team will confirm the exact day-outing slot and rate for ${area} shortly. What's a good time for a quick call?`,
      },
    ];
  }

  if (service === "Party & Event Venues") {
    return [
      { direction: "incoming", text: `Hello, we need a farmhouse lawn near ${area} for a birthday / reception of around 250 guests.` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hi ${firstName}! Our event venues feature large lawns, private pools, music systems, rain dance, and bonfire options. What date and preferred area do you have in mind?` },
      { direction: "incoming", text: "Next month on a Saturday. Can we arrange custom decoration and catering?" },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Venue locked in for your celebration, ${firstName}! Welcome to Deccan Retreats.`
          : `Our event advisor will confirm music hours, catering permissions, and venue pricing for your date.`,
      },
    ];
  }

  if (service === "Corporate Outings & Team Retreats") {
    return [
      { direction: "incoming", text: `Hi, I'm ${firstName}. Looking to book a corporate team outing for 45 employees near ${area}.` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! Deccan Retreats arranges full-day corporate retreats with team-building activities, catering coordination, and GST invoicing. What date are you targeting?` },
      { direction: "incoming", text: "Next Friday. Please share package details and confirm GST billing." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Confirmed! Your corporate retreat itinerary and GST invoice details have been emailed.`
          : `GST billing is supported for corporate bookings. Our advisor will call you with custom packages for 45 guests.`,
      },
    ];
  }

  return [
    { direction: "incoming", text: `Hi, I'm ${firstName}. Looking for a private pool farmhouse staycation near ${area} for a weekend.` },
    { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! Our 3–5 bedroom pool farmhouses near ${area} host 15–20 guests (check-in 2:00 PM, check-out 11:00 AM, refundable ₹5,000 deposit). Rates start from ₹16,000/night (subject to date).` },
    { direction: "incoming", text: status === "Price Issue" ? "Saturday rate feels a bit high. Do you have a better deal for Friday night?" : "Please share photos and availability for this Saturday." },
    {
      direction: "outgoing",
      source: "cloud_api_chat",
      aiGenerated: false,
      text: status === "Price Issue"
        ? `Yes! Friday and weekday staycations are typically 25% lower with the same pool & amenities. Shall I hold a Friday slot?`
        : status === "Converted"
        ? `Booking confirmed, ${firstName}! Address pin, check-in instructions, and house rules sent.`
        : `Shared matching pool farmhouse options in ${area}! Let us know a good time for a call to finalize.`,
    },
    ...(status === "Follow Up" || status === "Missed Call" ? [{ direction: "incoming", text: "Please call me tomorrow morning to confirm availability." }] : []),
  ];
}

async function run() {
  const mongoUri = process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI_BETA or MONGODB_URI is not set in .env");

  await mongoose.connect(mongoUri);
  console.log("[SeedFarmhouse] Connected to MongoDB");

  const { Organization, AuthUser } = getMasterModels();
  const org = await Organization.findOne({ tenantDbName: tenantDbArg });
  if (!org) throw new Error(`Organization not found for tenantDbName: ${tenantDbArg}`);

  const { User, Lead, Conversation, Message, Followup, WhatsAppTemplate, WhatsAppCampaign, WhatsAppCampaignRecipient } =
    getTenantModels(org.tenantDbName);

  // 1. Set 123456 password for owner + all reps, grant recording seats, and fund AI Wallet
  const hash = await bcrypt.hash("123456", 10);
  const allUsers = await User.find({}).select("_id email role status").lean();
  const emails = allUsers.map((u) => u.email).filter(Boolean);
  if (org.email && !emails.includes(org.email)) emails.push(org.email);

  await AuthUser.updateMany({ email: { $in: emails } }, { $set: { password: hash } });
  await User.updateMany({ email: { $in: emails } }, { $set: { password: hash } });
  console.log(`[SeedFarmhouse] Set password 123456 for ${emails.length} user(s).`);

  const reps = allUsers.filter((u) => u.role === "sales person" && u.status !== "inactive");
  const repIds = reps.map((r) => r._id);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 365 * 86400000);

  org.aiWallet = org.aiWallet || {};
  org.aiWallet.balanceInr = Math.max(500, Number(org.aiWallet.balanceInr || 0));
  org.callRecordingUserIds = repIds;
  org.callRecordingAssignmentExpiresAt = expiresAt;
  org.addonEntitlements = org.addonEntitlements || [];
  const existingGrant = org.addonEntitlements.find((g) => g.addonId === "call_recording_analysis");
  if (existingGrant) {
    existingGrant.quantity = Math.max(5, repIds.length);
    existingGrant.userIds = repIds;
    existingGrant.startsAt = now;
    existingGrant.expiresAt = expiresAt;
    existingGrant.source = "admin";
  } else {
    org.addonEntitlements.push({
      addonId: "call_recording_analysis",
      quantity: Math.max(5, repIds.length),
      userIds: repIds,
      startsAt: now,
      expiresAt,
      source: "admin",
    });
  }
  org.markModified("addonEntitlements");
  org.markModified("aiWallet");
  await org.save();
  console.log(`[SeedFarmhouse] Granted recording seats to ${repIds.length} reps & set AI Wallet >= Rs. 500.`);

  // 2. Seed WhatsApp conversations & messages for all leads
  const leads = await Lead.find({}).sort({ createdAt: 1 }).lean();
  let seededConversations = 0;
  let seededMessages = 0;

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const thread = buildFarmhouseThread(lead);
    const cleanPhone = String(lead.phoneNormalized || lead.phone || "").replace(/\D/g, "");
    const baseTime = new Date(lead.createdAt || Date.now()).getTime() + 60000;
    const salesRepId = mongoose.Types.ObjectId.isValid(lead.assignedTo) ? lead.assignedTo : null;

    let lastMsgText = "";
    let lastMsgTime = new Date(baseTime);

    for (let mIdx = 0; mIdx < thread.length; mIdx++) {
      const msg = thread[mIdx];
      const msgTime = new Date(baseTime + mIdx * 3 * 60 * 1000);
      const messageId = `seed_fh_wa_${lead._id}_${mIdx + 1}`;
      const exists = await Message.findOne({ messageId }).lean();
      if (!exists) {
        await Message.create({
          messageId,
          leadId: lead._id,
          contactPhone: cleanPhone,
          sender: msg.direction === "incoming" ? cleanPhone : "crm",
          senderName: msg.direction === "incoming" ? (lead.name || "Customer") : "Deccan Retreats",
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

    const lastIsIncoming = thread.at(-1)?.direction === "incoming";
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
      { upsert: true, returnDocument: "after" }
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

  // 3. Seed AI Follow-ups
  const aiEligible = leads.filter((l) => ["Follow Up", "Price Issue", "Missed Call", "New"].includes(l.status)).slice(0, 12);
  let aiFollowupsCreated = 0;
  for (let i = 0; i < aiEligible.length; i++) {
    const lead = aiEligible[i];
    const callFollowupKey = `seed_fh_ai_followup_${lead._id}`;
    const exists = await Followup.findOne({ callFollowupKey }).lean();
    if (!exists) {
      await Followup.create({
        callFollowupKey,
        leadId: lead._id,
        leadName: lead.name,
        type: i % 3 === 0 ? "WhatsApp" : "Call",
        date: getISTDateString(new Date(Date.now() + (i % 3) * 86400000)),
        time: `${10 + (i % 6)}:30`,
        priority: lead.priority || "High",
        notes: `AI Agent scheduled follow-up for ${lead.service} (${lead.city}): confirm guest count, date, and callback for pricing.`,
        author: "AI Agent",
        done: false,
      });
      aiFollowupsCreated++;
    }
  }

  // 4. Seed WhatsApp Templates & Campaigns
  const ownerUser = allUsers.find((u) => u.email === org.email) || allUsers[0];
  const templatesDef = [
    {
      metaTemplateId: "tpl_fh_weekend_getaway",
      name: "weekend_pool_farmhouse",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "Weekend Pool Farmhouses — Deccan Retreats" },
        { type: "BODY", format: "TEXT", text: "Hi {{1}}, lock in your {{2}} slot this weekend across Moinabad, Shamirpet & Medchal. Reply YES for photos & availability." },
        { type: "FOOTER", format: "TEXT", text: "Deccan Retreats" },
      ],
    },
    {
      metaTemplateId: "tpl_fh_corporate_retreat",
      name: "corporate_retreat_offers",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "Plan Your Team Retreat with GST Billing" },
        { type: "BODY", format: "TEXT", text: "Hello {{1}}, explore custom {{2}} packages with lawns, catering & activities for your team." },
        { type: "FOOTER", format: "TEXT", text: "Deccan Retreats" },
      ],
    },
  ];

  const tplMap = {};
  for (const tpl of templatesDef) {
    tplMap[tpl.name] = await WhatsAppTemplate.findOneAndUpdate(
      { name: tpl.name },
      { $set: { ...tpl, lastSyncedAt: new Date() } },
      { upsert: true, returnDocument: "after" }
    );
  }

  const campaignsDef = [
    {
      name: "Weekend Pool Farmhouse Getaway",
      templateName: "weekend_pool_farmhouse",
      status: "Completed",
      scheduleType: "immediate",
      targetLeads: leads.filter((l) => l.service === "Farmhouse Rentals & Staycations"),
      services: ["Farmhouse Rentals & Staycations"],
      startedAt: new Date(Date.now() - 90 * 60 * 1000),
      completedAt: new Date(Date.now() - 60 * 60 * 1000),
    },
    {
      name: "Corporate Team Retreat Offers",
      templateName: "corporate_retreat_offers",
      status: "Scheduled",
      scheduleType: "once",
      scheduledAt: new Date(Date.now() + 18 * 3600 * 1000),
      targetLeads: leads.filter((l) => l.service === "Corporate Outings & Team Retreats"),
      services: ["Corporate Outings & Team Retreats"],
      startedAt: null,
      completedAt: null,
    },
  ];

  let campaignsSeeded = 0;
  for (const cDef of campaignsDef) {
    const tpl = tplMap[cDef.templateName];
    const targetLeads = cDef.targetLeads;
    const isCompleted = cDef.status === "Completed";
    let sentCount = 0, deliveredCount = 0, readCount = 0, failedCount = 0, queuedCount = 0;
    if (isCompleted) {
      targetLeads.forEach((_, idx) => {
        if (idx % 10 === 9) failedCount++;
        else {
          sentCount++;
          if (idx % 4 !== 3) deliveredCount++;
          if (idx % 3 !== 2) readCount++;
        }
      });
    } else queuedCount = targetLeads.length;

    const cDoc = await WhatsAppCampaign.findOneAndUpdate(
      { name: cDef.name },
      {
        $set: {
          name: cDef.name,
          templateId: tpl._id,
          templateName: tpl.name,
          templateLanguage: tpl.language,
          variableMappings: [
            { paramIndex: "1", sourceType: "lead_field", fieldKey: "name", fallback: "Customer" },
            { paramIndex: "2", sourceType: "lead_field", fieldKey: "service", fallback: "Farmhouse Rentals" },
          ],
          audienceCriteria: { filterType: "filtered", services: cDef.services, requireConsent: true },
          status: cDef.status,
          scheduleType: cDef.scheduleType,
          scheduledAt: cDef.scheduledAt || null,
          totalRecipients: targetLeads.length,
          queuedCount, sentCount, deliveredCount, readCount, failedCount, skippedCount: 0,
          startedAt: cDef.startedAt,
          completedAt: cDef.completedAt,
          createdBy: ownerUser?._id || null,
          createdByName: "Deccan Retreats",
        },
      },
      { upsert: true, returnDocument: "after" }
    );
    campaignsSeeded++;

    await WhatsAppCampaignRecipient.deleteMany({ campaignId: cDoc._id });
    if (targetLeads.length > 0) {
      const rows = targetLeads.map((lead, idx) => {
        const phone = String(lead.phoneNormalized || lead.phone || "").replace(/\D/g, "");
        let rStatus = "Queued", sentAt = null, deliveredAt = null, readAt = null;
        if (isCompleted) {
          const baseTs = (cDef.startedAt?.getTime() || Date.now()) + idx * 10000;
          if (idx % 10 === 9) rStatus = "Failed";
          else {
            sentAt = new Date(baseTs);
            if (idx % 3 !== 2) { rStatus = "Read"; deliveredAt = new Date(baseTs + 3000); readAt = new Date(baseTs + 30000); }
            else if (idx % 4 !== 3) { rStatus = "Delivered"; deliveredAt = new Date(baseTs + 3000); }
            else rStatus = "Sent";
          }
        }
        return {
          campaignId: cDoc._id, leadId: lead._id, recipientPhone: phone, recipientName: lead.name || "Customer",
          renderedParameters: [lead.name || "Customer", lead.service || "Farmhouse Rentals"],
          metaMessageId: isCompleted && rStatus !== "Failed" ? `wamid.fh.${cDoc._id}.${idx + 1}` : null,
          status: rStatus, sentAt, deliveredAt, readAt,
        };
      });
      await WhatsAppCampaignRecipient.insertMany(rows);
    }
  }

  console.log(`[SeedFarmhouse] Done! Conversations: ${seededConversations}, Messages: ${seededMessages}, AI Follow-ups: ${aiFollowupsCreated}, Campaigns: ${campaignsSeeded}.`);
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[SeedFarmhouse] Error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
