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

const tenantDbArg = parseArg("--tenant-db") || "sb_tenant_bharat_precision_manufac_7be6be";

function buildManufacturingThread(lead) {
  const firstName = (lead.name || "there").split(" ")[0];
  const company = lead.company || "your company";
  const service = lead.service || "CNC Precision Machined Components";
  const status = lead.status || "Follow Up";

  if (service === "Sheet Metal Fabrication & Stamping") {
    return [
      { direction: "incoming", text: `Hi, I'm ${firstName} from ${company}. We need SS304 enclosures via ${service}.` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! Our fiber laser & CNC bending lines handle SS304 enclosures with powder coating. What is your monthly batch volume and thickness?` },
      { direction: "incoming", text: "1.5mm SS304, around 2,000 units/month. Please share the per-piece quote." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Thank you for the PO, ${firstName}! Production batch 1 is scheduled for dispatch.`
          : `Shared the SS304 quote & sample lead time! Let us know if you'd like to review PPAP samples.`,
      },
    ];
  }

  if (service === "Industrial Automation & Assembly Systems") {
    return [
      { direction: "incoming", text: `Hello, ${company} is looking for a custom PLC assembly conveyor under ${service}.` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hi ${firstName}! Our engineering team builds custom SPMs & PLC conveyor lines that cut cycle time by up to 35%. Can we schedule a plant assessment?` },
      { direction: "incoming", text: "Yes, let's plan a plant visit next Tuesday with our production head." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Order confirmed! Our automation engineers will kick off layout sign-off this week.`
          : `Blocked next Tuesday for the plant visit with ${company}. Sharing our automation case studies.`,
      },
    ];
  }

  if (service === "Custom Injection Molded Parts") {
    return [
      { direction: "incoming", text: `Hi, we need ${service} in ABS/Nylon for ${company}. Can you quote tooling + per-part cost?` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! We handle multi-cavity mold tooling and high-volume injection molding. Do you have STEP/IGES CAD files ready?` },
      { direction: "incoming", text: status === "Price Issue" ? "The upfront mold cost is high. Can you amortize tooling over production?" : "Yes, STEP files are ready for 20,000 parts/month." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Price Issue"
          ? `Yes! We can amortize 50% of the tooling fee across your first 1,00,000 units. Sending the revised proposal.`
          : `Received! Our tooling engineer is reviewing the STEP files for DFM & cycle-time optimization.`,
      },
    ];
  }

  return [
    { direction: "incoming", text: `Hi, I'm ${firstName} from ${company}. Need a quote for ${service} (±0.005mm tolerance).` },
    { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! Our 5-axis CNC turning & milling cells hold ±5 micron tolerances with full CMM reports. What is your monthly volume?` },
    { direction: "incoming", text: "Around 5,000 units/month in Aluminum 6061. Sending STEP drawings." },
    {
      direction: "outgoing",
      source: "cloud_api_chat",
      aiGenerated: false,
      text: status === "Converted"
        ? `PO received from ${company}! Raw material allocated and batch 1 ships Friday with MTC.`
        : `Thank you ${firstName}! Our estimator is preparing the DFM & per-unit quote.`,
    },
    ...(status === "Follow Up" || status === "Missed Call" ? [{ direction: "incoming", text: "Please call me tomorrow morning to finalize the sample batch." }] : []),
  ];
}

async function run() {
  const mongoUri = process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI_BETA or MONGODB_URI is not set in .env");

  await mongoose.connect(mongoUri);
  console.log("[SeedManufacturing] Connected to MongoDB");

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
  console.log(`[SeedManufacturing] Set password 123456 for ${emails.length} user(s).`);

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
  console.log(`[SeedManufacturing] Granted recording seats to ${repIds.length} reps & set AI Wallet >= Rs. 500.`);

  // 2. Seed WhatsApp conversations & messages for all leads
  const leads = await Lead.find({}).sort({ createdAt: 1 }).lean();
  let seededConversations = 0;
  let seededMessages = 0;

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const thread = buildManufacturingThread(lead);
    const cleanPhone = String(lead.phoneNormalized || lead.phone || "").replace(/\D/g, "");
    const baseTime = new Date(lead.createdAt || Date.now()).getTime() + 60000;
    const salesRepId = mongoose.Types.ObjectId.isValid(lead.assignedTo) ? lead.assignedTo : null;

    let lastMsgText = "";
    let lastMsgTime = new Date(baseTime);

    for (let mIdx = 0; mIdx < thread.length; mIdx++) {
      const msg = thread[mIdx];
      const msgTime = new Date(baseTime + mIdx * 3 * 60 * 1000);
      const messageId = `seed_mfg_wa_${lead._id}_${mIdx + 1}`;
      const exists = await Message.findOne({ messageId }).lean();
      if (!exists) {
        await Message.create({
          messageId,
          leadId: lead._id,
          contactPhone: cleanPhone,
          sender: msg.direction === "incoming" ? cleanPhone : "crm",
          senderName: msg.direction === "incoming" ? (lead.name || "Customer") : "Bharat Precision Sales",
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
          companyName: lead.company || "",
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
    const callFollowupKey = `seed_mfg_ai_followup_${lead._id}`;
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
        notes: `AI Agent scheduled follow-up for ${lead.service} (${lead.company || lead.city}): customer requested ${
          lead.status === "Price Issue" ? "amortized tooling & revised commercial quote" : "DFM review & PPAP sample timeline"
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
      metaTemplateId: "tpl_mfg_cnc_bulk_rfq",
      name: "cnc_bulk_rfq_drive",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "ISO & IATF Certified CNC Machining" },
        { type: "BODY", format: "TEXT", text: "Hi {{1}}, fast-track your {{2}} RFQ with ±5 micron precision and 7-day sample dispatch." },
        { type: "FOOTER", format: "TEXT", text: "Bharat Precision Manufacturing" },
      ],
    },
    {
      metaTemplateId: "tpl_mfg_oem_sheet_metal",
      name: "oem_sheet_metal_tooling",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "OEM Sheet Metal & Tooling Capacity" },
        { type: "BODY", format: "TEXT", text: "Hello {{1}}, book Q1 production slots for {{2}} with zero upfront tooling amortization options." },
        { type: "FOOTER", format: "TEXT", text: "Bharat Precision Manufacturing" },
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
      name: "CNC Bulk RFQ Drive",
      templateName: "cnc_bulk_rfq_drive",
      status: "Completed",
      scheduleType: "immediate",
      targetLeads: leads.filter((l) => l.service === "CNC Precision Machined Components"),
      services: ["CNC Precision Machined Components"],
      startedAt: new Date(Date.now() - 90 * 60 * 1000),
      completedAt: new Date(Date.now() - 60 * 60 * 1000),
    },
    {
      name: "OEM Sheet Metal & Tooling Offer",
      templateName: "oem_sheet_metal_tooling",
      status: "Scheduled",
      scheduleType: "once",
      scheduledAt: new Date(Date.now() + 18 * 3600 * 1000),
      targetLeads: leads.filter((l) => l.service === "Sheet Metal Fabrication & Stamping"),
      services: ["Sheet Metal Fabrication & Stamping"],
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
            { paramIndex: "2", sourceType: "lead_field", fieldKey: "service", fallback: "Manufacturing" },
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
          createdByName: "Bharat Precision Manufacturing",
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
          renderedParameters: [lead.name || "Customer", lead.service || "Manufacturing"],
          metaMessageId: isCompleted && rStatus !== "Failed" ? `wamid.mfg.${cDoc._id}.${idx + 1}` : null,
          status: rStatus, sentAt, deliveredAt, readAt,
        };
      });
      await WhatsAppCampaignRecipient.insertMany(rows);
    }
  }

  console.log(`[SeedManufacturing] Done! Conversations: ${seededConversations}, Messages: ${seededMessages}, AI Follow-ups: ${aiFollowupsCreated}, Campaigns: ${campaignsSeeded}.`);
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[SeedManufacturing] Error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
