import Lead from "../models/Lead.js";
import User from "../models/User.js";
import AssignmentState from "../models/AssignmentState.js";
import Notification from "../models/Notification.js";
import { getMasterModels, getTenantModels } from "../services/tenantManager.js";
import { getIO } from "../socket/socket.js";
import { sendWelcomeEnquiryMessage } from "../whatsapp/whatsappService.js";
import { getAssignableSalesReps } from "../services/seatAssignmentService.js";

export const receiveWebsiteLead = async (req, res) => {
  const reqId = `web_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const logPrefix = `[WebsiteWebhook][${reqId}]`;

  try {
    console.log(`${logPrefix} Incoming request`, {
      method: req.method,
      url: req.originalUrl,
      params: req.params,
      query: req.query,
      headers: {
        contentType: req.headers?.["content-type"],
        xOrganizationId: req.headers?.["x-organization-id"],
        xOrgId: req.headers?.["x-org-id"],
        hasApiKeyHeader: Boolean(req.headers?.["x-api-key"]),
        hasWebhookSecretHeader: Boolean(req.headers?.["x-webhook-secret"]),
      },
      body: req.body,
      preboundOrgId: req.organization?._id?.toString() || null,
      hasPreboundTenantModels: Boolean(req.tenantModels),
    });

    // 1. Resolve Organization & Tenant Models if not already bound
    let organization = req.organization || null;
    let tenantModels = req.tenantModels || null;

    if (!organization) {
      const explicitOrgId =
        req.params?.orgId ||
        req.query?.orgId ||
        req.query?.organizationId ||
        req.body?.organizationId ||
        req.body?.orgId ||
        req.headers?.["x-organization-id"] ||
        req.headers?.["x-org-id"];

      const apiKey =
        req.headers?.["x-api-key"] ||
        req.headers?.["x-webhook-secret"] ||
        req.query?.apiKey ||
        req.body?.apiKey;

      console.log(`${logPrefix} Resolving organization`, {
        explicitOrgId: explicitOrgId || null,
        hasApiKey: Boolean(apiKey),
      });

      const { Organization } = getMasterModels();

      if (explicitOrgId) {
        try {
          organization = await Organization.findById(explicitOrgId);
          console.log(`${logPrefix} Organization lookup by ID result:`, {
            found: Boolean(organization),
            orgId: organization?._id?.toString() || null,
            tenantDbName: organization?.tenantDbName || null,
            status: organization?.status || null,
          });
        } catch (e) {
          console.error(
            `${logPrefix} Organization.findById error for "${explicitOrgId}":`,
            e.message,
          );
        }

        // Some website integrations send the owner's AuthUser ID instead of
        // the Organization document ID. Resolve that only after the direct
        // organization ID lookup misses.
        if (!organization) {
          try {
            organization = await Organization.findOne({ ownerId: explicitOrgId });
            console.log(`${logPrefix} Organization lookup by ownerId result:`, {
              found: Boolean(organization),
              orgId: organization?._id?.toString() || null,
              tenantDbName: organization?.tenantDbName || null,
              status: organization?.status || null,
            });
          } catch (e) {
            console.error(
              `${logPrefix} Organization.findOne by ownerId error for "${explicitOrgId}":`,
              e.message,
            );
          }
        }
      } else if (apiKey) {
        try {
          organization = await Organization.findOne({ webhookKey: apiKey });
          console.log(`${logPrefix} Organization lookup by webhookKey result:`, {
            found: Boolean(organization),
            orgId: organization?._id?.toString() || null,
            tenantDbName: organization?.tenantDbName || null,
            status: organization?.status || null,
          });
        } catch (e) {
          console.error(
            `${logPrefix} Organization.findOne by webhookKey error:`,
            e.message,
          );
        }
      } else {
        console.warn(
          `${logPrefix} No explicitOrgId or apiKey provided in request`,
        );
      }

      if (organization) {
        req.organization = organization;
        tenantModels = getTenantModels(organization.tenantDbName);
        req.tenantModels = tenantModels;
        console.log(`${logPrefix} Bound tenant models for org`, {
          orgId: organization._id?.toString(),
          tenantDbName: organization.tenantDbName,
          modelKeys: tenantModels ? Object.keys(tenantModels) : [],
        });
      } else {
        console.warn(
          `${logPrefix} Organization NOT resolved; will fall back to default/master models`,
        );
      }
    } else {
      console.log(`${logPrefix} Using pre-bound organization`, {
        orgId: organization._id?.toString(),
        tenantDbName: organization.tenantDbName,
        status: organization.status,
      });
    }

    const orgId =
      organization?._id ||
      req.body?.organizationId ||
      req.query?.orgId ||
      null;
    console.log(`${logPrefix} Effective orgId:`, orgId?.toString?.() || orgId);

    // Check account status if organization is known
    if (organization) {
      if (organization.status === "inactive" || organization.status === "suspended") {
        console.warn(
          `${logPrefix} Rejecting request: organization status is "${organization.status}"`,
        );
        return res.status(403).json({
          success: false,
          message: "Organization account is inactive or suspended.",
        });
      }
      if (organization.subscriptionEndDate && new Date() > new Date(organization.subscriptionEndDate)) {
        console.warn(
          `${logPrefix} Rejecting request: organization subscription expired on ${organization.subscriptionEndDate}`,
        );
        return res.status(403).json({
          success: false,
          message: "Organization subscription has expired.",
        });
      }
    }

    // 2. Support various naming conventions from website form submissions
    const rawName =
      req.body.name || req.body.fullName || req.body.full_name || "";
    const rawMobile =
      req.body.mobile ||
      req.body.phone ||
      req.body.mobileNumber ||
      req.body.phoneNumber ||
      req.body.mobile_number ||
      "";
    const rawEmail =
      req.body.email || req.body.emailAddress || req.body.email_address || "";
    const rawLocation =
      req.body.location ||
      req.body.state ||
      req.body.city ||
      req.body.selectState ||
      req.body.select_your_state ||
      "";
    const rawService =
      req.body.service ||
      req.body.serviceRequired ||
      req.body.service_required ||
      req.body.requirement ||
      "";
    const rawMessage =
      req.body.message ||
      req.body.additionalDetails ||
      req.body.details ||
      req.body.requirements ||
      req.body.notes ||
      req.body.additional_details ||
      "";

    const name = String(rawName).trim();
    const mobile = String(rawMobile).trim();
    const email = String(rawEmail).trim();
    const location = String(rawLocation).trim();
    const service = String(rawService).trim();
    const message = String(rawMessage).trim();

    console.log(`${logPrefix} Parsed payload fields:`, {
      name,
      mobile,
      email,
      location,
      service,
      message,
    });

    const errors = [];
    if (!name) errors.push("Full Name is required");
    if (!mobile) errors.push("Mobile Number is required");

    if (errors.length > 0) {
      console.warn(`${logPrefix} Validation failed:`, errors);
      return res.status(400).json({ success: false, errors });
    }

    const cleanDigits = mobile.replace(/\D/g, "");
    const last10Digits =
      cleanDigits.length >= 10 ? cleanDigits.slice(-10) : cleanDigits;
    let normalizedPhone = cleanDigits;
    if (normalizedPhone.length > 10 && normalizedPhone.startsWith("91")) {
      normalizedPhone = normalizedPhone.substring(2);
    }

    console.log(`${logPrefix} Phone normalization:`, {
      mobile,
      cleanDigits,
      last10Digits,
      normalizedPhone,
    });

    const orConditions = [
      { phone: mobile },
      { phone: cleanDigits },
      { phone: normalizedPhone },
    ];
    if (last10Digits.length >= 7) {
      orConditions.push({ phone: new RegExp(last10Digits + "$") });
      orConditions.push({ phoneNormalized: last10Digits });
    }
    if (email) {
      orConditions.push({ email: new RegExp("^" + email + "$", "i") });
    }

    const LeadModel = req.tenantModels?.Lead || Lead;
    const UserModel = req.tenantModels?.User || User;
    const AssignmentStateModel =
      req.tenantModels?.AssignmentState || AssignmentState;
    const NotificationModel = req.tenantModels?.Notification || Notification;

    console.log(`${logPrefix} Using models:`, {
      usingTenantLeadModel: Boolean(req.tenantModels?.Lead),
      usingTenantUserModel: Boolean(req.tenantModels?.User),
      usingTenantAssignmentStateModel: Boolean(req.tenantModels?.AssignmentState),
      usingTenantNotificationModel: Boolean(req.tenantModels?.Notification),
    });

    // 3. Duplicate lead check
    const existingLead = await LeadModel.findOne({ $or: orConditions });
    if (existingLead) {
      console.log(`${logPrefix} Duplicate lead found:`, {
        existingLeadId: existingLead._id?.toString(),
        existingPhone: existingLead.phone,
        existingEmail: existingLead.email,
        existingStatus: existingLead.status,
      });

      if (message) {
        existingLead.notes = existingLead.notes
          ? `${existingLead.notes} | [New Website Submission: ${message}]`
          : message;
        existingLead.lastActivity = new Date();
        await existingLead.save();
        console.log(`${logPrefix} Updated existing lead notes & lastActivity`);
      }

      const io = getIO();
      if (io && orgId) {
        io.to(`org_${orgId}`).emit("conversation_updated", {
          leadId: existingLead._id,
          status: existingLead.status,
          lead: existingLead,
        });
        console.log(
          `${logPrefix} Emitted conversation_updated for existing lead to org_${orgId}`,
        );
      } else {
        console.log(`${logPrefix} Skipped Socket.IO emit for existing lead`, {
          hasIO: Boolean(io),
          orgId: orgId?.toString?.() || orgId,
        });
      }

      console.log(
        `${logPrefix} Returning 200 (isExisting: true) - WhatsApp welcome message is NOT triggered for existing leads`,
      );
      return res.status(200).json({
        success: true,
        message: "Form submitted successfully. We will contact you soon!",
        leadId: existingLead._id,
        isExisting: true,
      });
    }

    console.log(`${logPrefix} No duplicate lead found, proceeding to create new lead`);

    // 4. Dynamic & Generic Service Mapping
    const resolveService = (incoming) => {
      if (!incoming || incoming.toLowerCase().includes("select from")) {
        return "General Enquiry";
      }
      // Check against organization services catalog if configured
      const orgServices = organization?.aiSettings?.services || [];
      if (orgServices.length > 0) {
        const found = orgServices.find(
          (s) =>
            s.name.toLowerCase() === incoming.toLowerCase() ||
            (s.keywords &&
              s.keywords.some((kw) =>
                incoming.toLowerCase().includes(kw.toLowerCase()),
              )),
        );
        if (found) return found.name;
      }
      return incoming;
    };

    const notesParts = [];
    if (message) notesParts.push(message);
    if (location) notesParts.push(`Location: ${location}`);

    const resolvedService = resolveService(service);
    console.log(`${logPrefix} Service resolution:`, {
      incomingService: service,
      resolvedService,
    });

    const leadData = {
      name: name,
      phone: mobile,
      email: email,
      city: location,
      service: resolvedService,
      notes: notesParts.length > 0 ? notesParts.join(" | ") : "Website Inquiry",
      source: "Website Form",
      status: "New",
      assignedTo: "Unassigned",
      joinedAt: new Date(),
    };

    // 5. Round-robin assignment among sales reps
    const reps = await getAssignableSalesReps(UserModel, organization);
    console.log(`${logPrefix} Sales reps found for round-robin:`, reps?.length || 0);
    if (reps && reps.length > 0) {
      let state = await AssignmentStateModel.findOne({ key: "leadAssignment" });
      if (!state) {
        state = await AssignmentStateModel.create({
          key: "leadAssignment",
          lastAssignedIndex: -1,
        });
        console.log(`${logPrefix} Created new AssignmentState for leadAssignment`);
      }

      let nextIndex = state.lastAssignedIndex + 1;
      if (nextIndex >= reps.length) {
        nextIndex = 0;
      }

      leadData.assignedTo = reps[nextIndex]._id.toString();
      state.lastAssignedIndex = nextIndex;
      await state.save();
      console.log(`${logPrefix} Assigned lead via round-robin:`, {
        assignedTo: leadData.assignedTo,
        nextIndex,
        totalReps: reps.length,
      });
    } else {
      console.log(`${logPrefix} No sales reps found; lead assignedTo="Unassigned"`);
    }

    // 6. Create Lead
    console.log(`${logPrefix} Creating lead in DB:`, leadData);
    const lead = await LeadModel.create(leadData);
    console.log(`${logPrefix} Lead created successfully:`, {
      leadId: lead._id?.toString(),
      name: lead.name,
      phone: lead.phone,
      source: lead.source,
      assignedTo: lead.assignedTo,
    });

    // 7. In-App CRM Notification
    if (NotificationModel) {
      console.log(`${logPrefix} Creating in-app CRM notification`);
      NotificationModel.create({
        title: "New Website Lead",
        message: `New website lead received: ${lead.name} (${lead.phone}) for ${lead.service}.`,
        type: "lead_create",
        targetRoles: ["sales manager"],
        targetUsers:
          lead.assignedTo && lead.assignedTo !== "Unassigned"
            ? [lead.assignedTo]
            : [],
      })
        .then((notif) =>
          console.log(`${logPrefix} In-app notification created:`, notif?._id?.toString()),
        )
        .catch((notifErr) =>
          console.error(`${logPrefix} Error creating website lead notification:`, notifErr),
        );
    } else {
      console.warn(`${logPrefix} NotificationModel unavailable; skipping notification`);
    }

    // 8. Real-time Socket.IO Broadcast to CRM clients
    const io = getIO();
    if (io && orgId) {
      io.to(`org_${orgId}`).emit("new_lead", { lead });
      io.to(`org_${orgId}`).emit("conversation_updated", {
        leadId: lead._id,
        status: lead.status,
        lead,
      });
      console.log(
        `${logPrefix} Emitted new_lead & conversation_updated to org_${orgId}`,
      );
    } else {
      console.log(`${logPrefix} Skipped Socket.IO broadcast:`, {
        hasIO: Boolean(io),
        orgId: orgId?.toString?.() || orgId,
      });
    }

    // 9. Send automated WhatsApp welcome enquiry message asynchronously
    console.log(`${logPrefix} Triggering sendWelcomeEnquiryMessage:`, {
      leadId: lead._id?.toString(),
      phone: lead.phone,
      organizationId: orgId?.toString?.() || orgId,
      hasTenantModels: Boolean(req.tenantModels),
    });
    sendWelcomeEnquiryMessage(lead, {
      tenantModels: req.tenantModels,
      organizationId: orgId,
    })
      .then((waResult) =>
        console.log(`${logPrefix} sendWelcomeEnquiryMessage completed:`, {
          sent: Boolean(waResult),
          resultId: waResult?._id?.toString?.() || waResult?.key?.id || null,
        }),
      )
      .catch((err) =>
        console.error(`${logPrefix} Error in sendWelcomeEnquiryMessage (website):`, err),
      );

    console.log(`${logPrefix} Returning 201 response for leadId:`, lead._id?.toString());
    return res.status(201).json({
      success: true,
      message: "Form submitted successfully. We will contact you soon!",
      leadId: lead._id,
    });
  } catch (error) {
    console.error(`${logPrefix} Error in receiveWebsiteLead:`, error);
    res.status(400).json({ success: false, message: error.message });
  }
};
