import BaseSearchProvider from "./baseProvider.js";

const WIKIDATA_SPARQL_URL = "https://query.wikidata.org/sparql";

export class WikidataProvider extends BaseSearchProvider {
  constructor() {
    super("Wikidata Knowledge Base");
  }

  isConfigured() {
    return true;
  }

  async searchBusinesses(filters = {}) {
    const start = Date.now();
    const { prompt, industry, city, limit } = filters;

    const targetCity = city && city !== "All" ? city : "";
    const rawTerm = String(prompt || industry || "")
      .replace(/\b(find|search|get|fetch|look for|show me|give me|list of|companies|startups|businesses|in|with|founders?|verified|phone numbers?|emails?)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();

    const searchTokens = rawTerm
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 2 && w !== targetCity.toLowerCase())
      .slice(0, 3);

    const maxRows = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 20) : 10;
    const cityFilter = targetCity
      ? `FILTER(CONTAINS(LCASE(STR(?hqLabel)), "${targetCity.toLowerCase().replace(/"/g, "")}"))`
      : "";
    const indFilter =
      searchTokens.length > 0
        ? `FILTER(${searchTokens
            .map((t) => `CONTAINS(LCASE(CONCAT(STR(?companyLabel), " ", STR(?industryLabel))), "${t.replace(/"/g, "")}")`)
            .join(" || ")})`
        : "";

    const sparql = `
SELECT DISTINCT ?company ?companyLabel ?website ?founderLabel ?hqLabel ?industryLabel WHERE {
  ?company wdt:P31/wdt:P279* wd:Q4830453 .
  ?company wdt:P856 ?website .
  OPTIONAL { ?company wdt:P159 ?hq . ?hq rdfs:label ?hqLabel . FILTER(LANG(?hqLabel) = "en") }
  OPTIONAL { ?company wdt:P452 ?ind . ?ind rdfs:label ?industryLabel . FILTER(LANG(?industryLabel) = "en") }
  OPTIONAL { ?company wdt:P112 ?founder . ?founder rdfs:label ?founderLabel . FILTER(LANG(?founderLabel) = "en") }
  ?company rdfs:label ?companyLabel . FILTER(LANG(?companyLabel) = "en")
  ${cityFilter}
  ${indFilter}
} LIMIT ${maxRows}`.trim();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    try {
      const url = `${WIKIDATA_SPARQL_URL}?query=${encodeURIComponent(sparql)}`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: "application/sparql-results+json",
          "User-Agent": "SalesBusterCRM/1.0 (support@salesbuster.ai)",
        },
      });
      const durationMs = Date.now() - start;

      if (!res.ok) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs,
          error: `Wikidata returned HTTP ${res.status}`,
        };
      }

      const json = await res.json();
      const bindings = Array.isArray(json?.results?.bindings) ? json.results.bindings : [];
      const retrievedAt = new Date().toISOString();
      const byEntity = new Map();

      for (const b of bindings) {
        const entityUrl = b.company?.value || "";
        const name = b.companyLabel?.value || "";
        const website = b.website?.value || "";
        if (!name || !website) continue;

        if (!byEntity.has(entityUrl)) {
          byEntity.set(entityUrl, {
            companyName: name.trim(),
            website: website.trim(),
            industry: b.industryLabel?.value || (industry && industry !== "All" ? industry : null),
            description: null,
            location: b.hqLabel?.value || null,
            city: b.hqLabel?.value || (targetCity || null),
            country: "India",
            phone: null,
            email: null,
            decisionMaker: null,
            founders: [],
            sources: [{ url: entityUrl || website, field: "companyName", accessedAt: retrievedAt, provider: this.name }],
            sourceUrl: entityUrl || website,
            source: this.name,
            confidenceScore: 84,
            matchReasons: ["Structured entity with official website & founders from Wikidata"],
            retrievedAt,
          });
        }

        const founderName = b.founderLabel?.value?.trim();
        const entry = byEntity.get(entityUrl);
        if (founderName && !entry.founders.some((f) => f.name === founderName)) {
          entry.founders.push({ name: founderName, title: "Founder", designation: "Founder" });
        }
      }

      return {
        provider: this.name,
        status: "success",
        results: Array.from(byEntity.values()),
        durationMs,
        error: null,
      };
    } catch (err) {
      const durationMs = Date.now() - start;
      return {
        provider: this.name,
        status: err?.name === "AbortError" ? "timeout" : "error",
        results: [],
        durationMs,
        error: err?.message || "Wikidata SPARQL query failed",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export default WikidataProvider;
