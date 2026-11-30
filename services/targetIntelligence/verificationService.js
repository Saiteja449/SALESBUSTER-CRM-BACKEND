import dns from "node:dns/promises";

const ROLE_BASED_PREFIXES = new Set([
  "info",
  "sales",
  "contact",
  "support",
  "help",
  "admin",
  "hello",
  "enquiry",
  "office",
  "service",
  "billing",
  "careers",
  "jobs",
  "hr",
  "team",
  "mail",
]);

/**
 * Clean and normalize a domain from URL or email
 */
export function normalizeDomain(urlOrDomain) {
  if (!urlOrDomain || typeof urlOrDomain !== "string") return "";
  try {
    let clean = urlOrDomain.trim().toLowerCase();
    if (!clean.startsWith("http://") && !clean.startsWith("https://")) {
      clean = `http://${clean}`;
    }
    const parsed = new URL(clean);
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return urlOrDomain
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0]
      .split("@")
      .pop()
      .trim();
  }
}

const PLACEHOLDER_EMAIL_RE =
  /^(?:you|your|yours|example|test|name|user|admin|info|dummy|sample|placeholder|john\.doe|jane\.doe|noreply|no-reply|donotreply)@(?:email|example|domain|company|test|dummy|fake|website|yourdomain|yourcompany)\./i;

export function isPlaceholderEmail(email = "") {
  const trimmed = String(email || "").trim().toLowerCase();
  if (!trimmed || !trimmed.includes("@")) return true;
  if (/^(none|na|null|undefined|test@|dummy@|sample@|placeholder@|john\.doe@|you@company\.com)/.test(trimmed)) {
    return true;
  }
  if (/@(example\.com|test\.com|dummy\.com|fake\.com|company\.com|domain\.com|email\.com|sentry\.io|wixpress\.com)$/.test(trimmed)) {
    return true;
  }
  return PLACEHOLDER_EMAIL_RE.test(trimmed);
}

export function sanitizeSocialLinks(links = {}) {
  const clean = {
    linkedin: "",
    twitter: "",
    facebook: "",
    instagram: "",
    whatsapp: "",
    youtube: "",
    github: "",
  };
  if (!links || typeof links !== "object") return clean;

  const badPathRe = /\/(?:sharer(?:\.php)?|share|intent|tr|plugins|hashtag|explore|p|reel|reels|stories|whatsapp)(?:\/|\?|$)/i;

  for (const [key, rawVal] of Object.entries(links)) {
    if (!Object.prototype.hasOwnProperty.call(clean, key)) continue;
    const raw = String(rawVal || "").trim();
    if (!raw) continue;
    try {
      const u = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
      const host = u.hostname.toLowerCase();
      const pathAndQuery = `${u.pathname}${u.search}`.toLowerCase();

      if (key === "linkedin" && !host.includes("linkedin.com")) continue;
      if (key === "twitter" && !host.includes("twitter.com") && !host.includes("x.com")) continue;
      if (key === "facebook" && !host.includes("facebook.com") && !host.includes("fb.com")) continue;
      if (key === "instagram" && !host.includes("instagram.com")) continue;
      if (key === "youtube" && !host.includes("youtube.com") && !host.includes("youtu.be")) continue;
      if (key === "github" && !host.includes("github.com")) continue;

      if (key === "whatsapp") {
        if (!host.includes("whatsapp.com") && !host.includes("wa.me")) continue;
        const phoneParam = u.searchParams.get("phone") || "";
        const waDigits = (host.includes("wa.me") ? u.pathname : phoneParam).replace(/\D/g, "");
        if (waDigits.length < 8) continue;
      } else if (badPathRe.test(pathAndQuery)) {
        continue;
      }

      clean[key] = u.toString();
    } catch {
      continue;
    }
  }
  return clean;
}

/**
 * Verify and inspect an email address
 */
