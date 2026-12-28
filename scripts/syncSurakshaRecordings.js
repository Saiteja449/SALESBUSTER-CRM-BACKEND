import crypto from "crypto";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";
import { getISTDateString } from "../ai/assistant/dateUtils.js";

dotenv.config();

const TENANT_DB = "sb_tenant_suraksha_life_insurance_1e064f";
const SOURCE_PHONES = new Set(["6303132974", "8758396038", "7288909906"]);
const SOURCE_NAMES = new Set(["vijay", "sahil", "saiteja"]);

const FIRST_NAMES = [
  "Aarav", "Bhavya", "Chirag", "Deepika", "Eshan", "Falguni", "Gautam", "Harshita",
  "Ishaan", "Juhi", "Kartikeya", "Lavanya", "Mihir", "Niharika", "Ojas", "Prerna",
  "Raghav", "Saanvi", "Tanmay", "Urvashi", "Vaibhav", "Yashika", "Zoya", "Anshuman",
  "Bhumi", "Dhruv", "Eshita", "Hrithik", "Krutika", "Nakul",
];
const LAST_NAMES = [
  "Sharma", "Verma", "Patel", "Reddy", "Nair", "Iyer", "Kulkarni", "Deshmukh",
  "Gupta", "Singh", "Malhotra", "Mehta", "Joshi", "Bansal", "Chatterjee", "Menon",
];
const SERVICES = [
  "Term Life Insurance",
  "ULIP & Child Education Plan",
  "Retirement & Annuity Plan",
  "Whole Life & Endowment Plan",
];
const CITIES = ["Hyderabad", "Pune", "Mumbai", "Bengaluru", "Delhi", "Chennai", "Ahmedabad", "Kolkata"];
const SOURCES = ["Meta Ads", "Google Ads", "Website Form", "WhatsApp", "Call"];
const STATUSES = ["Follow Up", "Converted", "New", "Price Issue", "Missed Call", "Not Attended"];
const PRIORITIES = ["High", "Medium", "Low"];

function pickSourceRec(pool, idx) {
  return pool[idx % pool.length];
}

function makeRecDoc(sourceRec, overrides = {}) {
  return {
    _id: overrides._id || new mongoose.Types.ObjectId(),
    callEventId: overrides.callEventId || null,
    name: sourceRec.name,
    url: sourceRec.url,
    audioDeletedAt: null,
    transcription: sourceRec.transcription || "",
    analysis: sourceRec.analysis || "",
    analysisStatus: "completed",
    analysisError: "",
    duration: Number(sourceRec.duration || 130),
    salespersonId: overrides.salespersonId || null,
    salespersonName: overrides.salespersonName || "",
    uploadedAt: overrides.uploadedAt || new Date(),
  };
}

function last10(phone) {
  return String(phone || "").replace(/\D/g, "").slice(-10);
}

