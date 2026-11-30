import BaseSearchProvider from "./baseProvider.js";

const SEC_EFTS_URL = "https://efts.sec.gov/LATEST/search-index";

export class SecEdgarProvider extends BaseSearchProvider {
  constructor() {
    super("SEC EDGAR");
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

    const desired = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 25) : 10;
    const params = new URLSearchParams({
      q: `"${q}"`,
      forms: "10-K,S-1",
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch(`${SEC_EFTS_URL}?${params.toString()}`, {
        signal: controller.signal,
        headers: {
          "User-Agent": process.env.SEC_EDGAR_USER_AGENT || "SalesBusterCRM/1.0 (support@salesbuster.ai)",
          Accept: "application/json",
        },
      });

      const durationMs = Date.now() - start;
      if (!res.ok) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs,
          error: `SEC EDGAR returned HTTP ${res.status}`,
        };
      }

      const data = await res.json();
      const hits = Array.isArray(data?.hits?.hits) ? data.hits.hits : [];
      const seenCiks = new Set();
      const results = [];
      const retrievedAt = new Date().toISOString();

      for (const hit of hits) {
        if (results.length >= desired) break;
        const src = hit?._source || {};
        const cik = Array.isArray(src.ciks) ? src.ciks[0] : null;
        const rawName = Array.isArray(src.display_names) ? src.display_names[0] : "";
        const companyName = String(rawName).replace(/\s*\(CIK\s*\d+\)\s*$/i, "").trim();
        if (!companyName || (cik && seenCiks.has(cik))) continue;
        if (cik) seenCiks.add(cik);

        const edgarUrl = cik ? `https://www.sec.gov/edgar/browse/?CIK=${cik}` : "https://www.sec.gov/edgar/searchedgar/companysearch";
        const bizLoc = Array.isArray(src.biz_locations) ? src.biz_locations[0] : null;

        results.push({
          companyName,
          website: "",
          industry: industry && industry !== "All" ? industry : null,
          description: src.form ? `SEC ${src.form} Filing (${src.file_date || ""})` : null,
          location: bizLoc || null,
          city: bizLoc ? String(bizLoc).split(",")[0]?.trim() : (city && city !== "All" ? city : null),
          country: "United States",
          phone: null,
          email: null,
          decisionMaker: null,
          founders: [],
          sources: [{ url: edgarUrl, field: "companyName", accessedAt: retrievedAt, provider: this.name }],
          sourceUrl: edgarUrl,
          source: this.name,
          confidenceScore: 80,
          matchReasons: ["SEC EDGAR public filing match"],
          retrievedAt,
        });
      }

      return { provider: this.name, status: "success", results, durationMs, error: null };
    } catch (err) {
      const durationMs = Date.now() - start;
      return {
        provider: this.name,
        status: err?.name === "AbortError" ? "timeout" : "error",
        results: [],
        durationMs,
        error: err?.message || "SEC EDGAR lookup failed",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export default SecEdgarProvider;
