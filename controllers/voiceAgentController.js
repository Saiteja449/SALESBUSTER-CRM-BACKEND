import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import { z } from "zod";
import { toInternationalPhone, normalizePhoneDigits } from "../utils/phoneUtils.js";
import { findLeadByPhone } from "../services/telephony/telephonyService.js";
import { sendMessageFromCRM } from "../whatsapp/whatsappService.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const KB_FILE_PATH = path.resolve(__dirname, "../data/salesbuster_kb_2026-12-16.md");

// Mon-Sat, Morning 10 AM - 12 PM & Afternoon 2 PM - 5 PM IST (30-min slots)
const DEFAULT_IST_SLOTS = [
  "10:00", "10:30", "11:00", "11:30",
  "14:00", "14:30", "15:00", "15:30", "16:00", "16:30",
];

const SUPPORT_CATEGORY_MAP = {
  login: "technical_issue",
  account_access: "technical_issue",
  lead_management: "leads_pipeline",
  leads_pipeline: "leads_pipeline",
  integrations: "whatsapp_meta",
  whatsapp_meta: "whatsapp_meta",
  call_recording: "call_recording",
  followup_reminders: "leads_pipeline",
  subscription: "billing",
  billing: "billing",
  mobile_application: "technical_issue",
  technical_support: "technical_issue",
  technical_issue: "technical_issue",
  feature_request: "feature_request",
  general: "general",
};

const VALID_LEAD_SOURCES = new Set([
  "Email", "WhatsApp", "Instagram", "Meta Ads", "Google Ads", "YouTube",
  "Justdial", "LinkedIn Ads", "Website Form", "Website Chat", "Call",
  "Manual Entry", "Mobile App", "Excel Import",
]);

function mapLeadSource(rawSource = "") {
  const s = String(rawSource || "").trim();
  if (VALID_LEAD_SOURCES.has(s)) return s;
  return "Call";
}

function getTodayISTDate(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function normalizeVoiceDate(rawDate = "") {
  const raw = String(rawDate || "").trim();
  if (!raw || /^today$/i.test(raw)) return getTodayISTDate(0);
  if (/^tomorrow$/i.test(raw)) return getTodayISTDate(1);
  const isoPrefix = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoPrefix) return isoPrefix[1];
  const dmy = raw.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return raw;
}

function normalizeVoiceTime(rawTime = "") {
  const raw = String(rawTime || "").trim();
  if (!raw) return "";
  const ampm = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
  if (ampm) {
    let hour = Number(ampm[1]);
    const min = ampm[2];
    const meridiem = ampm[3].toUpperCase();
    if (meridiem === "PM" && hour < 12) hour += 12;
    if (meridiem === "AM" && hour === 12) hour = 0;
    return `${String(hour).padStart(2, "0")}:${min}`;
  }
  const h24 = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (h24) {
    return `${String(Number(h24[1])).padStart(2, "0")}:${h24[2]}`;
  }
  return raw;
}

function parseDateAndTime(datetimeStr = "") {
  const raw = String(datetimeStr || "").trim();
  if (!raw) return { date: getTodayISTDate(), time: "11:00" };
  const isoMatch = raw.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})/);
  if (isoMatch) return { date: isoMatch[1], time: isoMatch[2] };
  const dateOnly = raw.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dateOnly) return { date: dateOnly[1], time: "11:00" };
  return { date: getTodayISTDate(), time: "11:00" };
}

function sanitizeLeadResponse(lead) {
  if (!lead) return null;
  return {
    id: String(lead._id || lead.id),
    name: lead.name || "",
    phone: lead.phone || "",
    phoneNormalized: lead.phoneNormalized || "",
    email: lead.email || "",
    company: lead.company || "",
    folder: lead.folder || "New Leads",
    service: lead.service || "",
    assignedTo: lead.assignedTo || "Unassigned",
    doNotCall: Boolean(lead.doNotCall),
    preferredLanguage: lead.preferredLanguage || "",
    industry: lead.industry || "",
    designation: lead.designation || "",
    teamSize: lead.teamSize || "",
    monthlyLeads: lead.monthlyLeads || "",
    currentCrm: lead.currentCrm || "",
    leadTemperature: lead.leadTemperature || "",
    appointmentDate: lead.appointmentDate || "",
    appointmentTime: lead.appointmentTime || "",
  };
}

