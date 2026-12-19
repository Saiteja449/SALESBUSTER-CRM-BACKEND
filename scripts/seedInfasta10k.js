import crypto from "crypto";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";
import { getISTDateString } from "../ai/assistant/dateUtils.js";

dotenv.config();

const parseArg = (flag, fallback) => {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
};

const tenantDbArg = parseArg("--tenant-db", "sb_tenant_infasta_1fa97c");
const TOTAL_LEADS = Math.max(100, parseInt(parseArg("--count", "10000"), 10) || 10000);
const BATCH_SIZE = 500;

const FIRST_NAMES = [
  "Aarav", "Abhishek", "Aditi", "Aditya", "Ajay", "Akash", "Alok", "Amit",
  "Ananya", "Anil", "Anjali", "Ankita", "Arjun", "Arvind", "Ashish", "Bhavna",
  "Chaitanya", "Chirag", "Deepak", "Deepika", "Devika", "Dinesh", "Divya", "Ekta",
  "Farhan", "Gaurav", "Geeta", "Harish", "Hemant", "Isha", "Ishaan", "Jatin",
  "Jyoti", "Kalyan", "Kamal", "Kapil", "Karan", "Kavita", "Kiran", "Kriti",
  "Lakshmi", "Lalit", "Madhav", "Mahesh", "Manish", "Meera", "Mihir", "Monika",
  "Naveen", "Neeraj", "Neha", "Nikhil", "Nitin", "Omkar", "Pallavi", "Pankaj",
  "Payal", "Pooja", "Prakash", "Praveen", "Priya", "Priyanka", "Rahul", "Rajesh",
  "Rakesh", "Ramesh", "Rashmi", "Ravi", "Ritu", "Rohan", "Rohit", "Sachin",
  "Sandeep", "Sanjay", "Santosh", "Shalini", "Shikha", "Shruti", "Siddharth", "Sneha",
  "Sonia", "Subhash", "Sudhir", "Suman", "Sunil", "Suresh", "Swati", "Tarun",
  "Umesh", "Varun", "Venkatesh", "Vikas", "Vikram", "Vinay", "Vivek", "Yogesh",
];

const LAST_NAMES = [
  "Sharma", "Verma", "Patel", "Reddy", "Nair", "Iyer", "Kulkarni", "Deshmukh",
  "Gupta", "Singh", "Malhotra", "Mehta", "Joshi", "Bansal", "Chatterjee", "Menon",
  "Krishnan", "Rao", "Agarwal", "Mishra", "Tiwari", "Pandey", "Saxena", "Kapoor",
  "Bhatia", "Chopra", "Khanna", "Srinivasan", "Subramanian", "Mukherjee", "Bose", "Das",
  "Gowda", "Shetty", "Chauhan", "Yadav", "Trivedi", "Acharya", "Dubey", "Sinha",
];

const COMPANIES = [
  "Infotech Solutions", "Apex Enterprises", "Prime Digital Labs", "NexGen Systems",
  "Horizon Technologies", "Vertex Consulting", "Summit Retail Pvt Ltd", "BrightPath Ventures",
  "Astra Innovations", "CoreWave Networks", "BluePeak Analytics", "Zenith Logistics",
];

const CITIES = [
  "Hyderabad", "Bengaluru", "Mumbai", "Delhi", "Pune", "Chennai",
  "Ahmedabad", "Kolkata", "Jaipur", "Kochi", "Chandigarh", "Noida",
  "Gurugram", "Indore", "Coimbatore", "Lucknow", "Vadodara", "Nashik",
];

const DEFAULT_SERVICES = [
  "CRM Software & Automation",
  "Website & App Development",
  "Digital Marketing & SEO",
  "Cloud & IT Consulting",
];

const SOURCES = ["Meta Ads", "Google Ads", "Website Form", "WhatsApp", "Call", "LinkedIn Ads"];
const STATUSES = ["Follow Up", "Converted", "New", "Price Issue", "Missed Call", "Not Attended", "Not Interested"];
const PRIORITIES = ["High", "Medium", "Low"];

function pickDateOffsetDays(i, total) {
  // Spread across 0..364 days ago with realistic slight recency bias
  const r = ((i * 2654435761) >>> 0) / 4294967296;
  const skewed = Math.pow(r, 1.35);
  return Math.min(364, Math.floor(skewed * 365));
}

