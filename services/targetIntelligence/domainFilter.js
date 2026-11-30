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
    /^(?:top|best|list\s+of|directory\s+of|\d[\d,]*\+?\s+(?:best|top|leading|saas|it|software|fintech|pet|companies|startups|firms|agencies|providers|clinics|stores))/i.test(
      t
    )
  ) {
    return true;
  }

  if (
    /\b(?:companies\s+in|startups\s+in|firms\s+in|agencies\s+in|companies\s+database|b2b\s+list|to\s+know|market\s+trends|top\s+\d+|best\s+\d+|companies\s+list)\b/i.test(
      t
    )
  ) {
    return true;
  }

  if (
    /\/(?:list|top-\d+|best-\d+|companies-in-|startups-in-|software-companies|saas-companies|directory|database|blog\/)/i.test(
      u
    )
  ) {
    return true;
  }

  return false;
}
