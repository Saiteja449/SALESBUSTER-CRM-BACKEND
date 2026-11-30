import BaseSearchProvider from "./baseProvider.js";

const GOOGLE_PLACES_TEXT_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";

export class GooglePlacesProvider extends BaseSearchProvider {
  constructor() {
    super("Google Places API");
  }

  isConfigured() {
    return Boolean(process.env.GOOGLE_PLACES_API_KEY && process.env.GOOGLE_PLACES_API_KEY.trim());
  }

  async searchBusinesses(filters = {}) {
    const apiKey = (process.env.GOOGLE_PLACES_API_KEY || "").trim();
    if (!apiKey) {
      return {
        provider: this.name,
        status: "unconfigured",
        results: [],
        durationMs: 0,
        error: "GOOGLE_PLACES_API_KEY not configured",
      };
    }

    const start = Date.now();
    const { prompt, industry, city, limit } = filters;

    const cleanPrompt = String(prompt || "")
      .replace(/\b(find|search|get|fetch|look for|show me|give me|list of|with|founders?|verified|phone numbers?|emails?)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();

    let textQuery = cleanPrompt;
    if (!textQuery) {
      const ind = industry && industry !== "All" ? industry : "businesses";
      const loc = city && city !== "All" ? city : "India";
      textQuery = `${ind} in ${loc}`;
    } else if (city && city !== "All" && !textQuery.toLowerCase().includes(city.toLowerCase())) {
      textQuery = `${textQuery} in ${city}`;
    }

    const maxResultCount = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 20) : 10;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 9000);

    try {
      const res = await fetch(GOOGLE_PLACES_TEXT_SEARCH_URL, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": [
            "places.id",
            "places.displayName",
            "places.formattedAddress",
            "places.nationalPhoneNumber",
            "places.internationalPhoneNumber",
            "places.websiteUri",
            "places.googleMapsUri",
            "places.primaryTypeDisplayName",
            "places.businessStatus",
          ].join(","),
        },
        body: JSON.stringify({
          textQuery,
          maxResultCount,
        }),
      });

      const durationMs = Date.now() - start;
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs,
          error: `Google Places API (${res.status}): ${errText.slice(0, 150)}`,
        };
      }

      const data = await res.json();
      const places = Array.isArray(data?.places) ? data.places : [];
      const retrievedAt = new Date().toISOString();

      const results = places
        .filter((p) => p?.displayName?.text && p.businessStatus !== "CLOSED_PERMANENTLY")
        .map((p) => ({
          companyName: String(p.displayName.text).trim(),
          website: p.websiteUri || "",
          industry: p.primaryTypeDisplayName?.text || (industry && industry !== "All" ? industry : null),
          description: p.primaryTypeDisplayName?.text ? `${p.primaryTypeDisplayName.text} (Verified Google Business)` : null,
          location: p.formattedAddress || null,
          city: city && city !== "All" ? city : null,
          country: "India",
          phone: p.internationalPhoneNumber || p.nationalPhoneNumber || null,
          email: null,
          decisionMaker: null,
          founders: [],
          sources: [
            {
              url: p.googleMapsUri || p.websiteUri || "https://maps.google.com/",
              field: "companyName",
              accessedAt: retrievedAt,
              provider: this.name,
            },
          ],
          sourceUrl: p.googleMapsUri || p.websiteUri || "",
          source: this.name,
          confidenceScore: 92,
          matchReasons: ["Verified business listing from Google Places API"],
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
        error: err?.message || "Google Places lookup failed",
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

export default GooglePlacesProvider;
