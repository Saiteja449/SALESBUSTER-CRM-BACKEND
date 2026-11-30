const SOCIALCRAWL_BASE_URL = "https://www.socialcrawl.dev/v1";

export function extractSocialHandle(urlStr = "", platform = "instagram") {
  try {
    const u = new URL(urlStr.startsWith("http") ? urlStr : `https://${urlStr}`);
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length === 0) return "";
    if (platform === "linkedin") {
      if (!u.hostname.includes("linkedin.com")) return "";
      const kind = parts[0]?.toLowerCase();
      if ((kind === "company" || kind === "in") && parts[1]) {
        return parts[1].trim();
      }
      return "";
    }
    const raw = parts[0].replace(/^@/, "").trim();
    if (!raw || ["p", "reel", "reels", "stories", "explore", "share", "sharer"].includes(raw.toLowerCase())) {
      return "";
    }
    if (platform === "tiktok" && !u.hostname.includes("tiktok.com")) return "";
    if (platform === "instagram" && !u.hostname.includes("instagram.com")) return "";
    return raw;
  } catch {
    return "";
  }
}

async function fetchSocialCrawlJson(url) {
  const apiKey = process.env.SOCIALCRAWL_API_KEY;
  if (!apiKey || !url) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "x-api-key": apiKey,
        Accept: "application/json",
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchSocialCrawlProfile(platform, handle) {
  if (!handle) return null;
  const url = `${SOCIALCRAWL_BASE_URL}/${platform}/profile?handle=${encodeURIComponent(handle)}`;
  return fetchSocialCrawlJson(url);
}

export async function fetchSocialCrawlLinkedIn(urlStr) {
  const handle = extractSocialHandle(urlStr, "linkedin");
  if (!handle) return null;
  const isCompany = /linkedin\.com\/company\//i.test(urlStr);
  const endpoint = isCompany ? "company" : "profile";
  const url = `${SOCIALCRAWL_BASE_URL}/linkedin/${endpoint}?handle=${encodeURIComponent(handle)}`;
  return fetchSocialCrawlJson(url);
}

export async function enrichFromSocialCrawl(socialLinks = {}) {
  if (!process.env.SOCIALCRAWL_API_KEY) return null;

  const igHandle = socialLinks.instagram ? extractSocialHandle(socialLinks.instagram, "instagram") : "";
  const ttHandle = socialLinks.tiktok ? extractSocialHandle(socialLinks.tiktok, "tiktok") : "";
  const liHandle = socialLinks.linkedin ? extractSocialHandle(socialLinks.linkedin, "linkedin") : "";

  const target = igHandle
    ? { platform: "instagram", handle: igHandle }
    : ttHandle
    ? { platform: "tiktok", handle: ttHandle }
    : liHandle
    ? { platform: "linkedin", handle: liHandle }
    : null;

  if (!target) return null;

  const data =
    target.platform === "linkedin"
      ? await fetchSocialCrawlLinkedIn(socialLinks.linkedin)
      : await fetchSocialCrawlProfile(target.platform, target.handle);
  if (!data) return null;

  const profile = data.data || data.profile || data.company || data.user || data;
  const bio = String(
    profile?.biography ||
      profile?.bio ||
      profile?.signature ||
      profile?.description ||
      profile?.about ||
      profile?.tagline ||
      profile?.summary ||
      profile?.headline ||
      ""
  ).trim();
  const emailMatch = bio.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const phoneMatch = bio.match(/(?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/);

  return {
    platform: target.platform,
    handle: target.handle,
    bio,
    email: profile?.email || emailMatch?.[0] || "",
    phone: profile?.phone || phoneMatch?.[0] || "",
    followers: profile?.follower_count || profile?.followers || null,
  };
}
