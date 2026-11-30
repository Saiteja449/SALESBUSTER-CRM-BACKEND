export const NON_COMPANY_DOMAINS = new Set([
  "facebook.com",
  "instagram.com",
  "twitter.com",
  "x.com",
  "quora.com",
  "reddit.com",
  "youtube.com",
  "linkedin.com",
  "pinterest.com",
  "tiktok.com",
  "medium.com",
  "wikipedia.org",
  "google.com",
  "yahoo.com",
  "bing.com",
  "duckduckgo.com",
  "threads.net",
  "sulekha.com",
  "justdial.com",
  "indiamart.com",
  "tradeindia.com",
  "smergers.com",
  "yellowpages.in",
  "indiaonline.in",
  "idbf.in",
  "mychitti.net",
  "petbacker.com",
  "revenuebase.ai",
  "leadiq.com",
  "apollo.io",
  "zoominfo.com",
  "lusha.com",
  "signalhire.com",
  "contactout.com",
  "rocketreach.co",
  "scribd.com",
  "salezshark.com",
  "gptengineer.app",
  "lovable.dev",
  "bytescraper.com",
  "quikr.com",
  "olx.in",
  "crunchbase.com",
  "github.com",
  "play.google.com",
  "apps.apple.com",
  "vocal.media",
  "leadstal.com",
  "intercom.io",
  "tracxn.com",
  "f6s.com",
  "aeroleads.com",
  "builtin.com",
  "builtinbengaluru.in",
  "indiabizdata.com",
  "cookleads.com",
  "b2bleadscom.com",
  "clutch.co",
  "goodfirms.co",
  "g2.com",
  "capterra.com",
  "getapp.com",
  "softwareadvice.com",
  "ambitionbox.com",
  "glassdoor.com",
  "glassdoor.co.in",
  "naukri.com",
  "indeed.com",
  "yourstory.com",
  "inc42.com",
  "entrackr.com",
  "startuptalky.com",
  "sortlist.com",
  "designrush.com",
  "softwareworld.co",
  "wellfound.com",
  "angel.co",
  "dealroom.co",
  "pitchbook.com",
  "zaubacorp.com",
  "tofler.in",
  "thecompanycheck.com",
  "owler.com",
  "trustpilot.com",
  "bark.com",
  "upcity.com",
  "themanifest.com",
  "itfirms.co",
  "topdevelopers.co",
  "appfutura.com",
  "techbehemoths.com",
  "selectedfirms.co",
  "sakshipost.com",
  "timesofindia.indiatimes.com",
  "indiatimes.com",
  "hindustantimes.com",
  "indianexpress.com",
  "ndtv.com",
  "thehindu.com",
  "livemint.com",
  "moneycontrol.com",
  "business-standard.com",
  "deccanchronicle.com",
  "telanganatoday.com",
  "forbes.com",
  "bloomberg.com",
  "reuters.com",
  "tripadvisor.com",
  "tripadvisor.in",
  "bookmyshow.com",
  "cybo.com",
  "wordpress.com",
  "blogspot.com",
  "fullhyderabad.com",
  "beststartup.in",
  "getlatka.com",
  "saasboomi.org",
  "hamariweb.com",
  "echai.ventures",
  "startupsgraph.com",
]);

export function isNonCompanyDomain(domain = "") {
  const clean = String(domain || "").toLowerCase().replace(/^www\./, "").trim();
  if (!clean) return true;
  if (NON_COMPANY_DOMAINS.has(clean)) return true;
  for (const blocked of NON_COMPANY_DOMAINS) {
    if (clean.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

export function isListicleOrDirectoryResult(title = "", url = "") {
  const t = String(title || "").trim();
  const u = String(url || "").toLowerCase();

  if (
    /^(?:the\s+\d+|top|best|list\s+of|directory\s+of|\d[\d,]*\+?\s+(?:best|top|leading|saas|it|software|fintech|pet|companies|startups|firms|agencies|providers|clinics|stores))/i.test(
      t
    ) ||
    /^\d[\d,]*\+?\s+[\w\s-]{1,40}\b(?:companies|startups|firms|agencies|businesses|clinics|theaters|theatres)\b/i.test(t)
  ) {
    return true;
  }

  if (
    /\b(?:companies\s+in|startups\s+in|firms\s+in|agencies\s+in|near\s+you\s+in|companies\s+database|b2b\s+list|to\s+know|market\s+trends|market\s+overview|market\s+20\d{2}|investment\s+trends|overview\s+in\s+20\d{2}|top\s+\d+|best\s+\d+|companies\s+list|ceos?\s+at\s+saas|founders?\s+at\s+saas)\b/i.test(
      t
    )
  ) {
    return true;
  }

  if (
    /\/(?:list|top-\d+|best-\d+|companies-in-|startups-in-|software-companies|saas-companies|directory|database|blog\/|news\/|article\/)/i.test(
      u
    )
  ) {
    return true;
  }

  return false;
}

const INDUSTRY_SYNONYMS = {
  pet: ["pet", "pets", "vet", "veterinary", "animal", "dog", "cat", "groom", "kennel", "boarding", "paws", "furry", "clinic"],
  pharma: ["pharma", "pharmaceutical", "biotech", "medicine", "drug", "healthcare", "lab", "labs", "medical"],
  saas: ["saas", "software", "tech", "cloud", "ai", "digital", "platform", "app", "systems", "solutions", "it"],
  software: ["saas", "software", "tech", "cloud", "ai", "digital", "platform", "app", "systems", "solutions", "it"],
  it: ["it", "software", "saas", "tech", "technologies", "infotech", "cloud", "systems", "solutions", "digital"],
  real: ["real estate", "realty", "property", "infra", "infrastructure", "builders", "homes", "housing", "constructions"],
};

export function matchesRequestedIndustry(candidate = {}, filters = {}) {
  const industryRaw = String(filters.industry || "").trim();
  const promptRaw = String(filters.prompt || "").trim();
  const combinedFilter = `${industryRaw} ${promptRaw}`.toLowerCase();

  // If no specific industry or prompt was provided, allow all
  if (!industryRaw || industryRaw.toLowerCase() === "all") {
    if (!promptRaw) return true;
  }

  const expandedTokens = new Set();
  for (const [key, syns] of Object.entries(INDUSTRY_SYNONYMS)) {
    if (combinedFilter.includes(key)) {
      syns.forEach((s) => expandedTokens.add(s));
    }
  }

  // Also add meaningful words from industry/prompt
  const stopWords = new Set(["find", "search", "companies", "company", "businesses", "business", "in", "with", "and", "the", "for", "from", "all", "india", "founders", "verified", "phone", "numbers", "emails"]);
  for (const w of combinedFilter.split(/[^a-z0-9]+/)) {
    if (w.length >= 3 && !stopWords.has(w) && w !== String(filters.city || "").toLowerCase()) {
      expandedTokens.add(w);
    }
  }

  if (expandedTokens.size === 0) return true;

  const haystack = `${candidate.companyName || ""} ${candidate.description || ""} ${candidate.website || ""} ${candidate.industry || ""}`.toLowerCase();
  for (const tok of expandedTokens) {
    if (haystack.includes(tok)) return true;
  }
  return false;
}
