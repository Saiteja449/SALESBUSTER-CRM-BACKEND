import BaseSearchProvider from "./baseProvider.js";
import { isNonCompanyDomain, isListicleOrDirectoryResult } from "../domainFilter.js";
import { normalizeDomain } from "../verificationService.js";

const SERPAPI_ENDPOINT = "https://serpapi.com/search.json";

function buildCleanQuery(filters = {}) {
  const { prompt, industry, city } = filters;
  const cleanPrompt = String(prompt || "")
    .replace(/\b(find|search|get|fetch|look for|show me|give me|list of|with|founders?|verified|phone numbers?|emails?)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  if (cleanPrompt) {
    if (city && city !== "All" && !cleanPrompt.toLowerCase().includes(city.toLowerCase())) {
      return `${cleanPrompt} in ${city}`;
    }
    return cleanPrompt;
  }

  const ind = industry && industry !== "All" ? industry : "companies";
  const loc = city && city !== "All" ? city : "India";
  return `${ind} companies in ${loc}`;
}

async function fetchSerpApi(params, timeoutMs = 10000) {
  const url = new URL(SERPAPI_ENDPOINT);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      url.searchParams.set(k, String(v));
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    return { ok: true, status: res.status, data: await res.json() };
  } catch (err) {
    return { ok: false, status: 0, error: err?.message || "Request failed", data: null };
  } finally {
    clearTimeout(timeout);
  }
}

export class SerpApiProvider extends BaseSearchProvider {
  constructor() {
    super("SerpAPI (Google Maps + Search)");
  }

  isConfigured() {
    return Boolean(process.env.SERPAPI_API_KEY && process.env.SERPAPI_API_KEY.trim());
  }

  async searchBusinesses(filters = {}) {
    const apiKey = (process.env.SERPAPI_API_KEY || "").trim();
    if (!apiKey) {
      return {
        provider: this.name,
        status: "unconfigured",
        results: [],
        durationMs: 0,
        error: "SERPAPI_API_KEY not configured",
      };
    }

    const start = Date.now();
    const { industry, city, limit } = filters;
    const desiredCount = limit ? Math.min(Math.max(parseInt(limit, 10) || 15, 1), 30) : 15;
    const query = buildCleanQuery(filters);
    const retrievedAt = new Date().toISOString();

    try {
      const [mapsRes, webRes] = await Promise.all([
        fetchSerpApi({
          engine: "google_maps",
          q: query,
          type: "search",
          gl: "in",
          hl: "en",
          api_key: apiKey,
        }),
        fetchSerpApi({
          engine: "google",
          q: `${query} official website`,
          gl: "in",
          hl: "en",
          num: Math.min(desiredCount, 20),
          api_key: apiKey,
        }),
      ]);

      const results = [];
      const seenDomains = new Set();

      // 1. Google Maps local_results (highest quality: verified names, phones, websites, addresses)
      const localResults = Array.isArray(mapsRes?.data?.local_results) ? mapsRes.data.local_results : [];
      for (const place of localResults) {
        if (!place?.title) continue;
        const normDomain = normalizeDomain(place.website || "");
        if (normDomain && isNonCompanyDomain(normDomain)) continue;
        if (normDomain) seenDomains.add(normDomain);

        results.push({
          companyName: String(place.title).trim(),
          website: place.website || "",
          industry: place.type || (industry && industry !== "All" ? industry : null),
          description: place.description || (place.type ? `${place.type} (Google Maps)` : null),
          location: place.address || null,
          city: city && city !== "All" ? city : null,
          country: "India",
          phone: place.phone || null,
          email: null,
          decisionMaker: null,
          founders: [],
          sources: [
            {
              url: place.website || place.place_id_search || "https://maps.google.com/",
              field: "companyName",
              accessedAt: retrievedAt,
              provider: "SerpAPI Google Maps",
            },
          ],
          sourceUrl: place.website || "",
          source: "SerpAPI Google Maps",
          confidenceScore: 95,
          matchReasons: ["Verified Google Maps business listing via SerpAPI"],
          retrievedAt,
        });
      }

      // 2. Knowledge Graph (when Google returns an entity card with founders/website/phone)
      const kg = webRes?.data?.knowledge_graph;
      if (kg?.title && kg?.website) {
        const kgDomain = normalizeDomain(kg.website);
        if (kgDomain && !isNonCompanyDomain(kgDomain) && !seenDomains.has(kgDomain)) {
          seenDomains.add(kgDomain);
          const founders = Array.isArray(kg.founders)
            ? kg.founders.map((f) => (typeof f === "string" ? f : f?.name)).filter(Boolean)
            : kg.founder
            ? [String(kg.founder)]
            : [];

          results.push({
            companyName: String(kg.title).trim(),
            website: kg.website,
            industry: kg.type || (industry && industry !== "All" ? industry : null),
            description: kg.description || null,
            location: kg.headquarters || null,
            city: city && city !== "All" ? city : null,
            country: "India",
            phone: kg.phone || null,
            email: null,
            decisionMaker: founders[0] ? { name: founders[0], title: "Founder" } : null,
            founders,
            sources: [
              {
                url: kg.website,
                field: "companyName",
                accessedAt: retrievedAt,
                provider: "SerpAPI Knowledge Graph",
              },
            ],
            sourceUrl: kg.website,
            source: "SerpAPI Google Search",
            confidenceScore: 92,
            matchReasons: ["Google Knowledge Graph entity via SerpAPI"],
            retrievedAt,
          });
        }
      }

      // 3. Organic web results (official company sites, filtering out directories/listicles)
      const organicResults = Array.isArray(webRes?.data?.organic_results) ? webRes.data.organic_results : [];
      for (const item of organicResults) {
        if (results.length >= desiredCount) break;
        if (!item?.link || !item?.title) continue;
        const normDomain = normalizeDomain(item.link);
        if (!normDomain || isNonCompanyDomain(normDomain) || seenDomains.has(normDomain)) continue;
        if (isListicleOrDirectoryResult(item.title, item.link)) continue;
        seenDomains.add(normDomain);

        results.push({
          companyName: String(item.title).split(/\s+[-|–—]\s+/)[0].trim() || normDomain,
          website: `https://${normDomain}`,
          industry: industry && industry !== "All" ? industry : null,
          description: item.snippet || null,
          location: null,
          city: city && city !== "All" ? city : null,
          country: "India",
          phone: null,
          email: null,
          decisionMaker: null,
          founders: [],
          sources: [
            {
              url: item.link,
              field: "companyName",
              accessedAt: retrievedAt,
              provider: "SerpAPI Google Search",
            },
          ],
          sourceUrl: item.link,
          source: "SerpAPI Google Search",
          confidenceScore: 84,
          matchReasons: ["Organic Google Search company match via SerpAPI"],
          retrievedAt,
        });
      }

      if (!mapsRes.ok && !webRes.ok) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs: Date.now() - start,
          error: `SerpAPI HTTP ${mapsRes.status || webRes.status || "error"}`,
        };
      }

      return {
        provider: this.name,
        status: "success",
        results: results.slice(0, desiredCount),
        durationMs: Date.now() - start,
        error: null,
      };
    } catch (err) {
      return {
        provider: this.name,
        status: "error",
        results: [],
        durationMs: Date.now() - start,
        error: err?.message || "SerpAPI discovery failed",
      };
    }
  }
}

export default SerpApiProvider;
