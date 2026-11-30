import BaseSearchProvider from "./baseProvider.js";

const OPENCORPORATES_API_URL = "https://api.opencorporates.com/v0.4/companies/search";

export class OpenCorporatesProvider extends BaseSearchProvider {
  constructor() {
    super("OpenCorporates Registry");
  }

  isConfigured() {
    return true;
  }

  async searchBusinesses(filters = {}) {
    const start = Date.now();
    const { prompt, industry, city, limit } = filters;

    const cleanTerm = String(prompt || "")
      .replace(/\b(find|search|get|fetch|look for|show me|give me|list of|companies|startups|with|founders?|verified|phone numbers?|emails?)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();

    const q = cleanTerm || [industry !== "All" ? industry : "", city !== "All" ? city : ""].filter(Boolean).join(" ").trim();
    if (!q) {
      return { provider: this.name, status: "success", results: [], durationMs: 0, error: null };
    }

    const perPage = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 30) : 10;
    const params = new URLSearchParams({ q, per_page: String(perPage) });
    if (process.env.OPENCORPORATES_API_KEY) {
      params.set("api_token", process.env.OPENCORPORATES_API_KEY);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(`${OPENCORPORATES_API_URL}?${params.toString()}`, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });

      const durationMs = Date.now() - start;
      if (!res.ok) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs,
          error: `OpenCorporates returned HTTP ${res.status}`,
        };
      }

      const data = await res.json();
      const companies = data?.results?.companies || [];
      const retrievedAt = new Date().toISOString();

      const results = companies
        .map((entry) => entry?.company)
        .filter((c) => c && c.name)
        .map((c) => ({
          companyName: String(c.name).trim(),
          website: "",
          industry: c.industry_codes?.[0]?.industry_code?.description || (industry && industry !== "All" ? industry : null),
          description: c.company_type ? `${c.company_type} (${c.current_status || "Active"})` : null,
          location: c.registered_address_in_full || null,
          city: c.registered_address?.locality || (city && city !== "All" ? city : null),
          state: c.registered_address?.region || null,
          country: c.registered_address?.country || c.jurisdiction_code?.toUpperCase() || null,
          phone: null,
          email: null,
          decisionMaker: null,
          founders: [],
          sources: c.opencorporates_url
            ? [{ url: c.opencorporates_url, field: "companyName", accessedAt: retrievedAt, provider: this.name }]
            : [],
          sourceUrl: c.opencorporates_url || "",
          source: this.name,
          confidenceScore: 76,
          matchReasons: ["Verified corporate registry record from OpenCorporates"],
          retrievedAt,
        }));

      return { provider: this.name, status: "success", results, durationMs, error: null };
    } catch (err) {
      const durationMs = Date.now() - start;
      return {
        provider: this.name,
        status: err?.name === "AbortError" ? "timeout" : "error",
        results: [],
        durationMs,
        error: err?.message || "OpenCorporates lookup failed",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export default OpenCorporatesProvider;
