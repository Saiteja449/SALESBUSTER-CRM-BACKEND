import dns from "node:dns/promises";
import { GoogleGenerativeAI } from "@google/generative-ai";
import {
  verifyEmail,
  normalizeAndVerifyPhone,
  normalizeDomain,
  isPlaceholderEmail,
  sanitizeSocialLinks,
} from "./verificationService.js";
import rapidApiScraperProvider from "./providers/rapidApiScraperProvider.js";
import { enrichFromSocialCrawl } from "./socialCrawlService.js";

const CONFIGURED_GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";

/**
 * SSRF Protection: Check if an IP address belongs to private/internal networks
 */
export function isPrivateIp(ip) {
  if (!ip) return true;
  // IPv4 Loopback
  if (ip.startsWith("127.")) return true;
  // IPv4 Private Class A: 10.0.0.0 - 10.255.255.255
  if (ip.startsWith("10.")) return true;
  // IPv4 Private Class B: 172.16.0.0 - 172.31.255.255
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  // IPv4 Private Class C: 192.168.0.0 - 192.168.255.255
  if (ip.startsWith("192.168.")) return true;
  // IPv4 Link-local / AWS / GCP / Azure metadata endpoint: 169.254.0.0/16
  if (ip.startsWith("169.254.")) return true;
  // IPv4 Broadcast or zero
  if (ip === "0.0.0.0" || ip === "255.255.255.255") return true;
  // IPv6 Loopback or unspecified
  if (ip === "::1" || ip === "::" || ip.toLowerCase().startsWith("fe80:")) return true;
  return false;
}

/**
 * Validate URL for safe public fetching (SSRF guard)
 */
export async function validateSafeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  let parsed = null;
  try {
    let clean = rawUrl.trim();
    if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
      clean = `https://${clean}`;
    }
    parsed = new URL(clean);
  } catch {
    return null;
  }

  // Only allow http/https
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    return null;
  }

  // Resolve IP to check for private/internal addresses
  try {
    const lookup = await dns.lookup(hostname);
    if (isPrivateIp(lookup.address)) {
      return null;
    }
  } catch {
    return null;
  }

  return parsed.toString();
}

/**
 * Polite fetch for public web page with timeout and size cap
 */
async function fetchPublicPage(url, timeoutMs = 8000, maxSizeBytes = 2000000) {
  const safeUrl = await validateSafeUrl(url);
  if (!safeUrl) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(safeUrl, {
      method: "GET",
      signal: controller.signal,
      headers: {
        "User-Agent": "SalesBusterCRM-Intelligence/2.0 (Public Research Bot)",
        Accept: "text/html,application/xhtml+xml",
      },
    });

    if (!res.ok) return null;

    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      return null;
    }

    const text = await res.text();
    return text.slice(0, maxSizeBytes);
  } catch (err) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Extract public details from raw HTML content
 */