function buildMessages(leadId, cleanPhone, leadName, service, status, baseMs, salesRepId, orgName) {
  const firstName = leadName.split(" ")[0];
  const lines = [
    {
      direction: "incoming",
      source: "cloud_api_chat",
      aiGenerated: false,
      text: `Hi, I'm ${firstName}. Interested in ${service}. Can you share pricing & details?`,
    },
    {
      direction: "outgoing",
      source: "ai_agent",
      aiGenerated: true,
      text: `Hello ${firstName}! Thanks for reaching out to ${orgName}. Our ${service} packages are tailored to your team size and goals. What timeline are you targeting?`,
    },
    {
      direction: "incoming",
      source: "cloud_api_chat",
      aiGenerated: false,
      text:
        status === "Price Issue"
          ? "The quote looks slightly above our budget. Do you offer flexible plans?"
          : status === "Converted"
          ? "Looks great! Let's finalize the onboarding this week."
          : "Looking to get started soon. Can your advisor call me?",
    },
    {
      direction: "outgoing",
      source: "cloud_api_chat",
      aiGenerated: false,
      text:
        status === "Converted"
          ? `Welcome aboard, ${firstName}! Onboarding details have been shared on your email.`
          : status === "Price Issue"
          ? `Sure! We have a starter tier and quarterly discount. Happy to walk you through it.`
          : `Absolutely! Our advisor has been assigned and will connect with you shortly.`,
    },
  ];

  return lines.map((line, mIdx) => ({
    messageId: `seed_infasta_wa_${leadId}_${mIdx + 1}`,
    leadId,
    contactPhone: cleanPhone,
    sender: line.direction === "incoming" ? cleanPhone : "crm",
    senderName: line.direction === "incoming" ? leadName : `${orgName} Advisor`,
    direction: line.direction,
    messageType: "text",
    text: line.text,
    timestamp: new Date(baseMs + mIdx * 180000),
    aiGenerated: line.aiGenerated,
    delivered: true,
    read: true,
    status: "read",
    source: line.source,
    salesRepId,
  }));
}

