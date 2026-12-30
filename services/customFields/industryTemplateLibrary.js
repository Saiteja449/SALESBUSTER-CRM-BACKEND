/**
 * Industry Template Library (22 industries).
 * Each template is installed idempotently without overwriting existing customer data.
 */

export const INDUSTRY_TEMPLATES = [
  {
    key: "real_estate",
    name: "Real Estate",
    description: "Property enquiries, BHK, budget, site visit, and builder details.",
    version: "1.0.0",
    fields: [
      { internalName: "property_type", label: "Property Type", fieldType: "select", group: "Property Requirements", options: ["Apartment", "Villa", "Plot", "Commercial"] },
      { internalName: "bhk", label: "BHK", fieldType: "integer", group: "Property Requirements" },
      { internalName: "min_budget", label: "Minimum Budget", fieldType: "currency", group: "Property Requirements" },
      { internalName: "max_budget", label: "Maximum Budget", fieldType: "currency", group: "Property Requirements" },
      { internalName: "preferred_location", label: "Preferred Location", fieldType: "city", group: "Property Requirements" },
      { internalName: "carpet_area", label: "Carpet Area (sq.ft)", fieldType: "decimal", group: "Property Requirements" },
      { internalName: "site_visit_date", label: "Site Visit Date", fieldType: "date", group: "Follow-up Information" },
      { internalName: "loan_required", label: "Loan Required", fieldType: "checkbox", group: "Financial Information" },
    ],
  },
  {
    key: "education",
    name: "Education",
    description: "Courses, qualification, intake, and admission tracking.",
    version: "1.0.0",
    fields: [
      { internalName: "course_interested", label: "Course", fieldType: "text", group: "Education Details" },
      { internalName: "qualification", label: "Qualification", fieldType: "text", group: "Education Details" },
      { internalName: "graduation_year", label: "Graduation Year", fieldType: "year", group: "Education Details" },
      { internalName: "counselling_date", label: "Counselling Date", fieldType: "date", group: "Follow-up Information" },
      { internalName: "admission_status", label: "Admission Status", fieldType: "select", group: "Education Details", options: ["Enquiry", "Counselled", "Applied", "Enrolled"] },
    ],
  },
  {
    key: "overseas_education",
    name: "Overseas Education",
    description: "Preferred country, university, intake, IELTS score, and visa status.",
    version: "1.0.0",
    fields: [
      { internalName: "preferred_country", label: "Preferred Country", fieldType: "country", group: "Overseas Details" },
      { internalName: "university", label: "University", fieldType: "text", group: "Overseas Details" },
      { internalName: "intake", label: "Intake", fieldType: "select", group: "Overseas Details", options: ["Spring", "Summer", "Fall", "Winter"] },
      { internalName: "ielts_score", label: "IELTS Score", fieldType: "decimal", group: "Overseas Details" },
      { internalName: "visa_status", label: "Visa Status", fieldType: "select", group: "Overseas Details", options: ["Not Started", "In Progress", "Approved", "Rejected"] },
    ],
  },
  {
    key: "automobile",
    name: "Automobile",
    description: "Vehicle brand, model, fuel type, exchange, and test drive date.",
    version: "1.0.0",
    fields: [
      { internalName: "vehicle_brand", label: "Brand", fieldType: "text", group: "Vehicle Details" },
      { internalName: "vehicle_model", label: "Model", fieldType: "text", group: "Vehicle Details" },
      { internalName: "fuel_type", label: "Fuel Type", fieldType: "select", group: "Vehicle Details", options: ["Petrol", "Diesel", "EV", "Hybrid", "CNG"] },
      { internalName: "exchange_required", label: "Exchange Required", fieldType: "checkbox", group: "Vehicle Details" },
      { internalName: "test_drive_date", label: "Test Drive Date", fieldType: "date", group: "Follow-up Information" },
    ],
  },
  {
    key: "insurance",
    name: "Insurance",
    description: "Policy type, existing provider, premium, coverage, and renewal date.",
    version: "1.0.0",
    fields: [
      { internalName: "policy_type", label: "Policy Type", fieldType: "select", group: "Policy Details", options: ["Health", "Term Life", "Motor", "Home", "Travel"] },
      { internalName: "existing_provider", label: "Existing Provider", fieldType: "text", group: "Policy Details" },
      { internalName: "annual_premium", label: "Premium", fieldType: "currency", group: "Policy Details" },
      { internalName: "coverage_amount", label: "Coverage", fieldType: "currency", group: "Policy Details" },
      { internalName: "renewal_date", label: "Renewal Date", fieldType: "date", group: "Policy Details" },
    ],
  },
  { key: "healthcare", name: "Healthcare", description: "Consultation and non-clinical enquiry fields.", version: "1.0.0", fields: [{ internalName: "department", label: "Department", fieldType: "text", group: "Enquiry Details" }, { internalName: "consultation_date", label: "Preferred Consultation Date", fieldType: "date", group: "Follow-up Information" }] },
  { key: "recruitment", name: "Recruitment", description: "Candidate role, experience, and CTC fields.", version: "1.0.0", fields: [{ internalName: "job_role", label: "Job Role", fieldType: "text", group: "Hiring Details" }, { internalName: "experience_years", label: "Experience (Years)", fieldType: "decimal", group: "Hiring Details" }, { internalName: "expected_ctc", label: "Expected CTC", fieldType: "currency", group: "Hiring Details" }] },
  { key: "digital_marketing", name: "Digital Marketing", description: "Ad budget, target channels, and monthly retainer.", version: "1.0.0", fields: [{ internalName: "monthly_ad_budget", label: "Monthly Ad Budget", fieldType: "currency", group: "Campaign Details" }, { internalName: "target_channels", label: "Target Channels", fieldType: "multi_select", group: "Campaign Details", options: ["Meta Ads", "Google Ads", "SEO", "YouTube"] }] },
  { key: "manufacturing", name: "Manufacturing", description: "Product category, MOQ, and dealer type.", version: "1.0.0", fields: [{ internalName: "product_category", label: "Product Category", fieldType: "text", group: "Order Details" }, { internalName: "moq", label: "Order Quantity (MOQ)", fieldType: "integer", group: "Order Details" }] },
  { key: "bpo", name: "BPO", description: "Campaign, language, disposition, and escalation tracking.", version: "1.0.0", fields: [{ internalName: "bpo_process", label: "Process", fieldType: "text", group: "Call Operations" }, { internalName: "preferred_language", label: "Language", fieldType: "select", group: "Call Operations", options: ["English", "Hindi", "Telugu", "Tamil", "Kannada", "Malayalam"] }, { internalName: "call_disposition", label: "Call Disposition", fieldType: "text", group: "Call Operations" }] },
  { key: "travel", name: "Travel", description: "Destination, travel dates, and group size.", version: "1.0.0", fields: [{ internalName: "destination", label: "Destination", fieldType: "text", group: "Trip Details" }, { internalName: "travel_date", label: "Travel Date", fieldType: "date", group: "Trip Details" }, { internalName: "travelers_count", label: "Number of Travelers", fieldType: "integer", group: "Trip Details" }] },
  { key: "logistics", name: "Logistics", description: "Origin, destination, and shipment weight.", version: "1.0.0", fields: [{ internalName: "origin_city", label: "Origin City", fieldType: "city", group: "Shipment Details" }, { internalName: "destination_city", label: "Destination City", fieldType: "city", group: "Shipment Details" }, { internalName: "shipment_weight_kg", label: "Weight (kg)", fieldType: "decimal", group: "Shipment Details" }] },
  { key: "retail", name: "Retail", description: "Store branch and product interest.", version: "1.0.0", fields: [{ internalName: "store_branch", label: "Store Branch", fieldType: "text", group: "Store Details" }, { internalName: "product_interest", label: "Product Interest", fieldType: "text", group: "Store Details" }] },
  { key: "ecommerce", name: "E-commerce", description: "Order value and cart category.", version: "1.0.0", fields: [{ internalName: "order_value", label: "Order Value", fieldType: "currency", group: "Order Details" }, { internalName: "cart_category", label: "Cart Category", fieldType: "text", group: "Order Details" }] },
  { key: "financial_services", name: "Financial Services", description: "Loan enquiry amount and tenure.", version: "1.0.0", fields: [{ internalName: "loan_amount", label: "Loan Amount", fieldType: "currency", group: "Financial Details" }, { internalName: "tenure_months", label: "Tenure (Months)", fieldType: "integer", group: "Financial Details" }] },
  { key: "construction", name: "Construction", description: "Project type and estimated area.", version: "1.0.0", fields: [{ internalName: "project_type", label: "Project Type", fieldType: "text", group: "Project Details" }, { internalName: "builtup_area", label: "Built-up Area", fieldType: "decimal", group: "Project Details" }] },
  { key: "hospitality", name: "Hotels and Hospitality", description: "Check-in, check-out, and guest count.", version: "1.0.0", fields: [{ internalName: "check_in_date", label: "Check-in Date", fieldType: "date", group: "Booking Details" }, { internalName: "guests_count", label: "Guests", fieldType: "integer", group: "Booking Details" }] },
  { key: "agriculture", name: "Agriculture", description: "Crop type and acreage.", version: "1.0.0", fields: [{ internalName: "crop_type", label: "Crop Type", fieldType: "text", group: "Farm Details" }, { internalName: "acreage", label: "Acreage", fieldType: "decimal", group: "Farm Details" }] },
  { key: "pet_services", name: "Pet Services", description: "Pet type, breed, and service date.", version: "1.0.0", fields: [{ internalName: "pet_type", label: "Pet Type", fieldType: "select", group: "Pet Details", options: ["Dog", "Cat", "Bird", "Other"] }, { internalName: "pet_breed", label: "Breed", fieldType: "text", group: "Pet Details" }] },
  { key: "saas", name: "Software and SaaS", description: "Seat count, current tool, and demo date.", version: "1.0.0", fields: [{ internalName: "team_size", label: "Team Size", fieldType: "integer", group: "Qualification" }, { internalName: "current_tool", label: "Current Software", fieldType: "text", group: "Qualification" }] },
  { key: "professional_services", name: "Professional Services", description: "Engagement scope and timeline.", version: "1.0.0", fields: [{ internalName: "engagement_scope", label: "Engagement Scope", fieldType: "textarea", group: "Project Details" }, { internalName: "target_start_date", label: "Target Start Date", fieldType: "date", group: "Project Details" }] },
  { key: "general_business", name: "General Business", description: "Universal enquiry tracking fields.", version: "1.0.0", fields: [{ internalName: "requirement_summary", label: "Requirement Summary", fieldType: "textarea", group: "Requirements" }, { internalName: "estimated_budget", label: "Estimated Budget", fieldType: "currency", group: "Requirements" }] },
];

export function getTemplateByKey(key) {
  return INDUSTRY_TEMPLATES.find((t) => t.key === String(key || "").toLowerCase()) || null;
}
