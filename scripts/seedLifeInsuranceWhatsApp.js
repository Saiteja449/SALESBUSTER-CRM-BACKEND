import dotenv from "dotenv";
import mongoose from "mongoose";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";
import { getISTDateString } from "../ai/assistant/dateUtils.js";

dotenv.config();

const parseArg = (flag) => {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
};

const orgEmail = parseArg("--org-email");
const orgId = parseArg("--org-id");
const tenantDbArg = parseArg("--tenant-db") || (!orgEmail && !orgId ? "sb_tenant_suraksha_life_insurance_1e064f" : null);

function buildThreadForLead(lead) {
  const firstName = (lead.name || "there").split(" ")[0];
  const service = lead.service || "Term Life Insurance";
  const status = lead.status || "Follow Up";

  if (service === "ULIP & Child Education Plan") {
    return [
      { direction: "incoming", text: `Hi, I am ${firstName}. Looking for a ${service} for my child's higher education.` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! Our Child Future ULIP combines life cover with wealth creation and waiver-of-premium protection. What annual budget are you considering?` },
      { direction: "incoming", text: "Around ₹1.5 Lakhs per year for 15 years. Also want Section 10(10D) tax details." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Thanks ${firstName}! Your Child Future ULIP policy is issued and the benefit illustration & policy bond have been shared.`
          : `I've shared the ₹1.5L/yr illustration with tax-free maturity projections. Let us know a good time for a quick advisor call!`,
      },
    ];
  }

  if (service === "Retirement & Annuity Plan") {
    return [
      { direction: "incoming", text: `Hello, I'm ${firstName} from ${lead.city || "India"}. How does your ${service} guarantee monthly pension after 60?` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hi ${firstName}! You lock in a guaranteed lifelong monthly pension starting at age 60 with 100% purchase price return to your nominee.` },
      { direction: "incoming", text: "Can we include joint-life cover for my spouse as well?" },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Joint-life annuity is activated on your policy, ${firstName}. Welcome to Suraksha Life Insurance!`
          : `Yes! Joint-life annuity ensures your spouse receives 100% of the monthly pension for life. Would you like a callback tomorrow at 11 AM?`,
      },
      ...(status !== "Converted" ? [{ direction: "incoming", text: "Yes, please schedule a callback for tomorrow morning." }] : []),
    ];
  }

  if (service === "Whole Life & Endowment Plan") {
    return [
      { direction: "incoming", text: `Hi, I already have corporate term cover. Do I need a personal ${service}?` },
      { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hi ${firstName}! Employer group cover ends when you change jobs or retire. A 99-year Whole Life policy locks in your rate permanently and builds guaranteed cash value.` },
      { direction: "incoming", text: "Okay, please share details for a ₹50 Lakh cover." },
      {
        direction: "outgoing",
        source: "cloud_api_chat",
        aiGenerated: false,
        text: status === "Converted"
          ? `Your ₹50L Whole Life Endowment policy is issued! Your policy bond is attached to your email.`
          : `Shared the ₹50L Whole Life quote and bonus table. Our advisor will follow up with you shortly.`,
      },
    ];
  }

  // Default: Term Life Insurance
  return [
    { direction: "incoming", text: `Hi, I'm ${firstName}. Saw your ad for a ₹1 Crore ${service} plan. What would be the monthly premium?` },
    { direction: "outgoing", source: "ai_agent", aiGenerated: true, text: `Hello ${firstName}! A ₹1 Cr Term Life plan up to age 65 starts around ₹950–₹1,150/month for non-smokers, with 80C tax benefits. Would you like to add a Critical Illness rider?` },
    { direction: "incoming", text: status === "Price Issue" ? "The rider increases the premium. Do you have a limited-pay option?" : "Yes, please include the Critical Illness rider and share the quote." },
    {
      direction: "outgoing",
      source: "cloud_api_chat",
      aiGenerated: false,
      text: status === "Price Issue"
        ? `Yes! Our 10-year limited pay option finishes premiums early and saves ~30% overall. Shall our advisor call you to walk through it?`
        : status === "Converted"
        ? `Congratulations ${firstName}! Your Term Life policy with Critical Illness rider is issued.`
        : `Quote shared! Let us know if you'd like to schedule your tele-medical & KYC verification.`,
    },
    ...(status === "Follow Up" || status === "Missed Call" ? [{ direction: "incoming", text: "Please call me back tomorrow to complete the application." }] : []),
  ];
}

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

  const { User, Lead, Conversation, Message, CallRecord, TelecallerAnalytics, Followup, WhatsAppTemplate, WhatsAppCampaign, WhatsAppCampaignRecipient } =
    getTenantModels(tenantDbName);

  // 1. Ensure recording seats are granted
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
  }

  // 2. Clean orphaned CallRecords (from deleted old leads), align call/recording dates to today (>= lead.createdAt), & rebuild TelecallerAnalytics
  const leads = await Lead.find({}).sort({ createdAt: 1 });
  const validLeadIds = leads.map((l) => l._id);

  const orphanDel = await CallRecord.deleteMany({ leadId: { $nin: validLeadIds } });
  console.log(`[SeedLifeInsurance] Removed ${orphanDel.deletedCount} orphaned CallRecord(s).`);

  const nowMs = Date.now();
  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const createdMs = new Date(lead.createdAt || nowMs).getTime();
    const spanMs = Math.max(60000, nowMs - createdMs - 30000);
    const firstCallMs = Math.min(nowMs - 20000, createdMs + 15000 + Math.floor(((i % 10) / 10) * spanMs * 0.6));
    const secondCallMs = Math.min(nowMs - 5000, firstCallMs + 90000);

    if (Array.isArray(lead.recordings) && lead.recordings.length > 0) {
      lead.recordings.forEach((rec) => {
        rec.uploadedAt = new Date(firstCallMs);
      });
    }

    const callRecords = await CallRecord.find({ leadId: lead._id }).sort({ calledAt: 1 });
    for (let cIdx = 0; cIdx < callRecords.length; cIdx++) {
      const targetTs = new Date(cIdx === 0 ? firstCallMs : secondCallMs);
      callRecords[cIdx].calledAt = targetTs;
      await callRecords[cIdx].save();
    }

    if (Array.isArray(lead.callHistory) && lead.callHistory.length > 0) {
      lead.callHistory.forEach((ch, cIdx) => {
        ch.calledAt = new Date(cIdx === 0 ? firstCallMs : secondCallMs);
      });
    }

    const latestCallDate = new Date(
      (callRecords.length > 1 || (lead.callHistory && lead.callHistory.length > 1))
        ? secondCallMs
        : firstCallMs
    );
    lead.lastCallAt = latestCallDate;
    if (Array.isArray(lead.repCallCounts)) {
      lead.repCallCounts.forEach((rc) => {
        rc.lastCalledAt = latestCallDate;
      });
    }
    await lead.save();
  }
  console.log(`[SeedLifeInsurance] Aligned call & recording timestamps to today (>= lead.createdAt) for ${leads.length} leads.`);

  await TelecallerAnalytics.deleteMany({});
  const allCalls = await CallRecord.find({}).lean();
  const aggMap = new Map();

  for (const cr of allCalls) {
    const dateStr = getISTDateString(cr.calledAt || cr.createdAt || new Date());
    const spId = cr.salespersonId ? String(cr.salespersonId) : "unassigned";
    const key = `${spId}::${dateStr}`;
    if (!aggMap.has(key)) {
      aggMap.set(key, {
        date: dateStr,
        salespersonId: cr.salespersonId || null,
        salesperson: cr.salespersonName || "Sales Representative",
        totalCalls: 0,
        connected: 0,
        notConnected: 0,
        missed: 0,
        rejected: 0,
        incoming: 0,
        outgoing: 0,
        talkTime: 0,
        longestCall: 0,
      });
    }
    const row = aggMap.get(key);
    row.totalCalls += 1;
    if (cr.callStatus === "connected") row.connected += 1;
    else if (cr.callStatus === "missed") row.missed += 1;
    else if (cr.callStatus === "rejected") row.rejected += 1;
    else row.notConnected += 1;

    if (cr.callType === "incoming") row.incoming += 1;
    else if (cr.callType === "outgoing") row.outgoing += 1;

    const dur = Number(cr.duration || 0);
    row.talkTime += dur;
    if (dur > row.longestCall) row.longestCall = dur;
  }

  if (aggMap.size > 0) {
    await TelecallerAnalytics.insertMany([...aggMap.values()]);
  }
  console.log(`[SeedLifeInsurance] Rebuilt ${aggMap.size} TelecallerAnalytics daily doc(s) from ${allCalls.length} CallRecord(s).`);

  // 3. Seed synced WhatsApp conversations & messages for all leads
  let seededConversations = 0;
  let seededMessages = 0;

  for (let i = 0; i < leads.length; i++) {
    const lead = leads[i];
    const thread = buildThreadForLead(lead);
    const cleanPhone = String(lead.phoneNormalized || lead.phone || "").replace(/\D/g, "");
    const baseTime = (lead.lastCallAt ? new Date(lead.lastCallAt).getTime() : Date.now()) - 25 * 60 * 1000;
    const salesRepId = mongoose.Types.ObjectId.isValid(lead.assignedTo) ? lead.assignedTo : null;

    let lastMsgText = "";
    let lastMsgTime = new Date(baseTime);

    for (let mIdx = 0; mIdx < thread.length; mIdx++) {
      const msg = thread[mIdx];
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

  // 4. Seed AI Follow-ups (author: "AI Agent") for leads needing follow-up / callback
  const aiEligible = leads.filter((l) =>
    ["Follow Up", "Price Issue", "Missed Call", "New"].includes(l.status)
  ).slice(0, 24);

  let aiFollowupsCreated = 0;
  for (let i = 0; i < aiEligible.length; i++) {
    const lead = aiEligible[i];
    const callFollowupKey = `seed_ai_followup_${lead._id}`;
    const exists = await Followup.findOne({ callFollowupKey }).lean();
    if (!exists) {
      const dateStr = getISTDateString(new Date(Date.now() + (i % 3) * 86400000));
      await Followup.create({
        callFollowupKey,
        leadId: lead._id,
        leadName: lead.name,
        type: i % 3 === 0 ? "WhatsApp" : "Call",
        date: dateStr,
        time: `${10 + (i % 7)}:30`,
        priority: lead.priority || (i % 2 === 0 ? "High" : "Medium"),
        notes: `AI Agent scheduled follow-up for ${lead.service}: customer requested ${
          lead.status === "Price Issue" ? "10-year limited pay quote" : "callback & benefit illustration"
        }.`,
        author: "AI Agent",
        done: false,
      });
      aiFollowupsCreated++;
    }
  }

  // 5. Seed WhatsApp Templates & Campaigns for the leads
  const ownerUser = await User.findOne({ isOrgOwner: true }).select("_id name").lean();
  const creatorId = ownerUser?._id || reps[0]?._id || null;
  const creatorName = ownerUser?.name || "Suraksha Life Insurance";

  const templatesDef = [
    {
      metaTemplateId: "tpl_term_life_1cr_promo",
      name: "term_life_1cr_promo",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "Protect Your Family with ₹1 Cr Term Cover" },
        {
          type: "BODY",
          format: "TEXT",
          text: "Hi {{1}}, lock in your {{2}} quote today with Section 80C tax savings and Critical Illness rider. Reply YES to get your personalized illustration.",
        },
        { type: "FOOTER", format: "TEXT", text: "Suraksha Life Insurance" },
      ],
    },
    {
      metaTemplateId: "tpl_ulip_child_education",
      name: "ulip_child_education_quote",
      language: "en_US",
      category: "MARKETING",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "Secure Your Child's Higher Education" },
        {
          type: "BODY",
          format: "TEXT",
          text: "Hello {{1}}, explore our {{2}} with waiver-of-premium life cover and tax-free maturity under Section 10(10D).",
        },
        { type: "FOOTER", format: "TEXT", text: "Suraksha Life Insurance" },
      ],
    },
    {
      metaTemplateId: "tpl_policy_kyc_callback",
      name: "policy_renewal_kyc_reminder",
      language: "en_US",
      category: "UTILITY",
      status: "APPROVED",
      variableCount: 2,
      variableNames: ["name", "service"],
      components: [
        { type: "HEADER", format: "TEXT", text: "Quick Advisor Callback & KYC" },
        {
          type: "BODY",
          format: "TEXT",
          text: "Hi {{1}}, your {{2}} illustration is ready. Complete your 10-minute Video KYC or reply with a convenient callback slot.",
        },
        { type: "FOOTER", format: "TEXT", text: "Suraksha Life Insurance" },
      ],
    },
  ];

  const tplMap = {};
  for (const tpl of templatesDef) {
    const doc = await WhatsAppTemplate.findOneAndUpdate(
      { name: tpl.name },
      { $set: { ...tpl, lastSyncedAt: new Date() } },
      { upsert: true, returnDocument: "after" }
    );
    tplMap[tpl.name] = doc;
  }

  const campaignsDef = [
    {
      name: "Term Life 1 Cr Tax-Saver Drive",
      templateName: "term_life_1cr_promo",
      status: "Completed",
      scheduleType: "immediate",
      targetLeads: leads.filter((l) => l.service === "Term Life Insurance"),
      services: ["Term Life Insurance"],
      startedAt: new Date(Date.now() - 2 * 3600 * 1000),
      completedAt: new Date(Date.now() - 90 * 60 * 1000),
    },
    {
      name: "Child Future ULIP Benefit Illustration",
      templateName: "ulip_child_education_quote",
      status: "Completed",
      scheduleType: "immediate",
      targetLeads: leads.filter((l) => l.service === "ULIP & Child Education Plan"),
      services: ["ULIP & Child Education Plan"],
      startedAt: new Date(Date.now() - 75 * 60 * 1000),
      completedAt: new Date(Date.now() - 45 * 60 * 1000),
    },
    {
      name: "Retirement Annuity & KYC Follow-up",
      templateName: "policy_renewal_kyc_reminder",
      status: "Scheduled",
      scheduleType: "once",
      scheduledAt: new Date(Date.now() + 18 * 3600 * 1000),
      targetLeads: leads.filter((l) => l.service === "Retirement & Annuity Plan"),
      services: ["Retirement & Annuity Plan"],
      startedAt: null,
      completedAt: null,
    },
  ];

  let campaignsSeeded = 0;
  let recipientsSeeded = 0;

  for (const cDef of campaignsDef) {
    const tpl = tplMap[cDef.templateName];
    const targetLeads = cDef.targetLeads;
    const isCompleted = cDef.status === "Completed";

    let sentCount = 0;
    let deliveredCount = 0;
    let readCount = 0;
    let failedCount = 0;
    let queuedCount = 0;

    if (isCompleted) {
      for (let idx = 0; idx < targetLeads.length; idx++) {
        if (idx % 10 === 9) failedCount++;
        else {
          sentCount++;
          if (idx % 5 !== 4) deliveredCount++;
          if (idx % 3 !== 2) readCount++;
        }
      }
    } else {
      queuedCount = targetLeads.length;
    }

    const campaignDoc = await WhatsAppCampaign.findOneAndUpdate(
      { name: cDef.name },
      {
        $set: {
          name: cDef.name,
          templateId: tpl._id,
          templateName: tpl.name,
          templateLanguage: tpl.language,
          variableMappings: [
            { paramIndex: "1", sourceType: "lead_field", fieldKey: "name", fallback: "Customer" },
            { paramIndex: "2", sourceType: "lead_field", fieldKey: "service", fallback: "Life Insurance" },
          ],
          audienceCriteria: {
            filterType: "filtered",
            services: cDef.services,
            requireConsent: true,
          },
          status: cDef.status,
          scheduleType: cDef.scheduleType,
          scheduledAt: cDef.scheduledAt || null,
          totalRecipients: targetLeads.length,
          queuedCount,
          sentCount,
          deliveredCount,
          readCount,
          failedCount,
          skippedCount: 0,
          startedAt: cDef.startedAt,
          completedAt: cDef.completedAt,
          createdBy: creatorId,
          createdByName: creatorName,
        },
      },
      { upsert: true, returnDocument: "after" }
    );
    campaignsSeeded++;

    await WhatsAppCampaignRecipient.deleteMany({ campaignId: campaignDoc._id });
    const recipientRows = targetLeads.map((lead, idx) => {
      const phone = String(lead.phoneNormalized || lead.phone || "").replace(/\D/g, "");
      let rStatus = "Queued";
      let sentAt = null;
      let deliveredAt = null;
      let readAt = null;
      let errorMessage = null;

      if (isCompleted) {
        const baseTs = (cDef.startedAt?.getTime() || Date.now()) + idx * 15000;
        if (idx % 10 === 9) {
          rStatus = "Failed";
          errorMessage = "131026: Message undeliverable on recipient handset";
        } else {
          sentAt = new Date(baseTs);
          if (idx % 3 !== 2) {
            rStatus = "Read";
            deliveredAt = new Date(baseTs + 4000);
            readAt = new Date(baseTs + 45000);
          } else if (idx % 5 !== 4) {
            rStatus = "Delivered";
            deliveredAt = new Date(baseTs + 4000);
          } else {
            rStatus = "Sent";
          }
        }
      }

      return {
        campaignId: campaignDoc._id,
        leadId: lead._id,
        recipientPhone: phone,
        recipientName: lead.name || "Customer",
        renderedParameters: [lead.name || "Customer", lead.service || "Life Insurance"],
        metaMessageId: isCompleted && rStatus !== "Failed" ? `wamid.seed.${campaignDoc._id}.${idx + 1}` : null,
        status: rStatus,
        errorMessage,
        sentAt,
        deliveredAt,
        readAt,
      };
    });

    if (recipientRows.length > 0) {
      await WhatsAppCampaignRecipient.insertMany(recipientRows);
      recipientsSeeded += recipientRows.length;
    }
  }

  console.log(
    `[SeedLifeInsurance] Done! Seeded ${seededConversations} WhatsApp conversations, ${seededMessages} messages, ${aiFollowupsCreated} AI Follow-ups, ${campaignsSeeded} WhatsApp campaigns (${recipientsSeeded} recipients).`
  );
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[SeedLifeInsurance] Error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
