/**
 * Idempotent, non-destructive registration of existing SalesBuster standard/system
 * objects and fields (including read-only bridging of Organization.qualificationFields).
 * NEVER modifies existing customer records.
 */

const STANDARD_OBJECTS = [
  { key: "leads", singularName: "Lead", pluralName: "Leads", icon: "Users", collectionMapping: "leads", primaryDisplayField: "name" },
  { key: "followups", singularName: "Follow-up", pluralName: "Follow-ups", icon: "CalendarClock", collectionMapping: "followups", primaryDisplayField: "leadName" },
  { key: "event_contacts", singularName: "Event Contact", pluralName: "Event Contacts", icon: "Contact", collectionMapping: "eventcontacts", primaryDisplayField: "name" },
  { key: "support_tickets", singularName: "Support Ticket", pluralName: "Support Tickets", icon: "LifeBuoy", collectionMapping: "supporttickets", primaryDisplayField: "subject" },
  { key: "call_records", singularName: "Call Record", pluralName: "Call Records", icon: "PhoneCall", collectionMapping: "callrecords", primaryDisplayField: "customerName" },
];

const LEAD_STANDARD_FIELDS = [
  { key: "name", label: "Full Name", type: "text", group: "Basic Information" },
  { key: "phone", label: "Phone", type: "phone", group: "Contact Information", isRequired: true },
  { key: "email", label: "Email", type: "email", group: "Contact Information" },
  { key: "company", label: "Company Name", type: "text", group: "Company Information" },
  { key: "source", label: "Lead Source", type: "select", group: "Sales Information" },
  { key: "campaignName", label: "Campaign Name", type: "text", group: "Sales Information" },
  { key: "service", label: "Primary Service", type: "text", group: "Lead Requirements", isRequired: true },
  { key: "services", label: "Services", type: "multi_select", group: "Lead Requirements" },
  { key: "assignedTo", label: "Assigned User", type: "owner", group: "Sales Information" },
  { key: "status", label: "Lead Status", type: "select", group: "Sales Information" },
  { key: "priority", label: "Priority", type: "select", group: "Sales Information" },
  { key: "dealValue", label: "Deal Amount", type: "currency", group: "Financial Information" },
  { key: "expectedCloseDate", label: "Expected Close Date", type: "date", group: "Financial Information" },
  { key: "city", label: "City", type: "city", group: "Contact Information" },
  { key: "nextFollowUp", label: "Next Follow-up Date", type: "date", group: "Follow-up Information" },
  { key: "followupTime", label: "Follow-up Time", type: "time", group: "Follow-up Information" },
  { key: "preferredContactMethod", label: "Preferred Contact Method", type: "select", group: "Communication Details" },
  { key: "tags", label: "Tags", type: "tags", group: "Additional Information" },
  { key: "notes", label: "Notes", type: "textarea", group: "Additional Information" },
  { key: "conversationSummary", label: "AI Conversation Summary", type: "ai_call_summary", group: "AI Insights", isReadonly: true },
  { key: "sentiment", label: "AI Sentiment", type: "ai_sentiment", group: "AI Insights", isReadonly: true },
  { key: "probabilityOfConversion", label: "Conversion Probability", type: "ai_lead_score", group: "AI Insights", isReadonly: true },
  { key: "nextAction", label: "AI Next Action", type: "ai_next_action", group: "AI Insights", isReadonly: true },
];

const LEAD_SYSTEM_FIELDS = [
  { key: "_id", label: "Record ID", type: "unique_id" },
  { key: "createdAt", label: "Created At", type: "datetime" },
  { key: "updatedAt", label: "Updated At", type: "datetime" },
  { key: "phoneNormalized", label: "Normalized Phone", type: "phone" },
  { key: "convertedAt", label: "Converted At", type: "datetime" },
];

function mapQualType(t = "string") {
  if (t === "number") return "decimal";
  if (t === "boolean") return "checkbox";
  if (t === "select") return "select";
  return "text";
}