async function resolveOrCreateVoiceLead(tenantModels, organizationId, payload = {}) {
  const { Lead } = tenantModels;
  const rawPhone = String(payload.phone || payload.customerPhone || "").trim();
  if (!rawPhone) return null;

  let lead = await findLeadByPhone(Lead, rawPhone);
  if (lead) return lead;

  const phoneNormalized = toInternationalPhone(rawPhone);
  lead = await Lead.create({
    organizationId,
    name: String(payload.name || payload.customerName || "").trim(),
    phone: rawPhone,
    phoneNormalized,
    email: payload.email ? String(payload.email).trim() : undefined,
    company: String(payload.company || payload.companyName || "").trim(),
    source: mapLeadSource(payload.source),
    service: String(payload.service || "SalesBuster CRM").trim(),
    folder: "New Leads",
    preferredLanguage: String(payload.preferredLanguage || "").trim(),
    industry: String(payload.industry || "").trim(),
    designation: String(payload.designation || "").trim(),
    teamSize: String(payload.teamSize || "").trim(),
    monthlyLeads: String(payload.monthlyLeads || "").trim(),
    currentCrm: String(payload.currentCrm || "").trim(),
    notes: String(payload.notes || "").trim(),
  });
  return lead;
}

async function computeAvailableSlots(Followup, date) {
  const parsedDate = new Date(`${date}T00:00:00+05:30`);
  if (!Number.isNaN(parsedDate.getTime()) && parsedDate.getUTCDay() === 6 && date) {
    // Note: 00:00 IST is previous day 18:30 UTC; check day in IST explicitly:
  }
  const istDay = new Date(`${date}T12:00:00+05:30`).getUTCDay();
  if (istDay === 0) return []; // Closed on Sunday

  const existing = await Followup.find({
    date,
    type: "Demo",
    done: false,
  })
    .select("time")
    .lean();

  const bookedSet = new Set(existing.map((f) => String(f.time || "").trim()));
  return DEFAULT_IST_SLOTS.filter((slot) => !bookedSet.has(slot));
}