async function run() {
  const startWall = Date.now();
  const mongoUri = process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI_BETA or MONGODB_URI is not set in .env");

  await mongoose.connect(mongoUri);
  console.log("[SeedInfasta10k] Connected to MongoDB");

  const { Organization } = getMasterModels();
  const org = await Organization.findOne({ tenantDbName: tenantDbArg }).lean();
  if (!org) throw new Error(`Organization not found for tenantDbName: ${tenantDbArg}`);

  const {
    User,
    Lead,
    CallRecord,
    TelecallerAnalytics,
    Conversation,
    Message,
    Followup,
    WhatsAppTemplate,
    WhatsAppCampaign,
    WhatsAppCampaignRecipient,
  } = getTenantModels(org.tenantDbName);

  const reps = await User.find({ role: "sales person", status: { $ne: "inactive" } })
    .select("_id name email")
    .lean();

  if (!reps.length) {
    throw new Error("No active sales reps found in this organization.");
  }

  const orgServices = (org.aiSettings?.services || [])
    .map((s) => s?.name)
    .filter(Boolean);
  const services = orgServices.length > 0 ? orgServices : DEFAULT_SERVICES;

  console.log(
    `[SeedInfasta10k] Org: "${org.name}" (${org._id}) | TenantDB: ${org.tenantDbName} | Reps: ${reps.length} (${reps.map((r) => r.name).join(", ")}) | Target leads: ${TOTAL_LEADS}`
  );

  const nowMs = Date.now();
  const analyticsMap = new Map();
  let totalLeadsInserted = 0;
  let totalCallsInserted = 0;
  let totalMessagesInserted = 0;
  let totalConversationsInserted = 0;
  const followupsBatch = [];
  const sampleCampaignLeads = { term0: [], term1: [], term2: [] };

  for (let start = 0; start < TOTAL_LEADS; start += BATCH_SIZE) {
    const end = Math.min(start + BATCH_SIZE, TOTAL_LEADS);
    const leadsBatch = [];
    const callsBatch = [];
    const convsBatch = [];
    const msgsBatch = [];

    for (let i = start; i < end; i++) {
      const leadId = new mongoose.Types.ObjectId();
      const first = FIRST_NAMES[i % FIRST_NAMES.length];
      const last = LAST_NAMES[(i * 7 + Math.floor(i / FIRST_NAMES.length) * 3) % LAST_NAMES.length];
      const name = `${first} ${last}`;
      const rawPhone = `9100${String(i + 1).padStart(6, "0")}`;
      const phoneNormalized = `91${rawPhone}`;
      const rep = reps[i % reps.length];
      const service = services[i % services.length];
      const status = STATUSES[i % STATUSES.length];
      const source = SOURCES[i % SOURCES.length];
      const city = CITIES[i % CITIES.length];
      const priority = PRIORITIES[i % PRIORITIES.length];
      const company = COMPANIES[i % COMPANIES.length];
      const dealValue = 25000 + (i % 12) * 15000;

      const daysAgo = pickDateOffsetDays(i, TOTAL_LEADS);
      const minuteJitter = (i * 137) % 1080; // within the day
      const createdMs = Math.min(
        nowMs - 600000,
        nowMs - daysAgo * 86400000 - minuteJitter * 60000
      );
      const createdAt = new Date(createdMs);

      // Build status-synced call history (strictly >= createdAt and <= nowMs)
      const callEntries = [];
      const addCall = (offsetMs, callType, callStatus, duration) => {
        const calledMs = Math.min(nowMs - 5000, createdMs + offsetMs);
        const callEventId = `${org._id}:android:${crypto.randomUUID()}:${calledMs}`;
        callEntries.push({
          callEventId,
          salespersonId: rep._id,
          salespersonName: rep.name,
          callType,
          status: callStatus,
          duration,
          calledAt: new Date(calledMs),
          recordingUrl: null,
          recordingName: null,
          recordingId: null,
        });
        callsBatch.push({
          callEventId,
          organizationId: org._id,
          leadId,
          salespersonId: rep._id,
          salespersonName: rep.name,
          customerName: name,
          customerPhone: rawPhone,
          customerPhoneNormalized: rawPhone,
          callType,
          callStatus,
          duration,
          calledAt: new Date(calledMs),
          source: "Call",
          metadata: {},
          createdAt: new Date(calledMs),
          updatedAt: new Date(calledMs),
        });

        // Accumulate into TelecallerAnalytics
        const dateStr = getISTDateString(new Date(calledMs));
        const key = `${rep._id}::${dateStr}`;
        if (!analyticsMap.has(key)) {
          analyticsMap.set(key, {
            date: dateStr,
            salespersonId: String(rep._id),
            salesperson: rep.name,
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
        const agg = analyticsMap.get(key);
        agg.totalCalls += 1;
        if (callStatus === "connected") agg.connected += 1;
        else if (callStatus === "missed") agg.missed += 1;
        else if (callStatus === "rejected") agg.rejected += 1;
        else agg.notConnected += 1;
        if (callType === "incoming") agg.incoming += 1;
        else if (callType === "outgoing") agg.outgoing += 1;
        agg.talkTime += duration;
        if (duration > agg.longestCall) agg.longestCall = duration;
      };

      if (status === "Missed Call") {
        addCall(120000, "missed", "missed", 0);
      } else if (status === "Not Attended") {
        addCall(120000, "outgoing", "not-connected", 0);
      } else if (status === "Converted") {
        const d1 = 90 + (i % 9) * 20;
        addCall(120000, i % 3 === 0 ? "incoming" : "outgoing", "connected", d1);
        if (i % 2 === 0) {
          addCall(420000, "outgoing", "connected", 65 + (i % 6) * 18);
        }
      } else {
        const d1 = 45 + (i % 8) * 17;
        addCall(120000, i % 4 === 0 ? "incoming" : "outgoing", "connected", d1);
        if (i % 3 === 0) {
          addCall(360000, "outgoing", "not-connected", 0);
        }
      }

      const lastCallAt = callEntries[callEntries.length - 1].calledAt;

      // WhatsApp conversation + messages (>= createdAt)
      const waBaseMs = Math.min(nowMs - 720000, createdMs + 60000);
      const msgs = buildMessages(leadId, phoneNormalized, name, service, status, waBaseMs, rep._id, org.name);
      msgsBatch.push(...msgs);
      const lastMsg = msgs[msgs.length - 1];

      convsBatch.push({
        leadId,
        phone: phoneNormalized,
        customerName: name,
        companyName: company,
        channel: "whatsapp",
        isLead: true,
        unreadCount: lastMsg.direction === "incoming" ? 1 : 0,
        lastMessage: lastMsg.text,
        lastMessageTime: lastMsg.timestamp,
        createdAt: new Date(waBaseMs),
        updatedAt: lastMsg.timestamp,
      });

      leadsBatch.push({
        _id: leadId,
        name,
        company,
        phone: rawPhone,
        phoneNormalized,
        email: `${first.toLowerCase()}.${last.toLowerCase()}.${i + 1}@example.com`,
        service,
        services: [service],
        source,
        status,
        convertedAt: status === "Converted" ? lastCallAt : null,
        priority,
        dealValue,
        city,
        assignedTo: rep._id,
        notes: `${service} enquiry from ${company} (${city}).`,
        lastMessage: lastMsg.text,
        lastActivity: lastMsg.timestamp,
        hasUnread: false,
        unreadCount: 0,
        callCount: callEntries.length,
        repCallCounts: [
          {
            salespersonId: rep._id,
            salespersonName: rep.name,
            count: callEntries.length,
            lastCalledAt: lastCallAt,
          },
        ],
        lastCallAt,
        callHistory: callEntries,
        recordings: [],
        createdAt,
        updatedAt: lastCallAt,
      });

      // Collect ~250 AI Follow-ups from recent Follow Up / Price Issue / Missed Call leads
      if (
        followupsBatch.length < 250 &&
        daysAgo <= 30 &&
        ["Follow Up", "Price Issue", "Missed Call", "New"].includes(status)
      ) {
        followupsBatch.push({
          callFollowupKey: `seed_infasta_ai_followup_${leadId}`,
          leadId,
          leadName: name,
          type: i % 3 === 0 ? "WhatsApp" : "Call",
          date: getISTDateString(new Date(nowMs + (followupsBatch.length % 5) * 86400000)),
          time: `${10 + (followupsBatch.length % 7)}:30`,
          priority,
          notes: `AI Agent follow-up for ${service} (${company}): customer asked for callback & quote.`,
          author: "AI Agent",
          done: false,
        });
      }

      if (i % 5 === 0 && sampleCampaignLeads.term0.length < 400 && service === services[0]) {
        sampleCampaignLeads.term0.push({ _id: leadId, name, phone: phoneNormalized, service });
      } else if (i % 5 === 1 && sampleCampaignLeads.term1.length < 400 && service === services[1 % services.length]) {
        sampleCampaignLeads.term1.push({ _id: leadId, name, phone: phoneNormalized, service });
      } else if (i % 5 === 2 && sampleCampaignLeads.term2.length < 400 && service === services[2 % services.length]) {
        sampleCampaignLeads.term2.push({ _id: leadId, name, phone: phoneNormalized, service });
      }
    }

    await Lead.insertMany(leadsBatch, { ordered: false });
    await CallRecord.insertMany(callsBatch, { ordered: false });
    await Conversation.insertMany(convsBatch, { ordered: false });
    await Message.insertMany(msgsBatch, { ordered: false });

    totalLeadsInserted += leadsBatch.length;
    totalCallsInserted += callsBatch.length;
    totalConversationsInserted += convsBatch.length;
    totalMessagesInserted += msgsBatch.length;
    console.log(`[SeedInfasta10k] Progress: ${totalLeadsInserted}/${TOTAL_LEADS} leads inserted...`);
  }

  // Upsert TelecallerAnalytics using exact counts from generated CallRecords
  console.log(`[SeedInfasta10k] Writing ${analyticsMap.size} TelecallerAnalytics daily doc(s)...`);
  const bulkOps = [...analyticsMap.values()].map((row) => ({
    updateOne: {
      filter: { date: row.date, salespersonId: row.salespersonId },
      update: {
        $setOnInsert: { salesperson: row.salesperson },
        $inc: {
          totalCalls: row.totalCalls,
          connected: row.connected,
          notConnected: row.notConnected,
          missed: row.missed,
          rejected: row.rejected,
          incoming: row.incoming,
          outgoing: row.outgoing,
          talkTime: row.talkTime,
        },
        $max: { longestCall: row.longestCall },
      },
      upsert: true,
    },
  }));
  if (bulkOps.length > 0) {
    for (let i = 0; i < bulkOps.length; i += 500) {
      await TelecallerAnalytics.bulkWrite(bulkOps.slice(i, i + 500));
    }
  }

  // Seed AI Follow-ups
  if (followupsBatch.length > 0) {
    await Followup.insertMany(followupsBatch, { ordered: false });
  }

  // Seed WhatsApp Templates & Campaigns
  const tpl1 = await WhatsAppTemplate.findOneAndUpdate(
    { name: "infasta_service_overview" },
    {
      $set: {
        metaTemplateId: "tpl_infasta_overview",
        name: "infasta_service_overview",
        language: "en_US",
        category: "MARKETING",
        status: "APPROVED",
        variableCount: 2,
        variableNames: ["name", "service"],
        components: [
          { type: "HEADER", format: "TEXT", text: `${org.name} — Quick Overview` },
          { type: "BODY", format: "TEXT", text: "Hi {{1}}, explore how our {{2}} solution helps teams grow faster. Reply YES for a demo." },
          { type: "FOOTER", format: "TEXT", text: org.name },
        ],
        lastSyncedAt: new Date(),
      },
    },
    { upsert: true, returnDocument: "after" }
  );

  const tpl2 = await WhatsAppTemplate.findOneAndUpdate(
    { name: "infasta_quarterly_offer" },
    {
      $set: {
        metaTemplateId: "tpl_infasta_offer",
        name: "infasta_quarterly_offer",
        language: "en_US",
        category: "MARKETING",
        status: "APPROVED",
        variableCount: 2,
        variableNames: ["name", "service"],
        components: [
          { type: "HEADER", format: "TEXT", text: "Limited-Time Quarterly Offer" },
          { type: "BODY", format: "TEXT", text: "Hello {{1}}, unlock special onboarding benefits for {{2}} this quarter." },
          { type: "FOOTER", format: "TEXT", text: org.name },
        ],
        lastSyncedAt: new Date(),
      },
    },
    { upsert: true, returnDocument: "after" }
  );

  const campaignsDef = [
    { name: "Q4 Service Overview Broadcast", tpl: tpl1, status: "Completed", leads: sampleCampaignLeads.term0 },
    { name: "Annual Renewal & Upgrade Drive", tpl: tpl2, status: "Completed", leads: sampleCampaignLeads.term1 },
    { name: "Upcoming Product Demo Invite", tpl: tpl1, status: "Scheduled", leads: sampleCampaignLeads.term2 },
  ];

  for (const c of campaignsDef) {
    const isDone = c.status === "Completed";
    let sent = 0, delivered = 0, read = 0, failed = 0, queued = 0;
    if (isDone) {
      c.leads.forEach((_, idx) => {
        if (idx % 12 === 11) failed++;
        else {
          sent++;
          if (idx % 5 !== 4) delivered++;
          if (idx % 3 !== 2) read++;
        }
      });
    } else queued = c.leads.length;

    const cDoc = await WhatsAppCampaign.findOneAndUpdate(
      { name: c.name },
      {
        $set: {
          name: c.name,
          templateId: c.tpl._id,
          templateName: c.tpl.name,
          templateLanguage: c.tpl.language,
          variableMappings: [
            { paramIndex: "1", sourceType: "lead_field", fieldKey: "name", fallback: "Customer" },
            { paramIndex: "2", sourceType: "lead_field", fieldKey: "service", fallback: services[0] },
          ],
          audienceCriteria: { filterType: "filtered", requireConsent: true },
          status: c.status,
          scheduleType: isDone ? "immediate" : "once",
          scheduledAt: isDone ? null : new Date(nowMs + 86400000),
          totalRecipients: c.leads.length,
          queuedCount: queued,
          sentCount: sent,
          deliveredCount: delivered,
          readCount: read,
          failedCount: failed,
          skippedCount: 0,
          startedAt: isDone ? new Date(nowMs - 7200000) : null,
          completedAt: isDone ? new Date(nowMs - 5400000) : null,
          createdByName: org.name,
        },
      },
      { upsert: true, returnDocument: "after" }
    );

    await WhatsAppCampaignRecipient.deleteMany({ campaignId: cDoc._id });
    if (c.leads.length > 0) {
      const rRows = c.leads.map((l, idx) => {
        let rStatus = "Queued", sentAt = null, deliveredAt = null, readAt = null;
        if (isDone) {
          const ts = nowMs - 7200000 + idx * 5000;
          if (idx % 12 === 11) rStatus = "Failed";
          else {
            sentAt = new Date(ts);
            if (idx % 3 !== 2) { rStatus = "Read"; deliveredAt = new Date(ts + 2000); readAt = new Date(ts + 15000); }
            else if (idx % 5 !== 4) { rStatus = "Delivered"; deliveredAt = new Date(ts + 2000); }
            else rStatus = "Sent";
          }
        }
        return {
          campaignId: cDoc._id,
          leadId: l._id,
          recipientPhone: l.phone,
          recipientName: l.name,
          renderedParameters: [l.name, l.service],
          metaMessageId: isDone && rStatus !== "Failed" ? `wamid.infasta.${cDoc._id}.${idx + 1}` : null,
          status: rStatus,
          sentAt,
          deliveredAt,
          readAt,
        };
      });
      await WhatsAppCampaignRecipient.insertMany(rRows, { ordered: false });
    }
  }

  const elapsed = ((Date.now() - startWall) / 1000).toFixed(1);
  console.log(
    `[SeedInfasta10k] DONE in ${elapsed}s! Leads: ${totalLeadsInserted}, CallRecords: ${totalCallsInserted}, Conversations: ${totalConversationsInserted}, Messages: ${totalMessagesInserted}, AI Follow-ups: ${followupsBatch.length}, Analytics docs: ${analyticsMap.size}, Campaigns: ${campaignsDef.length}.`
  );
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[SeedInfasta10k] Error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