export async function seedStandardObjectsAndFields(tenantModels, organization) {
  const { CrmObject, CrmFieldGroup, CrmFieldDefinition } = tenantModels;
  const organizationId = organization?._id || organization;
  const createdObjects = [];

  for (const objSpec of STANDARD_OBJECTS) {
    const obj = await CrmObject.findOneAndUpdate(
      { organizationId, key: objSpec.key },
      {
        $setOnInsert: {
          ...objSpec,
          organizationId,
          isSystem: true,
          isCustom: false,
          isActive: true,
        },
      },
      { upsert: true, returnDocument: "after" }
    ).lean();
    createdObjects.push(obj);
  }

  const leadsObj = createdObjects.find((o) => o.key === "leads");
  if (leadsObj) {
    const groupCache = new Map();
    const ensureGroup = async (name, order = 0) => {
      const internalName = name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
      if (groupCache.has(internalName)) return groupCache.get(internalName);
      const grp = await CrmFieldGroup.findOneAndUpdate(
        { organizationId, objectId: leadsObj._id, internalName },
        {
          $setOnInsert: {
            organizationId,
            objectId: leadsObj._id,
            objectKey: "leads",
            name,
            internalName,
            displayOrder: order,
            isSystem: true,
            isActive: true,
          },
        },
        { upsert: true, returnDocument: "after" }
      ).lean();
      groupCache.set(internalName, grp);
      return grp;
    };

    let order = 1;
    for (const f of LEAD_STANDARD_FIELDS) {
      const grp = await ensureGroup(f.group, order);
      const internalName = f.key.toLowerCase().replace(/[^a-z0-9]+/g, "_");
      await CrmFieldDefinition.findOneAndUpdate(
        { organizationId, objectId: leadsObj._id, internalName },
        {
          $setOnInsert: {
            organizationId,
            objectId: leadsObj._id,
            objectKey: "leads",
            groupId: grp._id,
            label: f.label,
            internalName,
            fieldType: f.type,
            fieldSource: "standard",
            storageType: "column",
            existingColumnMapping: f.key,
            isSystem: false,
            isStandard: true,
            isCustom: false,
            isRequired: Boolean(f.isRequired),
            isReadonly: Boolean(f.isReadonly),
            isVisibleInTable: ["name", "phone", "status", "source", "assignedTo", "dealValue"].includes(f.key),
            isVisibleInForm: true,
            displayOrder: order++,
            status: "published",
            isActive: true,
          },
        },
        { upsert: true }
      );
    }

    for (const f of LEAD_SYSTEM_FIELDS) {
      const internalName = f.key.toLowerCase().replace(/[^a-z0-9]+/g, "_");
      await CrmFieldDefinition.findOneAndUpdate(
        { organizationId, objectId: leadsObj._id, internalName },
        {
          $setOnInsert: {
            organizationId,
            objectId: leadsObj._id,
            objectKey: "leads",
            label: f.label,
            internalName,
            fieldType: f.type,
            fieldSource: "system",
            storageType: "column",
            existingColumnMapping: f.key,
            isSystem: true,
            isStandard: false,
            isCustom: false,
            isReadonly: true,
            isVisibleInForm: false,
            displayOrder: order++,
            status: "published",
            isActive: true,
          },
        },
        { upsert: true }
      );
    }

    // Bridge Organization.aiSettings.qualificationFields as read-compatible metadata
    const qualFields = organization?.aiSettings?.qualificationFields || [];
    if (Array.isArray(qualFields) && qualFields.length > 0) {
      const aiGroup = await ensureGroup("AI Insights", 90);
      for (const qf of qualFields) {
        const internalName = `ai_qual_${String(qf.key || "").toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
        if (internalName === "ai_qual_") continue;
        await CrmFieldDefinition.findOneAndUpdate(
          { organizationId, objectId: leadsObj._id, internalName },
          {
            $setOnInsert: {
              organizationId,
              objectId: leadsObj._id,
              objectKey: "leads",
              groupId: aiGroup._id,
              label: qf.label || qf.key,
              internalName,
              description: qf.description || "Bridged from Organization.aiSettings.qualificationFields",
              fieldType: mapQualType(qf.type),
              fieldSource: "standard",
              storageType: "column",
              existingColumnMapping: `aiQualification.${qf.key}`,
              configuration: { bridgedFromQualificationFields: true, options: qf.options || [] },
              isSystem: false,
              isStandard: true,
              isCustom: false,
              isRequired: Boolean(qf.required),
              displayOrder: order++,
              status: "published",
              isActive: true,
            },
          },
          { upsert: true }
        );
      }
    }
  }

  return { objectsSeeded: createdObjects.length };
}
