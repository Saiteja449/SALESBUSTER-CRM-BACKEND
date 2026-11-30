import BaseSearchProvider from "./baseProvider.js";

const DIFFBOT_KG_URL = "https://kg.diffbot.com/kg/v3/dql";

export class DiffbotProvider extends BaseSearchProvider {
  constructor() {
    super("Diffbot Knowledge Graph");
  }

  isConfigured() {
    return Boolean(process.env.DIFFBOT_TOKEN);
  }

  async searchBusinesses(filters = {}) {
    const token = process.env.DIFFBOT_TOKEN;
    if (!token) {
      return {
        provider: this.name,
        status: "unconfigured",
        results: [],
        durationMs: 0,
        error: "DIFFBOT_TOKEN not configured",
      };
    }

    const start = Date.now();
    const { prompt, industry, city, limit } = filters;
    const size = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 25) : 10;

    const terms = [];
    if (industry && industry !== "All") terms.push(`industries:"${industry.replace(/"/g, "")}"`);
    if (city && city !== "All") terms.push(`location.city.name:"${city.replace(/"/g, "")}"`);
    if (terms.length === 0 && prompt) {
      terms.push(`description:"${String(prompt).slice(0, 60).replace(/"/g, "")}"`);
    }
    const dqlQuery = `type:Organization ${terms.join(" ")}`.trim();

    const params = new URLSearchParams({
      type: "query",
      token,
      query: dqlQuery,
      size: String(size),
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    try {
      const res = await fetch(`${DIFFBOT_KG_URL}?${params.toString()}`, {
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
          error: `Diffbot KG returned HTTP ${res.status}`,
        };
      }

      const data = await res.json();
      const entities = Array.isArray(data?.data) ? data.data.map((d) => d?.entity).filter(Boolean) : [];
      const retrievedAt = new Date().toISOString();

      const results = entities
        .filter((e) => e.name)
        .map((e) => {
          const founders = Array.isArray(e.founders)
            ? e.founders
                .filter((f) => f?.name)
                .map((f) => ({ name: f.name, title: "Founder", designation: "Founder" }))
            : [];
          if (founders.length === 0 && e.ceo?.name) {
            founders.push({ name: e.ceo.name, title: "CEO", designation: "CEO" });
          }

          return {
            companyName: String(e.name).trim(),
            website: e.homepageUri ? (e.homepageUri.startsWith("http") ? e.homepageUri : `https://${e.homepageUri}`) : "",
            industry: e.industries?.[0] || (industry && industry !== "All" ? industry : null),
            description: e.summary || e.description || null,
            location: e.location?.address || null,
            city: e.location?.city?.name || (city && city !== "All" ? city : null),
            country: e.location?.country?.name || null,
            phone: e.phoneNumbers?.[0]?.digits || null,
            email: e.emailAddresses?.[0]?.contactString || null,
            founders,
            socialLinks: {
              linkedin: e.linkedInUri || null,
              twitter: e.twitterUri || null,
              facebook: e.facebookUri || null,
            },
            sources: e.diffbotUri
              ? [{ url: e.diffbotUri, field: "companyName", accessedAt: retrievedAt, provider: this.name }]
              : [],
            sourceUrl: e.homepageUri || e.diffbotUri || "",
            source: this.name,
            confidenceScore: 85,
            matchReasons: ["Structured entity from Diffbot Knowledge Graph"],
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
        error: err?.message || "Diffbot KG lookup failed",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export default DiffbotProvider;
