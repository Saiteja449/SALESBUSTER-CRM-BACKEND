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

const tenantDbArg = parseArg("--tenant-db") || "sb_tenant_crestview_realty_47e3cd";

function buildRealEstateThread(lead) {
  const firstName = (lead.name || "there").split(" ")[0];
  const service = lead.service || "2 & 3 BHK Luxury Apartments";
  const status = lead.status || "Follow Up";
  const city = lead.city || "Hyderabad";

  if (service === "Gated Community Villas") {
    return [
      { direction: "incoming", text: `Hi, I'm ${firstName} from ${city}. Looking for a 4 BHK duplex villa in a gated community.` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! Our 40-acre Gated Community Villas start at ₹2.4 Cr with private lawn and clubhouse access. Would you like the floor plan & master layout PDF?` },
      { direction: "incoming", text: "Yes, please share the 4 BHK villa floor plan and RERA number." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Congratulations ${firstName}! Your villa allotment letter has been sent to your email.`
          : `Shared the villa brochure and RERA details! Can we schedule a guided site visit this Saturday at 11 AM?`,
      },
    ];
  }

  if (service === "Open Residential Plots (HMDA / RERA)") {
    return [
      { direction: "incoming", text: `Hello, I saw your ad for HMDA / RERA approved residential plots. What is the price per sq. yard?` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hi ${firstName}! Our clear-title plots in the IT corridor start at ₹42 Lakhs with underground utilities and bank loan approval. Are you looking for investment or self-construction?` },
      { direction: "incoming", text: "Investment, preferably a 200 sq. yard corner plot." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Your corner plot booking is confirmed, ${firstName}! Agreement copy shared.`
          : `We have 2 east-facing corner plots available in Phase 2. Shall our advisor call you with the layout map?`,
      },
    ];
  }

  if (service === "Commercial Office & Retail Spaces") {
    return [
      { direction: "incoming", text: `Hi, interested in Grade-A commercial office / retail space with assured rental yield.` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! Our commercial suites offer 8% assured lease yield with long-term corporate tenants starting ₹1.5 Cr. What ticket size are you evaluating?` },
      { direction: "incoming", text: "Around ₹1.5 to ₹2 Cr. Please share the ROI sheet." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: `Sent the lease yield & ROI sheet! Let us know when you'd like to visit the commercial tower.`,
      },
    ];
  }

  return [
    { direction: "incoming", text: `Hi, I'm ${firstName}. Interested in a 3 BHK luxury apartment in ${city}. What is the starting price?` },
    { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! Our RERA-approved 2 & 3 BHK Luxury Apartments start at ₹85 Lakhs with clubhouse & metro connectivity. Would you like the cost sheet?` },
    { direction: "incoming", text: status === "Price Issue" ? "The down payment looks high. Do you have a construction-linked payment plan?" : "Yes, please share the 3 BHK cost sheet and schedule a site visit." },
    {
      direction: "outgoing",
      source: "cloud_api_chat",
      aiGenerated: false,
      text: status === "Price Issue"
        ? `Yes! We offer a 20:80 construction-linked payment plan with 8.4% home loan tie-up. Shall we share the revised cost sheet?`
        : status === "Converted"
        ? `Congratulations ${firstName}! Your booking token is confirmed and allotment letter is emailed.`
        : `Cost sheet shared! We've blocked a site visit slot—let us know if Saturday 11 AM works for you.`,
    },
    ...(status === "Follow Up" || status === "Missed Call" ? [{ direction: "incoming", text: "Please call me tomorrow morning to confirm the site visit." }] : []),
  ];
}