function extractFromHtml(html, baseUrl) {
  const extracted = {
    title: "",
    description: "",
    emails: new Set(),
    phones: new Set(),
    contactPageUrl: "",
    aboutPageUrl: "",
    teamPageUrl: "",
    schemaData: null,
  };

  if (!html || typeof html !== "string") return extracted;

  // Title
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleMatch) extracted.title = titleMatch[1].trim();

  // Meta description
  const metaDescMatch =
    html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']description["']/i);
  if (metaDescMatch) extracted.description = metaDescMatch[1].trim();

  // Schema.org / JSON-LD
  const jsonLdRegex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = jsonLdRegex.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      extracted.schemaData = parsed;
      if (parsed.telephone) extracted.phones.add(String(parsed.telephone));
      if (parsed.email) extracted.emails.add(String(parsed.email));
      if (parsed.name && !extracted.title) extracted.title = parsed.name;
    } catch {}
  }

  // Emails regex
  const emailRegex = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  let eMatch;
  while ((eMatch = emailRegex.exec(html)) !== null) {
    const rawEmail = eMatch[0].toLowerCase();
    if (
      !rawEmail.includes(".png") &&
      !rawEmail.includes(".jpg") &&
      !rawEmail.includes(".webp") &&
      !rawEmail.includes(".svg") &&
      !isPlaceholderEmail(rawEmail)
    ) {
      extracted.emails.add(rawEmail);
    }
  }

  // Strip script/style/svg/tags before running phone regex so CSS/JS IDs & timestamps never match as phone numbers
  const visibleText = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ");

  // Phones regex (Indian mobile 10-digit or explicit 0-prefixed STD landline with non-digit boundaries)
  const phoneRegex = /(?<!\d)(?:(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}|(?:\+91[\s-]?)?0\d{2,4}[\s-]\d{6,8})(?!\d)/g;
  let pMatch;
  while ((pMatch = phoneRegex.exec(visibleText)) !== null) {
    const digits = pMatch[0].replace(/\D/g, "");
    if (digits.includes("2147483647") || /^202\d{5}$/.test(digits)) continue;
    extracted.phones.add(pMatch[0].trim());
  }

  // Find contact / about / team / social links
  const hrefRegex = /href=["']([^"']+)["']/gi;
  let hMatch;
  while ((hMatch = hrefRegex.exec(html)) !== null) {
    const rawHref = hMatch[1];
    const href = rawHref.toLowerCase();
    if (href.startsWith("mailto:")) {
      const mail = rawHref.replace(/^mailto:/i, "").split("?")[0].trim().toLowerCase();
      if (mail.includes("@")) extracted.emails.add(mail);
    } else if (href.startsWith("tel:")) {
      const tel = rawHref.replace(/^tel:/i, "").trim();
      if (tel) extracted.phones.add(tel);
    } else if (href.includes("contact") && !extracted.contactPageUrl) {
      extracted.contactPageUrl = resolveUrl(baseUrl, rawHref);
    } else if (href.includes("about") && !extracted.aboutPageUrl) {
      extracted.aboutPageUrl = resolveUrl(baseUrl, rawHref);
    } else if (
      (href.includes("team") || href.includes("leadership") || href.includes("founder")) &&
      !extracted.teamPageUrl
    ) {
      extracted.teamPageUrl = resolveUrl(baseUrl, rawHref);
    }
  }

  return extracted;
}

function resolveUrl(base, relative) {
  try {
    return new URL(relative, base).toString();
  } catch {
    return relative;
  }
}

async function fetchRenderedMarkdown(targetUrl) {
  if (!targetUrl) return "";
  const crawl4AiUrl = (process.env.CRAWL4AI_URL || "").trim().replace(/\/$/, "");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

  try {
    if (crawl4AiUrl) {
      const res = await fetch(`${crawl4AiUrl}/crawl`, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls: [targetUrl] }),
      });
      if (res.ok) {
        const data = await res.json();
        const first = Array.isArray(data?.results) ? data.results[0] : data;
        return String(first?.markdown || first?.cleaned_html || "").slice(0, 12000);
      }
    }

    if (process.env.ENABLE_JINA_FALLBACK !== "false") {
      const res = await fetch(`https://r.jina.ai/${targetUrl}`, {
        signal: controller.signal,
        headers: { Accept: "text/plain" },
      });
      if (res.ok) {
        return (await res.text()).slice(0, 12000);
      }
    }
  } catch {
    return "";
  } finally {
    clearTimeout(timeout);
  }
  return "";
}

/**
 * Secure Website Enrichment Service
 */