export async function verifyEmail(email, skipDns = false) {
  if (!email || typeof email !== "string") {
    return {
      email: "",
      isValidFormat: false,
      isRoleBased: false,
      mxValid: false,
      status: "Not Found",
      type: "none",
    };
  }

  const trimmed = email.trim().toLowerCase();

  // Basic RFC / syntax check
  const emailRegex = /^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$/;
  if (!emailRegex.test(trimmed)) {
    return {
      email: trimmed,
      isValidFormat: false,
      isRoleBased: false,
      mxValid: false,
      status: "Invalid",
      type: "none",
    };
  }

  // Filter out placeholder / dummy emails
  if (isPlaceholderEmail(trimmed)) {
    return {
      email: "",
      isValidFormat: false,
      isRoleBased: false,
      mxValid: false,
      status: "Invalid",
      type: "none",
    };
  }

  const [localPart, domain] = trimmed.split("@");
  const isRoleBased = ROLE_BASED_PREFIXES.has(localPart.toLowerCase());

  let mxValid = false;
  if (!skipDns && domain) {
    try {
      const records = await dns.resolveMx(domain);
      mxValid = Array.isArray(records) && records.length > 0;
    } catch (dnsErr) {
      // DNS resolution failed or no MX
      mxValid = false;
    }
  }

  let status = "unknown";
  if (!skipDns && !mxValid) {
    status = "Invalid";
  }

  return {
    email: trimmed,
    isValidFormat: true,
    isRoleBased,
    mxValid,
    status, // Ownership/deliverability is unknown without live SMTP verification
    type: isRoleBased ? "role_based" : "direct",
  };
}

/**
 * Normalize and verify an Indian or international phone number
 */
export function normalizeAndVerifyPhone(phone, defaultCountryCode = "+91") {
  if (!phone || typeof phone !== "string") {
    return {
      phone: "",
      normalized: "",
      isValidFormat: false,
      phoneType: "none",
      status: "Not Found",
    };
  }

  const trimmed = phone.trim();
  const digits = trimmed.replace(/\D/g, "");

  // Ignore too short or dummy patterns
  if (digits.length < 8) {
    return {
      phone: "",
      normalized: "",
      isValidFormat: false,
      phoneType: "none",
      status: "Invalid",
    };
  }

  if (/00000|11111|22222|33333|44444|55555|66666|77777|88888|99999|123456/.test(digits)) {
    return {
      phone: "",
      normalized: "",
      isValidFormat: false,
      phoneType: "none",
      status: "Invalid",
    };
  }

  let normalized = trimmed;
  let phoneType = "corporate";

  // Check Indian format
  if (digits.length === 10) {
    // 10-digit mobile or landline
    const firstDigit = digits[0];
    if (["6", "7", "8", "9"].includes(firstDigit)) {
      phoneType = "mobile";
      normalized = `${defaultCountryCode} ${digits.slice(0, 5)} ${digits.slice(5)}`;
    } else {
      phoneType = "landline";
      normalized = `${defaultCountryCode} ${digits.slice(0, 3)} ${digits.slice(3)}`;
    }
  } else if (digits.length === 12 && digits.startsWith("91")) {
    const raw10 = digits.slice(2);
    if (["6", "7", "8", "9"].includes(raw10[0])) {
      phoneType = "mobile";
    } else {
      phoneType = "landline";
    }
    normalized = `+91 ${raw10.slice(0, 5)} ${raw10.slice(5)}`;
  } else if (digits.length === 11 && digits.startsWith("0")) {
    const raw10 = digits.slice(1);
    if (["6", "7", "8", "9"].includes(raw10[0])) {
      phoneType = "mobile";
    } else {
      phoneType = "landline";
    }
    normalized = `${defaultCountryCode} ${raw10.slice(0, 5)} ${raw10.slice(5)}`;
  } else if (trimmed.startsWith("+")) {
    normalized = trimmed;
    phoneType = "corporate";
  }

  return {
    phone: trimmed,
    normalized,
    isValidFormat: true,
    phoneType,
    status: "unknown", // Format valid, but ownership/line verification is unknown
  };
}