// 1. find_contact -> GET /api/voice/contacts/lookup
export const findContact = async (req, res) => {
  try {
    const phone = String(req.query?.phone || "").trim();
    const email = String(req.query?.email || "").trim().toLowerCase();

    if (!phone && !email) {
      return res.status(400).json({
        success: false,
        message: "Provide phone or email to look up a contact.",
      });
    }

    const { Lead, WhatsAppOptOut } = req.tenantModels;
    let lead = null;

    if (phone) {
      lead = await findLeadByPhone(Lead, phone);
    }
    if (!lead && email) {
      lead = await Lead.findOne({ email: new RegExp(`^${email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") }).lean();
    }

    let optedOut = Boolean(lead?.doNotCall);
    if (!optedOut && phone && WhatsAppOptOut) {
      const intl = toInternationalPhone(phone);
      const local = normalizePhoneDigits(phone);
      const dnc = await WhatsAppOptOut.findOne({
        phone: { $in: [phone, intl, local, `+${intl}`].filter(Boolean) },
      }).lean();
      if (dnc) optedOut = true;
    }

    return res.status(200).json({
      success: true,
      found: Boolean(lead),
      doNotCall: optedOut,
      contact: sanitizeLeadResponse(lead),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to lookup contact." });
  }
};

// 2. create_lead -> POST /api/voice/leads (Duplicate-safe)
const createLeadSchema = z.object({
  name: z.string().trim().optional().default(""),
  phone: z.string().trim().min(7, "Valid phone number is required"),
  email: z.string().trim().optional().default(""),
  company: z.string().trim().optional().default(""),
  industry: z.string().trim().optional().default(""),
  designation: z.string().trim().optional().default(""),
  teamSize: z.string().trim().optional().default(""),
  monthlyLeads: z.string().trim().optional().default(""),
  currentCrm: z.string().trim().optional().default(""),
  preferredLanguage: z.string().trim().optional().default(""),
  service: z.string().trim().optional().default("SalesBuster CRM"),
  source: z.string().trim().optional().default("Call"),
  notes: z.string().trim().optional().default(""),
  tags: z.array(z.string()).optional().default([]),
});

export const createLead = async (req, res) => {
  try {
    const parsed = createLeadSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || "Invalid lead payload.",
      });
    }

    const data = parsed.data;
    const { Lead } = req.tenantModels;
    const existing = await findLeadByPhone(Lead, data.phone);

    if (existing) {
      const updates = {};
      if (data.name && !existing.name) updates.name = data.name;
      if (data.email && !existing.email) updates.email = data.email;
      if (data.company && !existing.company) updates.company = data.company;
      if (data.industry) updates.industry = data.industry;
      if (data.designation) updates.designation = data.designation;
      if (data.teamSize) updates.teamSize = data.teamSize;
      if (data.monthlyLeads) updates.monthlyLeads = data.monthlyLeads;
      if (data.currentCrm) updates.currentCrm = data.currentCrm;
      if (data.preferredLanguage) updates.preferredLanguage = data.preferredLanguage;
      if (data.notes) {
        updates.notes = existing.notes ? `${existing.notes}\n${data.notes}` : data.notes;
      }

      const updated = Object.keys(updates).length
        ? await Lead.findByIdAndUpdate(existing._id, { $set: updates }, { returnDocument: "after" }).lean()
        : existing;

      return res.status(200).json({
        success: true,
        created: false,
        updated: true,
        leadId: String(updated._id),
        lead: sanitizeLeadResponse(updated),
      });
    }

    const phoneNormalized = toInternationalPhone(data.phone);
    const created = await Lead.create({
      organizationId: req.organizationId,
      name: data.name,
      phone: data.phone,
      phoneNormalized,
      email: data.email || undefined,
      company: data.company,
      industry: data.industry,
      designation: data.designation,
      teamSize: data.teamSize,
      monthlyLeads: data.monthlyLeads,
      currentCrm: data.currentCrm,
      preferredLanguage: data.preferredLanguage,
      service: data.service || "SalesBuster CRM",
      source: mapLeadSource(data.source),
      folder: "New Leads",
      notes: data.notes,
      tags: data.tags,
    });

    return res.status(201).json({
      success: true,
      created: true,
      updated: false,
      leadId: String(created._id),
      lead: sanitizeLeadResponse(created),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to create lead." });
  }
};

// 3. update_lead -> PATCH /api/voice/leads/:id
export const updateLead = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid lead ID." });
    }

    const { Lead } = req.tenantModels;
    const existing = await Lead.findById(id).lean();
    if (!existing) {
      return res.status(404).json({ success: false, message: "Lead not found." });
    }

    const allowedFields = [
      "name", "email", "company", "industry", "designation", "teamSize",
      "monthlyLeads", "currentCrm", "preferredLanguage", "service", "folder",
      "leadTemperature", "notes", "tags",
    ];
    const updates = {};
    for (const key of allowedFields) {
      if (req.body?.[key] !== undefined) {
        if (key === "notes" && req.body.appendNotes) {
          updates.notes = existing.notes
            ? `${existing.notes}\n${String(req.body.notes)}`
            : String(req.body.notes);
        } else {
          updates[key] = req.body[key];
        }
      }
    }

    const updated = await Lead.findByIdAndUpdate(
      id,
      { $set: updates },
      { returnDocument: "after", runValidators: true }
    ).lean();

    return res.status(200).json({
      success: true,
      lead: sanitizeLeadResponse(updated),
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to update lead." });
  }
};

// 4. check_demo_availability -> GET/POST /api/voice/demo/availability
export const checkDemoAvailability = async (req, res) => {
  try {
    const rawDate = req.query?.date ?? req.body?.date ?? "";
    const date = normalizeVoiceDate(rawDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({
        success: false,
        message: "Date must be in YYYY-MM-DD format.",
      });
    }

    const { Followup } = req.tenantModels;
    const availableSlots = await computeAvailableSlots(Followup, date);

    return res.status(200).json({
      success: true,
      date,
      timezone: "Asia/Kolkata",
      availableSlots,
      slots: availableSlots,
      hasAvailability: availableSlots.length > 0,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to check demo availability." });
  }
};

// 5. book_demo -> POST /api/voice/demo/book
const bookDemoSchema = z.object({
  leadId: z.string().optional(),
  customerName: z.string().trim().optional().default(""),
  customerPhone: z.string().trim().min(7, "Customer phone is required"),
  company: z.string().trim().optional().default(""),
  email: z.string().trim().optional().default(""),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  time: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM (24h IST)"),
  notes: z.string().trim().optional().default(""),
});

export const bookDemo = async (req, res) => {
  try {
    const raw = req.body || {};
    const normalizedInput = {
      leadId: raw.leadId,
      customerName: raw.customerName ?? raw.name ?? "",
      customerPhone: raw.customerPhone ?? raw.phone ?? "",
      company: raw.company ?? raw.companyName ?? "",
      email: raw.email ?? "",
      date: normalizeVoiceDate(raw.date ?? raw.datetime ?? ""),
      time: normalizeVoiceTime(raw.time ?? (String(raw.datetime || "").match(/T(\d{2}:\d{2})/)?.[1] || "")),
      notes: raw.notes ?? "",
    };

    const parsed = bookDemoSchema.safeParse(normalizedInput);
    if (!parsed.success) {
      console.warn("[VoiceDemoBook] Validation failed:", normalizedInput, parsed.error.issues);
      return res.status(400).json({
        success: false,
        confirmed: false,
        message: parsed.error.issues[0]?.message || "Invalid demo booking payload.",
      });
    }

    const data = parsed.data;
    const { Followup, Lead } = req.tenantModels;

    const existingBooking = await Followup.findOne({
      date: data.date,
      time: data.time,
      type: "Demo",
      done: false,
    }).lean();

    if (existingBooking) {
      const availableSlots = await computeAvailableSlots(Followup, data.date);
      return res.status(409).json({
        success: false,
        confirmed: false,
        message: `The ${data.time} IST slot on ${data.date} is already booked.`,
        availableSlots,
      });
    }

    let lead = null;
    if (data.leadId && mongoose.Types.ObjectId.isValid(data.leadId)) {
      lead = await Lead.findById(data.leadId);
    }
    if (!lead) {
      lead = await resolveOrCreateVoiceLead(req.tenantModels, req.organizationId, {
        name: data.customerName,
        phone: data.customerPhone,
        company: data.company,
        email: data.email,
      });
    }

    const followup = await Followup.create({
      leadId: lead._id,
      leadName: data.customerName || lead.name || data.customerPhone,
      type: "Demo",
      date: data.date,
      time: data.time,
      priority: "High",
      notes: data.notes || "Booked via Ananya (Sarvam AI Voice Agent)",
      author: "Sarvam AI Agent",
      done: false,
    });

    await Lead.findByIdAndUpdate(lead._id, {
      $set: {
        folder: "Upcoming Followup",
        appointmentDate: data.date,
        appointmentTime: data.time,
        ...(data.customerName && !lead.name ? { name: data.customerName } : {}),
        ...(data.company && !lead.company ? { company: data.company } : {}),
      },
    });

    return res.status(201).json({
      success: true,
      confirmed: true,
      bookingId: String(followup._id),
      leadId: String(lead._id),
      date: data.date,
      time: data.time,
      timezone: "Asia/Kolkata",
    });
  } catch (error) {
    return res.status(500).json({ success: false, confirmed: false, message: "Failed to book demo." });
  }
};

// 6. schedule_callback -> POST /api/voice/callbacks
const callbackSchema = z.object({
  leadId: z.string().optional(),
  customerName: z.string().trim().optional().default(""),
  customerPhone: z.string().trim().min(7, "Customer phone is required"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").optional(),
  time: z.string().trim().optional().default("11:00"),
  priority: z.enum(["Low", "Medium", "High"]).optional().default("High"),
  notes: z.string().trim().optional().default("Callback requested via Sarvam AI Voice Agent"),
});

export const scheduleCallback = async (req, res) => {
  try {
    const parsed = callbackSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || "Invalid callback payload.",
      });
    }

    const data = parsed.data;
    const { Followup, Lead } = req.tenantModels;
    const date = data.date || getTodayISTDate();

    let lead = null;
    if (data.leadId && mongoose.Types.ObjectId.isValid(data.leadId)) {
      lead = await Lead.findById(data.leadId);
    }
    if (!lead) {
      lead = await resolveOrCreateVoiceLead(req.tenantModels, req.organizationId, {
        name: data.customerName,
        phone: data.customerPhone,
      });
    }

    const followup = await Followup.create({
      leadId: lead._id,
      leadName: data.customerName || lead.name || data.customerPhone,
      type: "Call",
      date,
      time: data.time,
      priority: data.priority,
      notes: data.notes,
      author: "Sarvam AI Agent",
      done: false,
    });

    await Lead.findByIdAndUpdate(lead._id, {
      $set: { folder: "Upcoming Followup" },
    });

    return res.status(201).json({
      success: true,
      callbackId: String(followup._id),
      leadId: String(lead._id),
      date,
      time: data.time,
      timezone: "Asia/Kolkata",
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to schedule callback." });
  }
};

// 7. send_whatsapp -> POST /api/voice/whatsapp/send
const sendWhatsappSchema = z.object({
  leadId: z.string().optional(),
  phone: z.string().trim().min(7, "Phone number is required"),
  customerName: z.string().trim().optional().default(""),
  whatsappConsent: z.boolean(),
  message: z.string().trim().optional(),
});

export const sendWhatsapp = async (req, res) => {
  try {
    const parsed = sendWhatsappSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        sent: false,
        message: parsed.error.issues[0]?.message || "Invalid WhatsApp request.",
      });
    }

    const data = parsed.data;
    if (!data.whatsappConsent) {
      return res.status(400).json({
        success: false,
        sent: false,
        message: "Explicit customer WhatsApp consent is required before sending.",
      });
    }

    const { Lead, WhatsAppOptOut } = req.tenantModels;
    const intl = toInternationalPhone(data.phone);
    const local = normalizePhoneDigits(data.phone);

    if (WhatsAppOptOut) {
      const optedOut = await WhatsAppOptOut.findOne({
        phone: { $in: [data.phone, intl, local, `+${intl}`].filter(Boolean) },
      }).lean();
      if (optedOut) {
        return res.status(403).json({
          success: false,
          sent: false,
          message: "Customer has opted out of WhatsApp/call communications.",
        });
      }
    }

    let lead = null;
    if (data.leadId && mongoose.Types.ObjectId.isValid(data.leadId)) {
      lead = await Lead.findById(data.leadId);
    }
    if (!lead) {
      lead = await resolveOrCreateVoiceLead(req.tenantModels, req.organizationId, {
        name: data.customerName,
        phone: data.phone,
      });
    }

    const text =
      data.message ||
      `Hi${lead.name ? ` ${lead.name}` : ""}! Thank you for speaking with Ananya from SalesBuster. Explore our AI-powered CRM & AI Sales Manager or book a live demo at https://salesbuster.ai/.`;

    try {
      const result = await sendMessageFromCRM(lead._id, text, "Sarvam AI Agent", {
        organizationId: String(req.organizationId),
        tenantModels: req.tenantModels,
      });

      return res.status(200).json({
        success: true,
        sent: true,
        leadId: String(lead._id),
        messageId: result?.messageId || null,
      });
    } catch (sendErr) {
      return res.status(502).json({
        success: false,
        sent: false,
        message: sendErr?.message || "WhatsApp provider failed to deliver message.",
      });
    }
  } catch (error) {
    return res.status(500).json({ success: false, sent: false, message: "Failed to send WhatsApp message." });
  }
};

// 8. create_support_ticket -> POST /api/voice/support/tickets
const supportTicketSchema = z.object({
  customerName: z.string().trim().optional().default("Voice Caller"),
  customerPhone: z.string().trim().optional().default(""),
  customerEmail: z.string().trim().optional().default("voice-support@salesbuster.ai"),
  subject: z.string().trim().min(3, "Subject is required"),
  category: z.string().trim().optional().default("technical_issue"),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional().default("medium"),
  description: z.string().trim().min(5, "Description is required"),
});

export const createSupportTicket = async (req, res) => {
  try {
    const parsed = supportTicketSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || "Invalid support ticket payload.",
      });
    }

    const data = parsed.data;
    const { SupportTicket, User } = req.tenantModels;

    let fallbackUser = null;
    if (User) {
      fallbackUser = await User.findOne({ role: { $in: ["admin", "owner", "manager"] } }).lean();
      if (!fallbackUser) fallbackUser = await User.findOne({}).lean();
    }

    const mappedCategory = SUPPORT_CATEGORY_MAP[data.category.toLowerCase()] || "technical_issue";
    const ticketNumber = `SB-V-${Date.now().toString().slice(-6)}`;

    const ticket = await SupportTicket.create({
      ticketNumber,
      organizationId: req.organizationId,
      organizationName: req.organization?.name || "SalesBuster",
      userId: fallbackUser?._id || new mongoose.Types.ObjectId(),
      userName: data.customerName || fallbackUser?.name || "Voice Caller",
      userEmail: (data.customerEmail || fallbackUser?.email || "voice-support@salesbuster.ai").toLowerCase(),
      userRole: "customer",
      subject: data.subject,
      category: mappedCategory,
      priority: data.priority,
      status: "open",
      description: data.customerPhone
        ? `${data.description}\n\nCaller Phone: ${data.customerPhone}`
        : data.description,
      aiSummary: `Created by Ananya (Sarvam AI Voice Agent)`,
    });

    return res.status(201).json({
      success: true,
      ticketId: String(ticket._id),
      ticketNumber: ticket.ticketNumber,
      category: ticket.category,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to create support ticket." });
  }
};

// 9. transfer_to_human -> POST /api/voice/transfer
export const transferToHuman = async (req, res) => {
  try {
    const customerPhone = String(req.body?.customerPhone || req.body?.phone || "").trim();
    const customerName = String(req.body?.customerName || "").trim();
    const reason = String(req.body?.reason || "Customer requested human agent").trim();

    const { Followup } = req.tenantModels;
    let lead = null;
    if (customerPhone) {
      lead = await resolveOrCreateVoiceLead(req.tenantModels, req.organizationId, {
        name: customerName,
        phone: customerPhone,
      });

      if (lead && Followup) {
        await Followup.create({
          leadId: lead._id,
          leadName: customerName || lead.name || customerPhone,
          type: "Call",
          date: getTodayISTDate(),
          time: "ASAP",
          priority: "High",
          notes: `Human Transfer Requested: ${reason}`,
          author: "Sarvam AI Agent",
          done: false,
        });
      }
    }

    return res.status(200).json({
      success: true,
      transferred: true,
      leadId: lead ? String(lead._id) : null,
      supportContact: {
        phone: "+91 98854 51542",
        email: "info@salesbuster.ai",
        website: "https://salesbuster.ai/",
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to initiate human transfer." });
  }
};

// 10. mark_do_not_call -> POST /api/voice/opt-out
export const markDoNotCall = async (req, res) => {
  try {
    const rawPhone = String(req.body?.phone || req.body?.customerPhone || "").trim();
    if (!rawPhone) {
      return res.status(400).json({ success: false, message: "Phone number is required for opt-out." });
    }

    const reason = String(req.body?.reason || "Customer requested no further calls").trim();
    const { Lead, WhatsAppOptOut } = req.tenantModels;
    const intl = toInternationalPhone(rawPhone);
    const local = normalizePhoneDigits(rawPhone);

    if (WhatsAppOptOut) {
      await WhatsAppOptOut.findOneAndUpdate(
        { phone: intl || rawPhone },
        {
          $set: {
            phone: intl || rawPhone,
            reason,
            sourceMessage: "Sarvam Voice Agent DNC",
            optedOutAt: new Date(),
          },
        },
        { upsert: true, returnDocument: "after" }
      );
    }

    const candidates = Array.from(new Set([rawPhone, intl, local, `+${intl}`].filter(Boolean)));
    await Lead.updateMany(
      {
        $or: [
          { phoneNormalized: { $in: candidates } },
          { phone: { $in: candidates } },
        ],
      },
      {
        $set: {
          doNotCall: true,
          doNotCallAt: new Date(),
          doNotCallReason: reason,
          folder: "Not Interested",
          leadTemperature: "not_interested",
        },
      }
    );

    return res.status(200).json({
      success: true,
      optedOut: true,
      phoneNormalized: intl || rawPhone,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to record opt-out." });
  }
};

// 11. save_call_summary -> POST /api/voice/call-summary
const postCallSummarySchema = z.object({
  callId: z.string().optional(),
  customer_name: z.string().nullable().optional().default(null),
  company_name: z.string().nullable().optional().default(null),
  phone: z.string().nullable().optional().default(null),
  email: z.string().nullable().optional().default(null),
  industry: z.string().nullable().optional().default(null),
  designation: z.string().nullable().optional().default(null),
  preferred_language: z.string().nullable().optional().default("en-IN"),
  team_size: z.union([z.string(), z.number()]).nullable().optional().default(null),
  monthly_leads: z.union([z.string(), z.number()]).nullable().optional().default(null),
  current_crm: z.string().nullable().optional().default(null),
  lead_sources: z.array(z.string()).optional().default([]),
  pain_points: z.array(z.string()).optional().default([]),
  interested_features: z.array(z.string()).optional().default([]),
  objections: z.array(z.string()).optional().default([]),
  call_intent: z.string().optional().default("sales_inquiry"),
  lead_temperature: z.enum(["hot", "warm", "cold", "not_interested"]).optional().default("warm"),
  sentiment: z.string().optional().default("positive"),
  purchase_intent: z.string().optional().default("medium"),
  demo_requested: z.boolean().optional().default(false),
  demo_confirmed: z.boolean().optional().default(false),
  demo_datetime: z.string().nullable().optional().default(null),
  callback_required: z.boolean().optional().default(false),
  callback_datetime: z.string().nullable().optional().default(null),
  whatsapp_consent: z.boolean().nullable().optional().default(null),
  do_not_call: z.boolean().optional().default(false),
  human_assistance_required: z.boolean().optional().default(false),
  call_outcome: z.string().optional().default("interested"),
  call_summary: z.string().nullable().optional().default(null),
  next_action: z.string().nullable().optional().default(null),
});

export const saveCallSummary = async (req, res) => {
  try {
    const parsed = postCallSummarySchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: parsed.error.issues[0]?.message || "Invalid post-call summary schema.",
      });
    }

    const summary = parsed.data;
    const { CallRecord, Lead, Followup, WhatsAppOptOut } = req.tenantModels;
    const callEventId = String(summary.callId || `sarvam_${Date.now()}`).trim();

    let lead = null;
    if (summary.phone) {
      lead = await resolveOrCreateVoiceLead(req.tenantModels, req.organizationId, {
        name: summary.customer_name || "",
        phone: summary.phone,
        email: summary.email || "",
        company: summary.company_name || "",
        industry: summary.industry || "",
        designation: summary.designation || "",
        teamSize: summary.team_size != null ? String(summary.team_size) : "",
        monthlyLeads: summary.monthly_leads != null ? String(summary.monthly_leads) : "",
        currentCrm: summary.current_crm || "",
        preferredLanguage: summary.preferred_language || "en-IN",
      });

      if (lead) {
        const leadSet = {
          leadTemperature: summary.lead_temperature,
        };
        if (summary.do_not_call) {
          leadSet.doNotCall = true;
          leadSet.doNotCallAt = new Date();
          leadSet.folder = "Not Interested";
        }
        await Lead.findByIdAndUpdate(lead._id, { $set: leadSet });
      }
    }

    if (summary.do_not_call && summary.phone && WhatsAppOptOut) {
      const intl = toInternationalPhone(summary.phone);
      await WhatsAppOptOut.findOneAndUpdate(
        { phone: intl || summary.phone },
        {
          $set: {
            phone: intl || summary.phone,
            reason: "Post-call analysis do_not_call=true",
            sourceMessage: "Sarvam Post-Call Analysis",
            optedOutAt: new Date(),
          },
        },
        { upsert: true }
      );
    }

    const aiAnalysis = {
      summary: summary.call_summary || "",
      sentiment: summary.sentiment,
      objections: summary.objections,
      callIntent: summary.call_intent,
      leadTemperature: summary.lead_temperature,
      purchaseIntent: summary.purchase_intent,
      demoRequested: summary.demo_requested,
      demoConfirmed: summary.demo_confirmed,
      demoDatetime: summary.demo_datetime || "",
      callbackRequired: summary.callback_required,
      callbackDatetime: summary.callback_datetime || "",
      whatsappConsent: summary.whatsapp_consent,
      doNotCall: summary.do_not_call,
      humanAssistanceRequired: summary.human_assistance_required,
      callOutcome: summary.call_outcome,
      nextAction: summary.next_action || "",
      preferredLanguage: summary.preferred_language || "en-IN",
      analyzedAt: new Date(),
    };

    const callRecord = await CallRecord.findOneAndUpdate(
      { callEventId },
      {
        $set: {
          provider: "sarvam",
          source: "SarvamVoiceAgent",
          salespersonName: "Sarvam AI Agent",
          leadId: lead?._id || null,
          customerName: summary.customer_name || lead?.name || "",
          aiAnalysis,
          "metadata.sarvamPostCall": summary,
        },
        $setOnInsert: {
          callEventId,
          providerCallId: callEventId,
          organizationId: req.organizationId,
          customerPhone: summary.phone || "Unknown",
          callType: "outgoing",
          callStatus: "connected",
          calledAt: new Date(),
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean();

    if (lead && summary.callback_required && !summary.demo_confirmed && Followup) {
      const { date, time } = parseDateAndTime(summary.callback_datetime || "");
      await Followup.create({
        leadId: lead._id,
        leadName: summary.customer_name || lead.name || summary.phone || "Voice Lead",
        type: "Call",
        date,
        time,
        priority: summary.lead_temperature === "hot" ? "High" : "Medium",
        notes: summary.next_action || summary.call_summary || "Follow-up from Sarvam Voice Agent",
        author: "Sarvam AI Agent",
        done: false,
      });
    }

    return res.status(200).json({
      success: true,
      callRecordId: String(callRecord._id),
      leadId: lead ? String(lead._id) : null,
      aiAnalysis,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to save call summary." });
  }
};

// 12. Sarvam On-Start Hook -> POST/GET /api/voice/hooks/on-start
export const sarvamOnStartHook = async (req, res) => {
  try {
    const rawPhone = String(
      req.body?.user_phone_number ||
        req.body?.phone ||
        req.body?.customerPhone ||
        req.query?.phone ||
        req.query?.user_phone_number ||
        ""
    ).trim();

    if (!rawPhone) {
      return res.status(200).json({
        success: true,
        variables: {
          existing_lead: false,
          do_not_call: false,
          customer_name: "",
          company_name: "",
          lead_id: "",
          preferred_language: "en-IN",
        },
      });
    }

    const { Lead, WhatsAppOptOut } = req.tenantModels;
    const lead = await findLeadByPhone(Lead, rawPhone);
    let doNotCall = Boolean(lead?.doNotCall);

    if (!doNotCall && WhatsAppOptOut) {
      const intl = toInternationalPhone(rawPhone);
      const local = normalizePhoneDigits(rawPhone);
      const optOut = await WhatsAppOptOut.findOne({
        phone: { $in: [rawPhone, intl, local, `+${intl}`].filter(Boolean) },
      }).lean();
      if (optOut) doNotCall = true;
    }

    return res.status(200).json({
      success: true,
      variables: {
        existing_lead: Boolean(lead),
        lead_id: lead?._id ? String(lead._id) : "",
        customer_name: lead?.name || "",
        company_name: lead?.company || "",
        industry: lead?.industry || "",
        current_crm: lead?.currentCrm || "",
        lead_stage: lead?.folder || "New Leads",
        preferred_language: lead?.preferredLanguage || "en-IN",
        do_not_call: doNotCall,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to execute on-start hook." });
  }
};

// 13. Sarvam On-End Hook -> POST /api/voice/hooks/on-end
export const sarvamOnEndHook = async (req, res) => {
  const payload = req.body || {};
  const postCall = payload.post_call_analysis || payload.analysis || payload.variables || payload;
  req.body = {
    ...postCall,
    callId: payload.attempt_id || payload.call_id || payload.callId || postCall.callId,
    phone:
      postCall.phone ||
      payload.user_phone_number ||
      payload.user_config?.user_phone_number ||
      null,
  };
  return saveCallSummary(req, res);
};

// 14. search_knowledge_base -> GET/POST /api/voice/knowledge-base/search
export const searchKnowledgeBase = async (req, res) => {
  try {
    const query = String(req.query?.query || req.body?.query || "").trim().toLowerCase();
    if (!query) {
      return res.status(400).json({ success: false, message: "Provide a search query." });
    }

    const content = fs.existsSync(KB_FILE_PATH)
      ? fs.readFileSync(KB_FILE_PATH, "utf-8")
      : "";
    const sections = content.split(/\n(?=##\s)/);
    const terms = query.split(/\s+/).filter((t) => t.length > 1);

    const matches = sections
      .map((sec) => {
        const lower = sec.toLowerCase();
        const score = terms.reduce((acc, t) => acc + (lower.includes(t) ? 1 : 0), 0);
        return { sec: sec.trim(), score };
      })
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((m) => m.sec);

    return res.status(200).json({
      success: true,
      query,
      results: matches,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Failed to search knowledge base." });
  }
};

// 15. check_feature_availability -> GET/POST /api/voice/features/check
const FEATURE_CATALOG = [
  { keys: ["lead management", "centralized lead", "pipeline", "lead assignment"], status: "supported", detail: "SalesBuster supports centralized lead management, sales pipeline stages, and team lead assignment." },
  { keys: ["follow-up", "followup", "reminder"], status: "supported", detail: "SalesBuster supports automatic follow-up reminders and lead progress tracking." },
  { keys: ["mobile app", "android", "ios"], status: "supported", detail: "SalesBuster provides Android and iOS mobile applications for managing sales activities." },
  { keys: ["report", "analytics", "dashboard", "performance"], status: "supported", detail: "SalesBuster provides sales reports, conversion tracking, and team performance visibility." },
  { keys: ["ai lead scoring", "lead scoring"], status: "unsupported", detail: "SalesBuster currently does not support AI-driven lead scoring." },
  { keys: ["whatsapp business api", "whatsapp api"], status: "unsupported", detail: "SalesBuster currently does not have a built-in WhatsApp Business API integration." },
  { keys: ["invoicing", "invoice", "billing module"], status: "unsupported", detail: "SalesBuster currently does not have an in-built invoicing module." },
  { keys: ["cloud telephony", "ivr", "voice calling", "erp", "instagram", "sms", "webhook", "google sheets"], status: "unverified", detail: "Availability of that integration or module needs to be confirmed with our product/sales team." },
];

export const checkFeatureAvailability = async (req, res) => {
  const feature = String(req.query?.feature || req.body?.feature || "").trim().toLowerCase();
  if (!feature) {
    return res.status(400).json({ success: false, message: "Provide a feature name to check." });
  }

  const matched = FEATURE_CATALOG.find((entry) =>
    entry.keys.some((k) => feature.includes(k) || k.includes(feature))
  );

  if (!matched) {
    return res.status(200).json({
      success: true,
      feature,
      status: "unverified",
      supported: false,
      detail: "I would like to confirm that with our product team so that I can provide you with accurate information.",
    });
  }

  return res.status(200).json({
    success: true,
    feature,
    status: matched.status,
    supported: matched.status === "supported",
    detail: matched.detail,
  });
};