export async function enrichCompanyWebsite(websiteUrl, companyName = "", apiKey = null) {
  const result = {
    websiteUrl,
    companyName,
    description: "",
    businessPhone: "",
    phoneType: "none",
    phoneVerificationStatus: "unknown",
    businessEmail: "",
    emailType: "none",
    emailVerificationStatus: "unknown",
    contactPageUrl: "",
    decisionMakers: [],
    socialLinks: {
      linkedin: "",
      twitter: "",
      facebook: "",
      instagram: "",
      whatsapp: "",
      youtube: "",
      github: "",
    },
    technologies: [],
    sources: [],
    confidenceScore: 70,
  };

  // Try RapidAPI Website Contacts Scraper first if configured
  if (rapidApiScraperProvider.isConfigured() && websiteUrl) {
    try {
      const scraped = await rapidApiScraperProvider.fetchWebsiteContacts(websiteUrl);
      if (scraped.success) {
        if (scraped.primaryPhone) {
          result.businessPhone = scraped.primaryPhone;
          result.phoneType = scraped.phoneType;
          result.phoneVerificationStatus = "Verified";
        }
        if (scraped.primaryEmail) {
          result.businessEmail = scraped.primaryEmail;
          result.emailType = scraped.emailType;
          result.emailVerificationStatus = "Verified";
        }
        if (scraped.socialLinks) {
          result.socialLinks = scraped.socialLinks;
        }
        if (scraped.technologies?.length > 0) {
          result.technologies = scraped.technologies;
        }
        if (scraped.description) {
          result.description = scraped.description;
        }
        if (scraped.sources?.length > 0) {
          result.sources.push(...scraped.sources);
        }
        result.confidenceScore = result.businessPhone && (result.socialLinks?.linkedin || result.businessEmail) ? 95 : 85;
      }
    } catch (scErr) {
      console.warn("[enrichmentService] RapidAPI enrichment warning:", scErr.message);
    }
  }

  const safeUrl = await validateSafeUrl(websiteUrl);
  if (!safeUrl) return result;

  const retrievedAt = new Date().toISOString();

  // 1. Fetch homepage
  const homeHtml = await fetchPublicPage(safeUrl);
  if (!homeHtml) return result;

  result.sources.push({ url: safeUrl, field: "homepage", accessedAt: retrievedAt });

  const homeData = extractFromHtml(homeHtml, safeUrl);
  if (homeData.title && !result.companyName) result.companyName = homeData.title;
  if (homeData.description) result.description = homeData.description;
  if (homeData.contactPageUrl) result.contactPageUrl = homeData.contactPageUrl;

  // 2. Fetch Contact, About, and Team pages concurrently if available (or probe common paths)
  const origin = new URL(safeUrl).origin;
  const subUrls = new Set();
  if (homeData.contactPageUrl) subUrls.add(homeData.contactPageUrl);
  else subUrls.add(`${origin}/contact`);
  if (homeData.aboutPageUrl) subUrls.add(homeData.aboutPageUrl);
  else subUrls.add(`${origin}/about`);
  if (homeData.teamPageUrl) subUrls.add(homeData.teamPageUrl);

  const subPages = await Promise.all(
    Array.from(subUrls)
      .slice(0, 3)
      .map(async (u) => ({ url: u, html: await fetchPublicPage(u, 5000) }))
  );

  let combinedSubHtml = "";
  for (const page of subPages) {
    if (!page.html) continue;
    combinedSubHtml += " " + page.html;
    result.sources.push({ url: page.url, field: "subpage", accessedAt: retrievedAt });
    const subData = extractFromHtml(page.html, page.url);
    subData.emails.forEach((e) => homeData.emails.add(e));
    subData.phones.forEach((p) => homeData.phones.add(p));
  }

  // Extract social links from homepage + subpages
  const allHtml = `${homeHtml} ${combinedSubHtml}`;
  const socialPatterns = [
    { key: "instagram", regex: /https?:\/\/(?:www\.)?instagram\.com\/[A-Za-z0-9._-]+/i },
    { key: "facebook", regex: /https?:\/\/(?:www\.)?facebook\.com\/[A-Za-z0-9._-]+/i },
    { key: "linkedin", regex: /https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:company|in)\/[A-Za-z0-9._-]+/i },
    { key: "twitter", regex: /https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/[A-Za-z0-9._-]+/i },
    { key: "whatsapp", regex: /https?:\/\/(?:wa\.me|api\.whatsapp\.com)\/[A-Za-z0-9?=&_-]+/i },
  ];
  for (const { key, regex } of socialPatterns) {
    if (!result.socialLinks[key]) {
      const m = allHtml.match(regex);
      if (m) result.socialLinks[key] = m[0];
    }
  }

  // 3. Process first valid email
  for (const rawEmail of homeData.emails) {
    const verified = await verifyEmail(rawEmail);
    if (verified.isValidFormat) {
      result.businessEmail = verified.email;
      result.emailType = verified.type;
      result.emailVerificationStatus = "unknown"; // Deliverability unknown without SMTP check
      result.sources.push({ url: safeUrl, field: "businessEmail", accessedAt: retrievedAt });
      break;
    }
  }

  // 4. Process first valid phone
  for (const rawPhone of homeData.phones) {
    const verified = normalizeAndVerifyPhone(rawPhone);
    if (verified.isValidFormat) {
      result.businessPhone = verified.normalized;
      result.phoneType = verified.phoneType;
      result.phoneVerificationStatus = "unknown"; // Deliverability unknown without live line verification
      result.sources.push({ url: safeUrl, field: "businessPhone", accessedAt: retrievedAt });
      break;
    }
  }

  // 5. Extract executive leadership / founders (Gemini if apiKey present, plus deterministic regex fallback)
  const cleanText = allHtml
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 18000);

  if (apiKey && cleanText.length > 50) {
    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({
        model: CONFIGURED_GEMINI_MODEL,
        generationConfig: { responseMimeType: "application/json" },
      });

      const prompt = `Analyze this public website content for company "${companyName || "Company"}":
Content excerpt:
"${cleanText}"

Extract:
1. Short clear business description (1-2 sentences).
2. Key founders, CEOs, or directors explicitly mentioned in the text.
DO NOT fabricate people. If none are found, return empty founders array.
DO NOT include social media links or employee counts.

Return JSON:
{
  "description": "...",
  "founders": [
    {
      "name": "...",
      "title": "Founder / CEO / Director",
      "email": "",
      "phone": ""
    }
  ]
}`;

      const res = await model.generateContent(prompt);
      const text = res?.response?.text();
      if (text) {
        const parsed = JSON.parse(text);
        if (parsed.description && !result.description) {
          result.description = parsed.description;
        }
        if (Array.isArray(parsed.founders) && parsed.founders.length > 0) {
          result.decisionMakers = parsed.founders.map((f) => ({
            ...f,
            verificationStatus: "unknown",
          }));
        }
      }
    } catch (err) {
      console.warn(`[enrichmentService] Gemini extraction error:`, err.message);
    }
  }

  // Deterministic regex fallback for founders / lead veterinarians when Gemini is unavailable or returned 0
  if (result.decisionMakers.length === 0 && cleanText.length > 50) {
    const founderRegex =
      /\b(?:Founder(?:\s*&\s*CEO)?|Co-?Founder|Managing\s+Director|Chief\s+Executive\s+Officer|CEO|Lead\s+Veterinarian)\s*[:\-–]?\s*((?:Dr\.\s+)?[A-Z][a-z]+(?:\s+[A-Z][a-z.]+){1,2})\b/g;
    const seenNames = new Set();
    let fMatch;
    while ((fMatch = founderRegex.exec(cleanText)) !== null && result.decisionMakers.length < 3) {
      const name = fMatch[1].trim();
      const lower = name.toLowerCase();
      if (
        name.length >= 5 &&
        !seenNames.has(lower) &&
        !/^(the|and|for|with|our|about|contact|home|services|clinic|hospital|pet|care)$/i.test(lower)
      ) {
        seenNames.add(lower);
        result.decisionMakers.push({
          name,
          title: fMatch[0].split(/[:\-–]/)[0].trim() || "Founder",
          designation: "Founder",
          email: "",
          phone: "",
          verificationStatus: "unknown",
        });
      }
    }
  }

  // SocialCrawl enrichment fallback when Instagram/TikTok handle is found and contact/description is incomplete
  if ((!result.businessPhone || !result.businessEmail || !result.description) && (result.socialLinks?.instagram || result.socialLinks?.tiktok)) {
    const socialInfo = await enrichFromSocialCrawl(result.socialLinks).catch(() => null);
    if (socialInfo) {
      if (!result.businessPhone && socialInfo.phone) {
        result.businessPhone = socialInfo.phone;
        result.phoneType = "mobile";
        result.phoneVerificationStatus = "unknown";
      }
      if (!result.businessEmail && socialInfo.email) {
        result.businessEmail = socialInfo.email;
        result.emailType = "business";
        result.emailVerificationStatus = "unknown";
      }
      if (!result.description && socialInfo.bio) {
        result.description = socialInfo.bio;
      }
      result.sources.push({
        url: result.socialLinks[socialInfo.platform] || `https://${socialInfo.platform}.com/${socialInfo.handle}`,
        field: "socialProfile",
        accessedAt: new Date().toISOString(),
        provider: "SocialCrawl",
      });
    }
  }

  // JS-rendered SPA fallback (Crawl4AI self-hosted or Jina Reader) when direct HTML found no phone/email
  if (websiteUrl && (!result.businessPhone || !result.businessEmail)) {
    const renderedText = await fetchRenderedMarkdown(websiteUrl);
    if (renderedText) {
      const renderedMeta = extractContactInfoFromHtml(renderedText, websiteUrl);
      if (!result.businessEmail && renderedMeta.emails.size > 0) {
        const valid = Array.from(renderedMeta.emails).find(
          (e) => !e.includes("example.com") && !e.includes("sentry.io") && !e.startsWith("your@")
        );
        if (valid) {
          result.businessEmail = valid;
          result.emailType = "business";
        }
      }
      if (!result.businessPhone && renderedMeta.phones.size > 0) {
        result.businessPhone = Array.from(renderedMeta.phones)[0];
        result.phoneType = "mobile";
      }
      if (!cleanText && renderedText.length > 50) {
        cleanText = renderedText.slice(0, 10000);
      }
    }
  }

  // LinkedIn enrichment (RapidAPI primary, SocialCrawl fallback) when a LinkedIn URL is discovered
  if (result.socialLinks?.linkedin && (!result.description || !result.businessPhone)) {
    const liData = rapidApiScraperProvider.isConfigured()
      ? await rapidApiScraperProvider.fetchLinkedInData(result.socialLinks.linkedin).catch(() => null)
      : null;

    if (liData) {
      if (!result.description && (liData.description || liData.tagline || liData.summary || liData.headline)) {
        result.description = String(liData.description || liData.tagline || liData.summary || liData.headline).trim();
      }
      if (!result.businessPhone && liData.phone?.number) {
        result.businessPhone = String(liData.phone.number).trim();
        result.phoneType = "business";
        result.phoneVerificationStatus = "unknown";
      }
      result.sources.push({
        url: result.socialLinks.linkedin,
        field: "linkedinProfile",
        accessedAt: new Date().toISOString(),
        provider: "RapidAPI LinkedIn Data API",
      });
    } else {
      const scLi = await enrichFromSocialCrawl({ linkedin: result.socialLinks.linkedin }).catch(() => null);
      if (scLi) {
        if (!result.description && scLi.bio) {
          result.description = scLi.bio;
        }
        if (!result.businessPhone && scLi.phone) {
          result.businessPhone = scLi.phone;
          result.phoneType = "business";
          result.phoneVerificationStatus = "unknown";
        }
        if (!result.businessEmail && scLi.email) {
          result.businessEmail = scLi.email;
          result.emailVerificationStatus = "unknown";
        }
        result.sources.push({
          url: result.socialLinks.linkedin,
          field: "linkedinProfile",
          accessedAt: new Date().toISOString(),
          provider: "SocialCrawl LinkedIn",
        });
      }
    }
  }

  if (isPlaceholderEmail(result.businessEmail)) {
    result.businessEmail = "";
    result.emailType = "none";
    result.emailVerificationStatus = "unknown";
  }
  result.socialLinks = sanitizeSocialLinks(result.socialLinks);
  result.confidenceScore = result.businessPhone || result.businessEmail ? 85 : 70;
  return result;
}

export default {
  isPrivateIp,
  validateSafeUrl,
  enrichCompanyWebsite,
};
