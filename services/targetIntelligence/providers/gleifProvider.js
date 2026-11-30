import BaseSearchProvider from "./baseProvider.js";

const GLEIF_API_URL = "https://api.gleif.org/api/v1/lei-records";

export class GleifProvider extends BaseSearchProvider {
  constructor() {
    super("GLEIF Legal Entity Registry");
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

    const pageSize = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 20) : 10;
    const params = new URLSearchParams({
      "filter[fulltext]": q,
      "page[size]": String(pageSize),
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(`${GLEIF_API_URL}?${params.toString()}`, {
        signal: controller.signal,
        headers: { Accept: "application/vnd.api+json" },
      });
      const durationMs = Date.now() - start;

      if (!res.ok) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs,
          error: `GLEIF API returned HTTP ${res.status}`,
        };
      }

      const json = await res.json();
      const records = Array.isArray(json?.data) ? json.data : [];
      const retrievedAt = new Date().toISOString();

      const results = records
        .map((rec) => {
          const entity = rec?.attributes?.entity;
          if (!entity?.legalName?.name) return null;
          const addr = entity.legalAddress || entity.headquartersAddress || {};
          const lei = rec.id || rec.attributes?.lei || "";
          const gleifUrl = lei ? `https://search.gleif.org/#/record/${lei}` : "https://search.gleif.org/";

          return {
            companyName: String(entity.legalName.name).trim(),
            website: "",
            industry: industry && industry !== "All" ? industry : null,
            description: entity.category ? `GLEIF Legal Entity (${entity.status || "ACTIVE"})` : null,
            location: Array.isArray(addr.addressLines) ? addr.addressLines.join(", ") : null,
            city: addr.city || (city && city !== "All" ? city : null),
            state: addr.region || null,
            country: addr.country || "India",
            phone: null,
            email: null,
            decisionMaker: null,
            founders: [],
            sources: [{ url: gleifUrl, field: "companyName", accessedAt: retrievedAt, provider: this.name }],
            sourceUrl: gleifUrl,
            source: this.name,
            confidenceScore: 77,
            matchReasons: ["Verified Legal Entity from GLEIF global registry"],
            retrievedAt,
          };
        })
        .filter(Boolean);

      return { provider: this.name, status: "success", results, durationMs, error: null };
    } catch (err) {
      const durationMs = Date.now() - start;
      return {
        provider: this.name,
        status: err?.name === "AbortError" ? "timeout" : "error",
        results: [],
        durationMs,
        error: err?.message || "GLEIF lookup failed",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export default GleifProvider;
