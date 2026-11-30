import BaseSearchProvider from "./baseProvider.js";

const THE_COMPANIES_API_URL = "https://api.thecompaniesapi.com/v2/companies";

export class TheCompaniesApiProvider extends BaseSearchProvider {
  constructor() {
    super("The Companies API");
  }

  isConfigured() {
    return Boolean(process.env.THE_COMPANIES_API_KEY);
  }

  async searchBusinesses(filters = {}) {
    const apiKey = process.env.THE_COMPANIES_API_KEY;
    if (!apiKey) {
      return {
        provider: this.name,
        status: "unconfigured",
        results: [],
        durationMs: 0,
        error: "THE_COMPANIES_API_KEY not configured",
      };
    }

    const start = Date.now();
    const { prompt, industry, city, limit } = filters;
    const size = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 25) : 10;

    const cleanTerm = String(prompt || "")
      .replace(/\b(find|search|get|fetch|look for|show me|give me|list of|with|founders?|verified|phone numbers?|emails?)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();

    const search = cleanTerm || [industry !== "All" ? industry : "", city !== "All" ? city : ""].filter(Boolean).join(" ").trim();
    const params = new URLSearchParams({
      search,
      size: String(size),
      token: apiKey,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    try {
      const res = await fetch(`${THE_COMPANIES_API_URL}?${params.toString()}`, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${apiKey}`,
        },
      });
      const durationMs = Date.now() - start;

      if (!res.ok) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs,
          error: `The Companies API returned HTTP ${res.status}`,
        };
      }

      const data = await res.json();
      const companies = Array.isArray(data?.companies) ? data.companies : [];
      const retrievedAt = new Date().toISOString();

      const results = companies
        .filter((c) => c?.about?.name || c?.domain?.domain)
        .map((c) => {
          const domain = c.domain?.domain || "";
          const name = c.about?.name || domain;
          return {
            companyName: String(name).trim(),
            website: domain ? `https://${domain}` : "",
            industry: c.about?.industry || (industry && industry !== "All" ? industry : null),
            description: c.descriptions?.primary || null,
            location: c.locations?.headquarters?.city?.name || null,
            city: c.locations?.headquarters?.city?.name || (city && city !== "All" ? city : null),
            country: c.locations?.headquarters?.country?.name || null,
            phone: c.contacts?.phones?.[0]?.value || null,
            email: c.contacts?.emails?.[0]?.value || null,
            founders: [],
            socialLinks: {
              linkedin: c.socials?.linkedin?.url || null,
              twitter: c.socials?.twitter?.url || null,
              facebook: c.socials?.facebook?.url || null,
              instagram: c.socials?.instagram?.url || null,
            },
            sources: domain
              ? [{ url: `https://${domain}`, field: "companyName", accessedAt: retrievedAt, provider: this.name }]
              : [],
            sourceUrl: domain ? `https://${domain}` : "",
            source: this.name,
            confidenceScore: 84,
            matchReasons: ["Structured company profile from The Companies API"],
            retrievedAt,
          };
        });

      return { provider: this.name, status: "success", results, durationMs, error: null };
    } catch (err) {
      const durationMs = Date.now() - start;
      return {
        provider: this.name,
        status: err?.name === "AbortError" ? "timeout" : "error",
        results: [],
        durationMs,
        error: err?.message || "The Companies API lookup failed",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export default TheCompaniesApiProvider;