async function run() {
  const mongoUri = process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI_BETA or MONGODB_URI is not set in .env");

  await mongoose.connect(mongoUri);
  console.log("[SeedRealEstate] Connected to MongoDB");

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
  console.log(`[SeedRealEstate] Set password 123456 for ${emails.length} user(s).`);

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
  console.log(`[SeedRealEstate] Granted recording seats to ${repIds.length} reps & set AI Wallet >= Rs. 500.`);

  // 2. Seed WhatsApp conversations & messages for all leads
  const leads = await Lead.find({}).sort({ createdAt: 1 }).lean();
  let seededConversations = 0;
  let seededMessages = 0;

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const thread = buildRealEstateThread(lead);
    const cleanPhone = String(lead.phoneNormalized || lead.phone || "").replace(/\D/g, "");
    const baseTime = new Date(lead.createdAt || Date.now()).getTime() + 60000;
    const salesRepId = mongoose.Types.ObjectId.isValid(lead.assignedTo) ? lead.assignedTo : null;

    let lastMsgText = "";
    let lastMsgTime = new Date(baseTime);

    for (let mIdx = 0; mIdx < thread.length; mIdx++) {
      const msg = thread[mIdx];
      const msgTime = new Date(baseTime + mIdx * 3 * 60 * 1000);
      const messageId = `seed_re_wa_${lead._id}_${mIdx + 1}`;
      const exists = await Message.findOne({ messageId }).lean();
      if (!exists) {
        await Message.create({
          messageId,
          leadId: lead._id,
          contactPhone: cleanPhone,
          sender: msg.direction === "incoming" ? cleanPhone : "crm",
          senderName: msg.direction === "incoming" ? (lead.name || "Customer") : "Crestview Advisor",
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
    const callFollowupKey = `seed_re_ai_followup_${lead._id}`;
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
        notes: `AI Agent scheduled follow-up for ${lead.service} (${lead.city}): customer requested ${
          lead.status === "Price Issue" ? "20:80 payment plan cost sheet" : "site visit & floor plan"
        }.`,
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
      metaTemplateId: "tpl_re_luxury_3bhk_visit",
      name: "luxury_3bhk_site_visit",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "Weekend Site Visit — Crestview Realty" },
        { type: "BODY", format: "TEXT", text: "Hi {{1}}, tour our {{2}} model flat this weekend with special 20:80 payment plan offers." },
        { type: "FOOTER", format: "TEXT", text: "Crestview Realty" },
      ],
    },
    {
      metaTemplateId: "tpl_re_villa_launch",
      name: "gated_villa_launch_invite",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "Exclusive 4 BHK Villa Preview" },
        { type: "BODY", format: "TEXT", text: "Hello {{1}}, download the {{2}} brochure & master plan or reply YES to book a private tour." },
        { type: "FOOTER", format: "TEXT", text: "Crestview Realty" },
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
      name: "Luxury 3BHK Site Visit Drive",
      templateName: "luxury_3bhk_site_visit",
      status: "Completed",
      scheduleType: "immediate",
      targetLeads: leads.filter((l) => l.service === "2 & 3 BHK Luxury Apartments"),
      services: ["2 & 3 BHK Luxury Apartments"],
      startedAt: new Date(Date.now() - 90 * 60 * 1000),
      completedAt: new Date(Date.now() - 60 * 60 * 1000),
    },
    {
      name: "Gated Villa Launch Invite",
      templateName: "gated_villa_launch_invite",
      status: "Scheduled",
      scheduleType: "once",
      scheduledAt: new Date(Date.now() + 18 * 3600 * 1000),
      targetLeads: leads.filter((l) => l.service === "Gated Community Villas"),
      services: ["Gated Community Villas"],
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
            { paramIndex: "2", sourceType: "lead_field", fieldKey: "service", fallback: "Real Estate" },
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
          createdByName: "Crestview Realty",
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
          renderedParameters: [lead.name || "Customer", lead.service || "Real Estate"],
          metaMessageId: isCompleted && rStatus !== "Failed" ? `wamid.re.${cDoc._id}.${idx + 1}` : null,
          status: rStatus, sentAt, deliveredAt, readAt,
        };
      });
      await WhatsAppCampaignRecipient.insertMany(rows);
    }
  }

  console.log(`[SeedRealEstate] Done! Conversations: ${seededConversations}, Messages: ${seededMessages}, AI Follow-ups: ${aiFollowupsCreated}, Campaigns: ${campaignsSeeded}.`);
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[SeedRealEstate] Error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
