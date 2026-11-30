import BaseSearchProvider from "./baseProvider.js";
import { isNonCompanyDomain, isListicleOrDirectoryResult } from "../domainFilter.js";

function getRootDomain(urlStr = "") {
  try {
    return new URL(urlStr).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export class SearxngProvider extends BaseSearchProvider {
  constructor() {
    super("SearXNG Metasearch");
  }

  isConfigured() {
    return Boolean(process.env.SEARXNG_URL && process.env.SEARXNG_URL.trim());
  }

  async searchBusinesses(filters = {}) {
    const baseUrl = (process.env.SEARXNG_URL || "").trim().replace(/\/$/, "");
    if (!baseUrl) {
      return {
        provider: this.name,
        status: "unconfigured",
        results: [],
        durationMs: 0,
        error: "SEARXNG_URL not configured",
      };
    }

    const start = Date.now();
    const { prompt, industry, city, limit } = filters;

    const cleanPrompt = String(prompt || "")
      .replace(/\b(find|search|get|fetch|look for|show me|give me|list of|top|best)\b/gi, "")
      .replace(/\b(with|having|including|and)\s+(founder names?|founders?|mobile numbers?|phones?|business emails?|emails?|websites?|contact details?|contacts?)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();

    let query = cleanPrompt;
    if (!query) {
      const ind = industry && industry !== "All" ? industry : "companies";
      const loc = city && city !== "All" ? city : "India";
      query = `${ind} in ${loc}`;
    } else if (city && city !== "All" && !query.toLowerCase().includes(city.toLowerCase())) {
      query = `${query} in ${city}`;
    }
    query = `${query} "about us" OR "contact" -top -list -directory`;

    const desiredCount = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 40) : 10;
    const params = new URLSearchParams({
      q: query,
      format: "json",
      language: "en",
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    try {
      const res = await fetch(`${baseUrl}/search?${params.toString()}`, {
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
          error: `SearXNG returned HTTP ${res.status}`,
        };
      }

      const data = await res.json();
      const rawResults = Array.isArray(data?.results) ? data.results : [];
      const seenDomains = new Set();
      const results = [];
      const retrievedAt = new Date().toISOString();

      for (const r of rawResults) {
        if (results.length >= desiredCount) break;
        const targetUrl = r.url || "";
        const domain = getRootDomain(targetUrl);
        if (!domain || isNonCompanyDomain(domain) || seenDomains.has(domain)) continue;
        if (isListicleOrDirectoryResult(r.title || "", targetUrl)) continue;

        seenDomains.add(domain);
        const companyName =
          String(r.title || "")
            .split(/\s+[-|–—:•]\s+|[|–—•]/)[0]
            ?.replace(/\b(home|official website|welcome to|services|page)\b/gi, "")
            ?.trim() || domain;

        results.push({
          companyName,
          website: `https://${domain}`,
          industry: industry && industry !== "All" ? industry : null,
          description: r.content || null,
          location: null,
          city: city && city !== "All" ? city : null,
          country: "India",
          phone: null,
          email: null,
          decisionMaker: null,
          founders: [],
          sources: [{ url: targetUrl, field: "companyName", accessedAt: retrievedAt, provider: this.name }],
          sourceUrl: targetUrl,
          source: this.name,
          confidenceScore: 80,
          matchReasons: ["Self-hosted SearXNG metasearch result"],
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
        error: err?.message || "SearXNG search failed",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export default SearxngProvider;