async function run() {
  const mongoUri = process.env.MONGODB_URI_BETA || process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI_BETA or MONGODB_URI is not set in .env");

  await mongoose.connect(mongoUri);
  console.log("[SyncSuraksha] Connected to MongoDB");

  const { Organization } = getMasterModels();
  const org = await Organization.findOne({ tenantDbName: TENANT_DB }).lean();
  if (!org) throw new Error(`Organization not found for ${TENANT_DB}`);

  const {
    User,
    Lead,
    CallRecord,
    TelecallerAnalytics,
    Conversation,
    Message,
    Followup,
  } = getTenantModels(TENANT_DB);

  const reps = await User.find({ role: "sales person", status: { $ne: "inactive" } })
    .select("_id name email")
    .lean();
  if (!reps.length) throw new Error("No active sales reps found.");

  // 1. Load source recordings from vijay / Sahil / Saiteja
  const allLeads = await Lead.find({}).sort({ createdAt: 1 });
  const sourcePool = [];
  for (const l of allLeads) {
    if (!SOURCE_PHONES.has(last10(l.phone)) && !SOURCE_NAMES.has(String(l.name || "").trim().toLowerCase())) continue;
    for (const r of l.recordings || []) {
      if (r.url && r.analysisStatus === "completed") {
        sourcePool.push({
          leadName: l.name,
          name: r.name,
          url: r.url,
          duration: Number(r.duration || 130),
          transcription: r.transcription || "",
          analysis: r.analysis || "",
        });
      }
    }
  }
  if (!sourcePool.length) {
    throw new Error("No completed recordings found on vijay/Sahil/Saiteja!");
  }
  console.log(
    "[SyncSuraksha] Source recording pool:",
    sourcePool.map((s) => `${s.leadName}:${s.name}(${s.duration}s)`).join(", ")
  );

  // 2. Replace ALL other leads' recordings & fix connected calls without recordings + status mismatches
  const nowMs = Date.now();
  let replacedRecs = 0;
  let fixedConnNoRec = 0;
  let fixedMissed = 0;
  let fixedNotAtt = 0;
  let fixedConvBad = 0;

  for (let i = 0; i < allLeads.length; i++) {
    const lead = allLeads[i];
    const p10 = last10(lead.phone);
    const nl = String(lead.name || "").trim().toLowerCase();
    const isSourceLead = SOURCE_PHONES.has(p10) || SOURCE_NAMES.has(nl);
    if (isSourceLead || nl === "test user") continue;

    const assignedRep =
      reps.find((r) => String(r._id) === String(lead.assignedTo)) || reps[i % reps.length];
    const srcRec = pickSourceRec(sourcePool, i);

    let callHistory = Array.isArray(lead.callHistory) ? [...lead.callHistory] : [];

    // Remove stray missed/not-connected calls from Converted leads
    if (lead.status === "Converted") {
      const beforeLen = callHistory.length;
      callHistory = callHistory.filter(
        (c) => c.status !== "missed" && c.callType !== "missed" && c.status !== "not-connected"
      );
      if (callHistory.length < beforeLen) {
        fixedConvBad++;
        await CallRecord.deleteMany({
          leadId: lead._id,
          $or: [{ callStatus: "missed" }, { callType: "missed" }, { callStatus: "not-connected" }],
        });
      }
    }

    // Ensure every connected call has a real recording from sourcePool with matching duration
    const newRecordings = [];
    for (let cIdx = 0; cIdx < callHistory.length; cIdx++) {
      const ch = callHistory[cIdx];
      if (ch.status === "connected") {
        const chosen = pickSourceRec(sourcePool, i + cIdx);
        const recId = new mongoose.Types.ObjectId();
        const hadNoRec = !ch.recordingUrl;
        if (hadNoRec) fixedConnNoRec++;
        else replacedRecs++;

        ch.recordingId = recId;
        ch.recordingUrl = chosen.url;
        ch.recordingName = chosen.name;
        ch.duration = chosen.duration;

        newRecordings.push(
          makeRecDoc(chosen, {
            _id: recId,
            callEventId: ch.callEventId || null,
            salespersonId: ch.salespersonId || assignedRep._id,
            salespersonName: ch.salespersonName || assignedRep.name,
            uploadedAt: ch.calledAt || lead.createdAt || new Date(),
          })
        );

        if (ch.callEventId) {
          await CallRecord.updateOne(
            { callEventId: ch.callEventId },
            {
              $set: {
                recordingId: recId,
                recordingUrl: chosen.url,
                recordingName: chosen.name,
                duration: chosen.duration,
              },
            }
          );
        }
      }
    }

    // If lead had NO connected call at all but isn't strictly Missed/Not Attended, ensure 1 recording
    if (newRecordings.length === 0 && !["Missed Call", "Not Attended"].includes(lead.status)) {
      const recId = new mongoose.Types.ObjectId();
      const calledAt = new Date(Math.min(nowMs - 30000, new Date(lead.createdAt).getTime() + 60000));
      const evtId = `${org._id}:android:${crypto.randomUUID()}:${calledAt.getTime()}`;
      callHistory.push({
        callEventId: evtId,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        callType: "outgoing",
        status: "connected",
        duration: srcRec.duration,
        calledAt,
        recordingUrl: srcRec.url,
        recordingName: srcRec.name,
        recordingId: recId,
      });
      newRecordings.push(
        makeRecDoc(srcRec, {
          _id: recId,
          callEventId: evtId,
          salespersonId: assignedRep._id,
          salespersonName: assignedRep.name,
          uploadedAt: calledAt,
        })
      );
      await CallRecord.create({
        callEventId: evtId,
        organizationId: org._id,
        leadId: lead._id,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        customerName: lead.name,
        customerPhone: lead.phone,
        callType: "outgoing",
        callStatus: "connected",
        duration: srcRec.duration,
        calledAt,
        source: "Call",
        recordingId: recId,
        recordingUrl: srcRec.url,
        recordingName: srcRec.name,
      });
      fixedConnNoRec++;
    }

    // Ensure Missed Call leads have a missed call log
    if (lead.status === "Missed Call" && !callHistory.some((c) => c.status === "missed" || c.callType === "missed")) {
      const calledAt = new Date(Math.min(nowMs - 10000, new Date(lead.createdAt).getTime() + 120000));
      const evtId = `${org._id}:android:${crypto.randomUUID()}:${calledAt.getTime()}`;
      callHistory.push({
        callEventId: evtId,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        callType: "missed",
        status: "missed",
        duration: 0,
        calledAt,
        recordingUrl: null,
        recordingName: null,
        recordingId: null,
      });
      await CallRecord.create({
        callEventId: evtId,
        organizationId: org._id,
        leadId: lead._id,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        customerName: lead.name,
        customerPhone: lead.phone,
        callType: "missed",
        callStatus: "missed",
        duration: 0,
        calledAt,
        source: "Call",
      });
      fixedMissed++;
    }

    // Ensure Not Attended leads have a not-connected call log
    if (lead.status === "Not Attended" && !callHistory.some((c) => c.status === "not-connected")) {
      const calledAt = new Date(Math.min(nowMs - 10000, new Date(lead.createdAt).getTime() + 120000));
      const evtId = `${org._id}:android:${crypto.randomUUID()}:${calledAt.getTime()}`;
      callHistory.push({
        callEventId: evtId,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        callType: "outgoing",
        status: "not-connected",
        duration: 0,
        calledAt,
        recordingUrl: null,
        recordingName: null,
        recordingId: null,
      });
      await CallRecord.create({
        callEventId: evtId,
        organizationId: org._id,
        leadId: lead._id,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        customerName: lead.name,
        customerPhone: lead.phone,
        callType: "outgoing",
        callStatus: "not-connected",
        duration: 0,
        calledAt,
        source: "Call",
      });
      fixedNotAtt++;
    }

    lead.callHistory = callHistory;
    lead.recordings = newRecordings;
    lead.callCount = callHistory.length;
    const latest = callHistory.reduce(
      (max, c) => (new Date(c.calledAt).getTime() > max ? new Date(c.calledAt).getTime() : max),
      0
    );
    if (latest > 0) lead.lastCallAt = new Date(latest);
    lead.repCallCounts = [
      {
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        count: callHistory.length,
        lastCalledAt: lead.lastCallAt || new Date(),
      },
    ];
    await lead.save();
  }

  console.log(
    `[SyncSuraksha] Replaced=${replacedRecs}, FixedConnNoRec=${fixedConnNoRec}, FixedMissed=${fixedMissed}, FixedNotAtt=${fixedNotAtt}, FixedConvBad=${fixedConvBad}`
  );

  // 3. Update 12 previous non-Converted leads as follow-ups today (2026-12-28)
  const prevEligible = allLeads
    .filter((l) => {
      const p10 = last10(l.phone);
      const nl = String(l.name || "").trim().toLowerCase();
      if (SOURCE_PHONES.has(p10) || SOURCE_NAMES.has(nl) || nl === "test user") return false;
      if (l.status === "Converted") return false;
      return !p10.startsWith("930001");
    })
    .slice(0, 12);

  let prevFollowupsUpdated = 0;
  for (let i = 0; i < prevEligible.length; i++) {
    const lead = prevEligible[i];
    const assignedRep =
      reps.find((r) => String(r._id) === String(lead.assignedTo)) || reps[i % reps.length];
    const srcRec = pickSourceRec(sourcePool, i);
    const fuKey = `sync_20261228_fu_${lead._id}`;
    const alreadyDid = (lead.callHistory || []).some((c) => String(c.callEventId || "").includes(fuKey));
    if (alreadyDid) continue;

    const calledAt = new Date(nowMs - (12 - i) * 60000);
    const evtId = `${org._id}:android:${crypto.randomUUID()}:${calledAt.getTime()}_${fuKey}`;
    const scenario =
      i % 6 === 4 ? "missed" : i % 6 === 5 ? "not-connected" : "connected";

    if (scenario === "connected") {
      const recId = new mongoose.Types.ObjectId();
      lead.callHistory.push({
        callEventId: evtId,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        callType: i % 2 === 0 ? "outgoing" : "incoming",
        status: "connected",
        duration: srcRec.duration,
        calledAt,
        recordingUrl: srcRec.url,
        recordingName: srcRec.name,
        recordingId: recId,
      });
      lead.recordings.push(
        makeRecDoc(srcRec, {
          _id: recId,
          callEventId: evtId,
          salespersonId: assignedRep._id,
          salespersonName: assignedRep.name,
          uploadedAt: calledAt,
        })
      );
      await CallRecord.create({
        callEventId: evtId,
        organizationId: org._id,
        leadId: lead._id,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        customerName: lead.name,
        customerPhone: lead.phone,
        callType: i % 2 === 0 ? "outgoing" : "incoming",
        callStatus: "connected",
        duration: srcRec.duration,
        calledAt,
        source: "Call",
        recordingId: recId,
        recordingUrl: srcRec.url,
        recordingName: srcRec.name,
      });
      lead.status = i % 6 === 1 ? "Price Issue" : "Follow Up";
    } else if (scenario === "missed") {
      lead.callHistory.push({
        callEventId: evtId,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        callType: "missed",
        status: "missed",
        duration: 0,
        calledAt,
        recordingUrl: null,
        recordingName: null,
        recordingId: null,
      });
      await CallRecord.create({
        callEventId: evtId,
        organizationId: org._id,
        leadId: lead._id,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        customerName: lead.name,
        customerPhone: lead.phone,
        callType: "missed",
        callStatus: "missed",
        duration: 0,
        calledAt,
        source: "Call",
      });
      lead.status = "Missed Call";
    } else {
      lead.callHistory.push({
        callEventId: evtId,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        callType: "outgoing",
        status: "not-connected",
        duration: 0,
        calledAt,
        recordingUrl: null,
        recordingName: null,
        recordingId: null,
      });
      await CallRecord.create({
        callEventId: evtId,
        organizationId: org._id,
        leadId: lead._id,
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        customerName: lead.name,
        customerPhone: lead.phone,
        callType: "outgoing",
        callStatus: "not-connected",
        duration: 0,
        calledAt,
        source: "Call",
      });
      lead.status = "Not Attended";
    }

    lead.callCount = lead.callHistory.length;
    lead.lastCallAt = calledAt;
    lead.repCallCounts = [
      {
        salespersonId: assignedRep._id,
        salespersonName: assignedRep.name,
        count: lead.callHistory.length,
        lastCalledAt: calledAt,
      },
    ];

    const waMsgId = `seed_20261228_fu_wa_${lead._id}`;
    const waText = `Hi ${(lead.name || "there").split(" ")[0]}, following up on your ${lead.service} enquiry. Please let us know if you'd like to review the updated illustration today.`;
    if (!(await Message.findOne({ messageId: waMsgId }).lean())) {
      await Message.create({
        messageId: waMsgId,
        leadId: lead._id,
        contactPhone: String(lead.phoneNormalized || lead.phone).replace(/\D/g, ""),
        sender: "crm",
        senderName: "Suraksha Life Advisor",
        direction: "outgoing",
        messageType: "text",
        text: waText,
        timestamp: calledAt,
        aiGenerated: true,
        delivered: true,
        read: true,
        status: "read",
        source: "ai_agent",
        salesRepId: assignedRep._id,
      });
      await Conversation.findOneAndUpdate(
        { leadId: lead._id, channel: "whatsapp" },
        {
          $set: {
            phone: String(lead.phoneNormalized || lead.phone).replace(/\D/g, ""),
            customerName: lead.name,
            channel: "whatsapp",
            isLead: true,
            lastMessage: waText,
            lastMessageTime: calledAt,
          },
        },
        { upsert: true, returnDocument: "after" }
      );
      lead.lastMessage = waText;
      lead.lastActivity = calledAt;
    }

    await lead.save();
    prevFollowupsUpdated++;
  }
  console.log(`[SyncSuraksha] Updated ${prevFollowupsUpdated} previous leads as today's follow-ups.`);

  // 4. Create 30 NEW leads for today (2026-12-28) with real Sahil/vijay recordings (idempotent by phone)
  let newLeadsCreated = 0;
  for (let i = 0; i < 30; i++) {
    const phone = `930001${String(i + 1).padStart(4, "0")}`;
    const existing = await Lead.findOne({ phone }).lean();
    if (existing) continue;

    const first = FIRST_NAMES[i % FIRST_NAMES.length];
    const last = LAST_NAMES[(i * 5 + 1) % LAST_NAMES.length];
    const name = `${first} ${last}`;
    const rep = reps[i % reps.length];
    const status = STATUSES[(i + Math.floor(i / reps.length)) % STATUSES.length];
    const service = SERVICES[(i * 3 + Math.floor(i / 4)) % SERVICES.length];
    const city = CITIES[i % CITIES.length];
    const source = SOURCES[i % SOURCES.length];
    const priority = PRIORITIES[i % PRIORITIES.length];
    const dealValue = service.includes("Retirement") ? 200000 + (i % 4) * 25000
      : service.includes("ULIP") ? 120000 + (i % 4) * 20000
      : 28000 + (i % 5) * 5000;

    const createdAt = new Date(nowMs - (30 - i) * 60000);
    const firstCallAt = new Date(createdAt.getTime() + 15000);
    const srcRec = pickSourceRec(sourcePool, i);
    const leadId = new mongoose.Types.ObjectId();
    const recId = new mongoose.Types.ObjectId();
    const evtId1 = `${org._id}:android:${crypto.randomUUID()}:${firstCallAt.getTime()}`;

    const callHistory = [
      {
        callEventId: evtId1,
        salespersonId: rep._id,
        salespersonName: rep.name,
        callType: i % 4 === 0 ? "incoming" : "outgoing",
        status: "connected",
        duration: srcRec.duration,
        calledAt: firstCallAt,
        recordingUrl: srcRec.url,
        recordingName: srcRec.name,
        recordingId: recId,
      },
    ];
    const callsToInsert = [
      {
        callEventId: evtId1,
        organizationId: org._id,
        leadId,
        salespersonId: rep._id,
        salespersonName: rep.name,
        customerName: name,
        customerPhone: phone,
        callType: i % 4 === 0 ? "incoming" : "outgoing",
        callStatus: "connected",
        duration: srcRec.duration,
        calledAt: firstCallAt,
        source: "Call",
        recordingId: recId,
        recordingUrl: srcRec.url,
        recordingName: srcRec.name,
      },
    ];

    let lastCallAt = firstCallAt;
    if (status === "Missed Call" || status === "Not Attended") {
      const secondCallAt = new Date(firstCallAt.getTime() + 20000);
      const evtId2 = `${org._id}:android:${crypto.randomUUID()}:${secondCallAt.getTime()}`;
      const isMissed = status === "Missed Call";
      callHistory.push({
        callEventId: evtId2,
        salespersonId: rep._id,
        salespersonName: rep.name,
        callType: isMissed ? "missed" : "outgoing",
        status: isMissed ? "missed" : "not-connected",
        duration: 0,
        calledAt: secondCallAt,
        recordingUrl: null,
        recordingName: null,
        recordingId: null,
      });
      callsToInsert.push({
        callEventId: evtId2,
        organizationId: org._id,
        leadId,
        salespersonId: rep._id,
        salespersonName: rep.name,
        customerName: name,
        customerPhone: phone,
        callType: isMissed ? "missed" : "outgoing",
        callStatus: isMissed ? "missed" : "not-connected",
        duration: 0,
        calledAt: secondCallAt,
        source: "Call",
      });
      lastCallAt = secondCallAt;
    }

    const waText = `Hi ${first}, thanks for reaching out to Suraksha Life Insurance for ${service}. Our advisor ${rep.name} has shared your quote details.`;
    await Lead.create({
      _id: leadId,
      name,
      phone,
      phoneNormalized: `91${phone}`,
      email: `${first.toLowerCase()}.${last.toLowerCase()}.d28_${i + 1}@example.com`,
      service,
      services: [service],
      source,
      status,
      convertedAt: status === "Converted" ? lastCallAt : null,
      priority,
      dealValue,
      city,
      assignedTo: rep._id,
      notes: `${service} enquiry from ${city} (2026-12-28). Assigned to ${rep.name}.`,
      lastMessage: waText,
      lastActivity: lastCallAt,
      callCount: callHistory.length,
      repCallCounts: [{ salespersonId: rep._id, salespersonName: rep.name, count: callHistory.length, lastCalledAt: lastCallAt }],
      lastCallAt,
      callHistory,
      recordings: [
        makeRecDoc(srcRec, {
          _id: recId,
          callEventId: evtId1,
          salespersonId: rep._id,
          salespersonName: rep.name,
          uploadedAt: firstCallAt,
        }),
      ],
      createdAt,
      updatedAt: lastCallAt,
    });

    await CallRecord.insertMany(callsToInsert);

    await Message.create({
      messageId: `seed_20261228_wa_${leadId}_1`,
      leadId,
      contactPhone: `91${phone}`,
      sender: `91${phone}`,
      senderName: name,
      direction: "incoming",
      messageType: "text",
      text: `Hi, I'm ${first}. Interested in ${service}. Please share premium details.`,
      timestamp: createdAt,
      delivered: true,
      read: true,
      status: "read",
      source: "cloud_api_chat",
      salesRepId: rep._id,
    });
    await Message.create({
      messageId: `seed_20261228_wa_${leadId}_2`,
      leadId,
      contactPhone: `91${phone}`,
      sender: "crm",
      senderName: "Suraksha Life Advisor",
      direction: "outgoing",
      messageType: "text",
      text: waText,
      timestamp: lastCallAt,
      aiGenerated: true,
      delivered: true,
      read: true,
      status: "read",
      source: "ai_agent",
      salesRepId: rep._id,
    });
    await Conversation.create({
      leadId,
      phone: `91${phone}`,
      customerName: name,
      channel: "whatsapp",
      isLead: true,
      unreadCount: 0,
      lastMessage: waText,
      lastMessageTime: lastCallAt,
    });

    if (["Follow Up", "Price Issue", "Missed Call", "New"].includes(status)) {
      await Followup.create({
        callFollowupKey: `seed_20261228_ai_fu_${leadId}`,
        leadId,
        leadName: name,
        type: i % 3 === 0 ? "WhatsApp" : "Call",
        date: getISTDateString(new Date(nowMs + (i % 3) * 86400000)),
        time: `${10 + (i % 6)}:30`,
        priority,
        notes: `AI Agent follow-up for ${service}: customer requested callback & benefit illustration.`,
        author: "AI Agent",
        done: false,
      });
    }

    newLeadsCreated++;
  }
  console.log(`[SyncSuraksha] Created ${newLeadsCreated} new leads for today (2026-12-28).`);

  // 5. Rebuild TelecallerAnalytics from CallRecord
  await TelecallerAnalytics.deleteMany({});
  const allCalls = await CallRecord.find({}).lean();
  const agg = new Map();
  for (const cr of allCalls) {
    const d = getISTDateString(cr.calledAt || cr.createdAt || new Date());
    const k = `${cr.salespersonId}::${d}`;
    if (!agg.has(k)) {
      agg.set(k, {
        date: d,
        salespersonId: String(cr.salespersonId),
        salesperson: cr.salespersonName || "Sales Representative",
        totalCalls: 0, connected: 0, notConnected: 0, missed: 0, rejected: 0,
        incoming: 0, outgoing: 0, talkTime: 0, longestCall: 0,
      });
    }
    const row = agg.get(k);
    row.totalCalls++;
    if (cr.callStatus === "connected") row.connected++;
    else if (cr.callStatus === "missed") row.missed++;
    else if (cr.callStatus === "rejected") row.rejected++;
    else row.notConnected++;
    if (cr.callType === "incoming") row.incoming++;
    else if (cr.callType === "outgoing") row.outgoing++;
    const dur = Number(cr.duration || 0);
    row.talkTime += dur;
    if (dur > row.longestCall) row.longestCall = dur;
  }
  if (agg.size > 0) await TelecallerAnalytics.insertMany([...agg.values()]);

  // 6. Final Audit
  const finalLeads = await Lead.find({}).lean();
  let connNoRec = 0, countMismatch = 0, missedNoLog = 0, notAttNoLog = 0, convWithBad = 0;
  for (const x of finalLeads) {
    const nl = String(x.name || "").trim().toLowerCase();
    if (nl === "test user") continue;
    const ch = x.callHistory || [];
    if (x.callCount !== ch.length) countMismatch++;
    for (const c of ch) {
      if (c.status === "connected" && !c.recordingUrl) connNoRec++;
    }
    const hasM = ch.some((c) => c.status === "missed" || c.callType === "missed");
    const hasNC = ch.some((c) => c.status === "not-connected");
    if (x.status === "Missed Call" && !hasM) missedNoLog++;
    if (x.status === "Not Attended" && !hasNC) notAttNoLog++;
    if (x.status === "Converted" && (hasM || hasNC)) convWithBad++;
  }
  console.log("[SyncSuraksha] FINAL AUDIT:", {
    totalLeads: finalLeads.length,
    newLeadsCreated,
    prevFollowupsUpdated,
    analyticsDocs: agg.size,
    connNoRec,
    countMismatch,
    missedNoLog,
    notAttNoLog,
    convWithBad,
  });

  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[SyncSuraksha] Error:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
