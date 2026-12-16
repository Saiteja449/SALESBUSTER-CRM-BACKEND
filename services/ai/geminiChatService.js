import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
} from "@langchain/core/messages";

const DEFAULT_GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_MAX_TOKENS = 4096;

/**
 * Resolves the Gemini API key from environment variables.
 * @returns {string}
 */
export const getGeminiChatApiKey = () => {
  return String(process.env.GEMINI_API_KEY || "").trim();
};

/**
 * Resolves the Gemini chat model ID from environment variables.
 * Defaults to "gemini-3.5-flash-lite".
 * @returns {string}
 */
export const getGeminiChatModelId = () => {
  return (
    String(
      process.env.GEMINI_CHAT_MODEL ||
        process.env.GEMINI_MODEL ||
        DEFAULT_GEMINI_CHAT_MODEL
    ).trim() || DEFAULT_GEMINI_CHAT_MODEL
  );
};

/**
 * Normalizes LangChain messages, [role, content] tuples, or { role, content } objects
 * into LangChain message instances accepted by ChatGoogleGenerativeAI.
 */
const normalizeMessages = (messages) => {
  if (!Array.isArray(messages)) {
    return [new HumanMessage(String(messages || ""))];
  }

  return messages.map((msg) => {
    if (msg && typeof msg._getType === "function") {
      return msg;
    }

    if (Array.isArray(msg)) {
      const [rawRole, content] = msg;
      const text = typeof content === "string" ? content : JSON.stringify(content);
      const role = String(rawRole || "user").toLowerCase();
      if (role === "system") return new SystemMessage(text);
      if (role === "assistant" || role === "ai" || role === "model") return new AIMessage(text);
      return new HumanMessage(text);
    }

    if (typeof msg === "string") {
      return new HumanMessage(msg);
    }

    const role = String(msg?.role || "user").toLowerCase();
    const text =
      typeof msg?.content === "string" ? msg.content : JSON.stringify(msg?.content ?? "");
    if (role === "system") return new SystemMessage(text);
    if (role === "assistant" || role === "ai" || role === "model") return new AIMessage(text);
    return new HumanMessage(text);
  });
};

/**
 * Extracts plain text from a LangChain AIMessage content payload.
 */
const extractTextContent = (content) => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("");
  }
  return String(content || "");
};

/**
 * Strips markdown code fences and parses JSON safely from an LLM text response.
 */
const parseJsonFromText = (rawText) => {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("Empty response from Gemini model");
  }
  let clean = rawText.trim();
  if (clean.includes("```json")) {
    clean = clean.split("```json")[1].split("```")[0].trim();
  } else if (clean.includes("```")) {
    clean = clean.split("```")[1].split("```")[0].trim();
  }
  return JSON.parse(clean);
};

/**
 * Creates a LangChain-compatible chat model backed by Google Gemini
 * (`@langchain/google-genai`) matching the openrouterService wrapper interface.
 */
export const createGeminiChatModel = async ({
  temperature = 0.2,
  maxTokens = DEFAULT_MAX_TOKENS,
} = {}) => {
  const apiKey = getGeminiChatApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured in .env");
  }

  const modelId = getGeminiChatModelId();
  const effectiveMaxTokens = Math.max(Number(maxTokens) || DEFAULT_MAX_TOKENS, 2048);

  const lcModel = new ChatGoogleGenerativeAI({
    apiKey,
    model: modelId,
    temperature,
    maxOutputTokens: effectiveMaxTokens,
  });

  const model = {
    modelId,
    invoke: async (messages) => lcModel.invoke(normalizeMessages(messages)),
    bindTools: (tools) => {
      const bound = Array.isArray(tools) && tools.length > 0 ? lcModel.bindTools(tools) : lcModel;
      return {
        modelId,
        invoke: async (messages) => bound.invoke(normalizeMessages(messages)),
      };
    },
  };

  return { model, modelId, client: lcModel };
};

/**
 * Invokes Gemini and returns parsed JSON + raw AIMessage.
 * Uses structured output when a Zod schema is provided, with JSON-text fallback.
 */
export const invokeGeminiJson = async ({
  prompt,
  systemPrompt = "",
  schema = null,
  temperature = 0.1,
  maxTokens = DEFAULT_MAX_TOKENS,
}) => {
  const { model, modelId, client: lcModel } = await createGeminiChatModel({
    temperature,
    maxTokens,
  });

  const baseMessages = [];
  if (systemPrompt) {
    baseMessages.push(new SystemMessage(systemPrompt));
  }
  baseMessages.push(new HumanMessage(String(prompt || "")));

  if (schema) {
    try {
      const structured = lcModel.withStructuredOutput(schema, { includeRaw: true });
      const res = await structured.invoke(baseMessages);
      if (res?.parsed) {
        const parsed = typeof schema.parse === "function" ? schema.parse(res.parsed) : res.parsed;
        return {
          parsed,
          raw: res.raw,
          rawText: JSON.stringify(parsed),
          modelId,
        };
      }
    } catch (_) {
      // Fall through to plain JSON prompt
    }
  }

  const jsonMessages = [
    ...baseMessages,
    new SystemMessage(
      "Respond ONLY with a valid JSON object matching the requested structure. Do not include markdown fences or extra text."
    ),
  ];

  const aiMsg = await model.invoke(jsonMessages);
  const rawText = extractTextContent(aiMsg?.content);
  const jsonObj = parseJsonFromText(rawText);
  const parsed = schema && typeof schema.parse === "function" ? schema.parse(jsonObj) : jsonObj;

  return { parsed, raw: aiMsg, rawText, modelId };
};
