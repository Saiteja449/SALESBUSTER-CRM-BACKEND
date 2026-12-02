import { createGeminiClient, getGeminiApiKey } from "../../configs/gemini.js";

const MODEL_FALLBACKS = [
  process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.5-flash",
].filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i);

async function downloadRecordingAsBase64(recordingUrl, telephonyConfig = null) {
  if (!recordingUrl) throw new Error("Recording URL is missing.");

  const headers = { Accept: "audio/*,*/*" };
  if (/exotel\.com/i.test(recordingUrl)) {
    const key = telephonyConfig?.exotelApiKey || process.env.EXOTEL_API_KEY || "";
    const token = telephonyConfig?.exotelApiToken || process.env.EXOTEL_API_TOKEN || "";
    if (key && token) {
      headers.Authorization = `Basic ${Buffer.from(`${key}:${token}`).toString("base64")}`;
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);

  try {
    const res = await fetch(recordingUrl, { headers, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Failed to fetch recording (HTTP ${res.status})`);
    }
    const contentType = res.headers.get("content-type") || "audio/mpeg";
    const mimeType = contentType.split(";")[0].trim() || "audio/mpeg";
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength > 15 * 1024 * 1024) {
      throw new Error("Recording exceeds 15MB inline analysis limit.");
    }
    return {
      base64: Buffer.from(arrayBuf).toString("base64"),
      mimeType,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function parseAiAnalysisJson(rawText = "") {
  const cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const parsed = JSON.parse(cleaned);

  const sentimentRaw = String(parsed.sentiment || "neutral").toLowerCase().trim();
  const sentiment = ["positive", "neutral", "negative"].includes(sentimentRaw)
    ? sentimentRaw
    : "neutral";

  const scoreNum = Number(parsed.performanceScore);
  const performanceScore = Number.isFinite(scoreNum)
    ? Math.min(100, Math.max(0, Math.round(scoreNum)))
    : 70;

  return {
    summary: String(parsed.summary || "").trim(),
    sentiment,
    objections: Array.isArray(parsed.objections)
      ? parsed.objections.map((o) => String(o).trim()).filter(Boolean).slice(0, 6)
      : [],
    performanceScore,
    coachingTips: Array.isArray(parsed.coachingTips)
      ? parsed.coachingTips.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
      : [],
    analyzedAt: new Date(),
  };
}

export async function analyzeCallRecording({
  callRecord,
  organization = null,
  telephonyConfig = null,
  CallRecordModel = null,
}) {
  if (!callRecord?.recordingUrl) {
    throw new Error("No recording URL available for this call.");
  }
  if (!getGeminiApiKey(organization)) {
    throw new Error("Gemini API key is not configured.");
  }

  const { base64, mimeType } = await downloadRecordingAsBase64(
    callRecord.recordingUrl,
    telephonyConfig
  );

  const ai = createGeminiClient(organization);
  const prompt = [
    "Analyze this B2B sales/support phone call recording.",
    "Return ONLY valid JSON with these exact keys:",
    '- "summary": concise 2-3 sentence summary of what was discussed and outcome',
    '- "sentiment": one of "positive", "neutral", "negative" (customer sentiment)',
    '- "objections": array of short strings listing customer objections or concerns (empty array if none)',
    '- "performanceScore": integer 0-100 rating the executive on clarity, discovery, objection handling, and next steps',
    '- "coachingTips": array of 1-2 short actionable coaching tips for the executive',
  ].join("\n");

  let response = null;
  let lastErr = null;
  for (const modelName of MODEL_FALLBACKS) {
    try {
      response = await ai.models.generateContent({
        model: modelName,
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              { inlineData: { data: base64, mimeType } },
            ],
          },
        ],
        config: {
          responseMimeType: "application/json",
        },
      });
      break;
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || "");
      if (!/503|429|404|UNAVAILABLE|high demand|overloaded|not found/i.test(msg)) {
        throw err;
      }
      console.warn(`[TelephonyAI] Model ${modelName} unavailable, trying fallback:`, msg.slice(0, 120));
    }
  }
  if (!response) {
    throw lastErr || new Error("All Gemini models are currently unavailable.");
  }

  const text =
    typeof response?.text === "function"
      ? response.text()
      : response?.text || response?.candidates?.[0]?.content?.parts?.[0]?.text || "";

  const aiAnalysis = parseAiAnalysisJson(text);

  if (CallRecordModel && callRecord._id) {
    await CallRecordModel.updateOne(
      { _id: callRecord._id },
      { $set: { aiAnalysis } }
    );
  }

  return aiAnalysis;
}

export default { analyzeCallRecording, parseAiAnalysisJson };
