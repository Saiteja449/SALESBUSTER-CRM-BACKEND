import BaseSearchProvider from "./baseProvider.js";

function parseCsvLine(line = "") {
  const fields = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

function parseCsvResults(csvText = "") {
  const lines = String(csvText).split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = parseCsvLine(lines[i]);
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = vals[idx] || "";
    });
    rows.push(obj);
  }
  return rows;
}

export class GoogleMapsScraperProvider extends BaseSearchProvider {
  constructor() {
    super("Self-Hosted Google Maps Scraper");
  }

  isConfigured() {
    return Boolean(process.env.GOOGLE_MAPS_SCRAPER_URL && process.env.GOOGLE_MAPS_SCRAPER_URL.trim());
  }

  async searchBusinesses(filters = {}) {
    const baseUrl = (process.env.GOOGLE_MAPS_SCRAPER_URL || "").trim().replace(/\/$/, "");
    if (!baseUrl) {
      return {
        provider: this.name,
        status: "unconfigured",
        results: [],
        durationMs: 0,
        error: "GOOGLE_MAPS_SCRAPER_URL not configured",
      };
    }

    const start = Date.now();
    const { prompt, industry, city, limit } = filters;
    const cleanPrompt = String(prompt || "")
      .replace(/\b(find|search|get|fetch|look for|show me|give me|list of|with|founders?|verified|phone numbers?|emails?)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();

    let keyword = cleanPrompt;
    if (!keyword) {
      const ind = industry && industry !== "All" ? industry : "businesses";
      const loc = city && city !== "All" ? city : "India";
      keyword = `${ind} in ${loc}`;
    } else if (city && city !== "All" && !keyword.toLowerCase().includes(city.toLowerCase())) {
      keyword = `${keyword} in ${city}`;
    }

    const desiredCount = limit ? Math.min(Math.max(parseInt(limit, 10) || 10, 1), 30) : 10;

    try {
      // 1. Create scrape job in gosom/google-maps-scraper REST API
      const createRes = await fetch(`${baseUrl}/api/v1/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `ti_${Date.now()}`,
          keywords: [keyword],
          lang: "en",
          depth: 1,
          email: true,
          max_time: 35,
        }),
      });

      if (!createRes.ok) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs: Date.now() - start,
          error: `Scraper API returned HTTP ${createRes.status}`,
        };
      }

      const job = await createRes.json();
      const jobId = job?.id;
      if (!jobId) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs: Date.now() - start,
          error: "Scraper API did not return a job id",
        };
      }

      // 2. Poll until job completes (max 30s)
      const deadline = Date.now() + 30000;
      let status = job.status || "pending";
      while (Date.now() < deadline && status !== "ok" && status !== "failed") {
        await new Promise((r) => setTimeout(r, 1500));
        const pollRes = await fetch(`${baseUrl}/api/v1/jobs/${jobId}`);
        if (pollRes.ok) {
          const pollData = await pollRes.json();
          status = pollData?.status || pollData?.Status || status;
        }
      }

      if (status !== "ok") {
        return {
          provider: this.name,
          status: "timeout",
          results: [],
          durationMs: Date.now() - start,
          error: `Scraper job ${jobId} did not finish in time (status: ${status})`,
        };
      }

      // 3. Download CSV results
      const dlRes = await fetch(`${baseUrl}/api/v1/jobs/${jobId}/download`);
      if (!dlRes.ok) {
        return {
          provider: this.name,
          status: "error",
          results: [],
          durationMs: Date.now() - start,
          error: `Failed to download scraper results (${dlRes.status})`,
        };
      }

      const csvText = await dlRes.text();
      const rows = parseCsvResults(csvText).slice(0, desiredCount);
      const retrievedAt = new Date().toISOString();

      const results = rows
        .filter((r) => r.title)
        .map((r) => {
          const emailList = String(r.emails || "")
            .split(/[,;\s]+/)
            .map((e) => e.trim())
            .filter((e) => e.includes("@"));
          return {
            companyName: String(r.title).trim(),
            website: r.website || "",
            industry: r.category || (industry && industry !== "All" ? industry : null),
            description: r.category ? `${r.category} (Google Maps)` : null,
            location: r.address || null,
            city: city && city !== "All" ? city : null,
            country: "India",
            phone: r.phone || null,
            email: emailList[0] || null,
            decisionMaker: null,
            founders: [],
            sources: [
              {
                url: r.link || r.website || "https://maps.google.com/",
                field: "companyName",
                accessedAt: retrievedAt,
                provider: this.name,
              },
            ],
            sourceUrl: r.link || r.website || "",
            source: this.name,
            confidenceScore: 93,
            matchReasons: ["Self-hosted Google Maps & website email extraction"],
            retrievedAt,
          };
        });

      return {
        provider: this.name,
        status: "success",
        results,
        durationMs: Date.now() - start,
        error: null,
      };
    } catch (err) {
      return {
        provider: this.name,
        status: "error",
        results: [],
        durationMs: Date.now() - start,
        error: err?.message || "Google Maps scraper failed",
      };
    }
  }
}

export default GoogleMapsScraperProvider;
