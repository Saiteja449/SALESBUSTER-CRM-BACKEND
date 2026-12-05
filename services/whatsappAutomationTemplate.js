/**
 * Renders the small set of values used by transactional WhatsApp automations.
 * The template submitted to Meta stays authoritative; this only supplies its
 * numbered parameters and a text copy for the CRM conversation history.
 */
export const buildAutomationTemplatePayload = (template, values = {}) => {
  const components = [];
  let renderedBody = "";
  const byIndex = {
    1: values.name || "there",
    2: values.company || "Our Team",
    3: values.service || "General Enquiry",
    4: values.callbackNumber || "",
  };

  for (const component of template?.components || []) {
    if (!["BODY", "HEADER"].includes(String(component.type || "").toUpperCase()) || !component.text) continue;
    const matches = [...new Set(component.text.match(/\{\{\d+\}\}/g) || [])]
      .sort((a, b) => Number(a.replace(/\D/g, "")) - Number(b.replace(/\D/g, "")));
    if (!matches.length) {
      if (String(component.type).toUpperCase() === "BODY") renderedBody = component.text;
      continue;
    }
    const parameters = matches.map((match) => {
      const index = Number(match.replace(/\D/g, ""));
      const value = String(byIndex[index] ?? "").trim();
      return { type: "text", text: value || " " };
    });
    components.push({ type: String(component.type).toLowerCase(), parameters });
    if (String(component.type).toUpperCase() === "BODY") {
      renderedBody = component.text.replace(/\{\{(\d+)\}\}/g, (_match, index) => String(byIndex[index] ?? ""));
    }
  }
  return { components, renderedBody };
};
