import { OpenRouter } from "@openrouter/sdk";
import { AIMessage } from "@langchain/core/messages";
import { z } from "zod";
import { getMasterModels } from "../tenantManager.js";
import {
  createGeminiChatModel,
  getGeminiChatApiKey,
  getGeminiChatModelId,
  invokeGeminiJson,
} from "./geminiChatService.js";

/**
 * Temporary provider override: when CHAT_AI_PROVIDER=gemini, route all
 * openrouterService callers to Google Gemini (gemini-3.5-flash-lite).
 */
export const isGeminiChatProviderActive = () => {
  return String(process.env.CHAT_AI_PROVIDER || "").trim().toLowerCase() === "gemini";
};

const ACTIVE_MODEL_CACHE_TTL_MS = 60 * 1000;
const DEFAULT_MAX_TOKENS = 4096;
export const TARGET_INTELLIGENCE_MODEL_ID = "nvidia/nemotron-3.5-lightning:free";

let _activeModelCache = null;
let _activeModelCacheAt = 0;

/**
 * Invalidates the cached active chat model ID (called when Super Admin updates settings).
 */
export const invalidateActiveChatModelCache = () => {
  _activeModelCache = null;
  _activeModelCacheAt = 0;
};

/**
 * Resolves the OpenRouter API key from environment variables.
 * @returns {string}
 */
export const getOpenRouterApiKey = () => {
  if (isGeminiChatProviderActive()) {
    return getGeminiChatApiKey();
  }
  return String(process.env.OPENROUTER_KEY || process.env.OPENROUTER_API_KEY || "").trim();
};

/**
 * Creates an OpenRouter SDK client instance.
 * @returns {OpenRouter}
 */
export const createOpenRouterClient = () => {
  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    throw new Error("OPENROUTER_KEY is not configured in .env");
  }
  return new OpenRouter({ apiKey });
};

/**
 * Resolves the single active chat model ID configured in Super Admin SystemSettings.
 * Never falls back to any hardcoded model.
 * @returns {Promise<string>}
 */
export const getActiveChatModelId = async () => {
  if (isGeminiChatProviderActive()) {
    return getGeminiChatModelId();
  }

  const now = Date.now();
  if (_activeModelCache && now - _activeModelCacheAt < ACTIVE_MODEL_CACHE_TTL_MS) {
    return _activeModelCache;
  }

  const { SystemSettings } = getMasterModels();
  if (!SystemSettings || typeof SystemSettings.findOne !== "function") {
    throw new Error("SystemSettings model is unavailable. Cannot resolve active chat model.");
  }

  const settings = await SystemSettings.findOne().lean();
  const activeId = String(settings?.activeChatModelId || "").trim();

  if (!activeId) {
    throw new Error(
      "No active chat model is configured in Super Admin settings. Please add and activate a model in Super Admin."
    );
  }

  const configuredModels = Array.isArray(settings?.aiModelPricing) ? settings.aiModelPricing : [];
  if (configuredModels.length > 0) {
    const matched = configuredModels.find(
      (m) => String(m?.modelId || "").trim().toLowerCase() === activeId.toLowerCase()
    );
    if (!matched || matched.isActive === false) {
      throw new Error(
        `Configured chat model "${activeId}" is inactive or missing in Super Admin settings.`
      );
    }
  }

  _activeModelCache = activeId;
  _activeModelCacheAt = now;
  return activeId;
};

/**
 * Converts LangChain messages / tuples / plain objects into OpenRouter ChatMessages.
 */
const toOpenRouterMessages = (messages) => {
  if (!Array.isArray(messages)) {
    return [{ role: "user", content: String(messages || "") }];
  }

  return messages.map((msg) => {
    if (Array.isArray(msg)) {
      const [rawRole, content] = msg;
      const role = rawRole === "human" ? "user" : rawRole === "ai" ? "assistant" : rawRole;
      return { role, content: typeof content === "string" ? content : JSON.stringify(content) };
    }

    if (typeof msg === "string") {
      return { role: "user", content: msg };
    }

    // LangChain BaseMessage instance
    const lcType = typeof msg?._getType === "function" ? msg._getType() : null;
    if (lcType) {
      const content =
        typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "");

      if (lcType === "system") return { role: "system", content };
      if (lcType === "human") return { role: "user", content };
      if (lcType === "tool") {
        return {
          role: "tool",
          toolCallId: msg.tool_call_id,
          content,
        };
      }
      if (lcType === "ai") {
        const out = { role: "assistant", content: content || null };
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
          out.toolCalls = msg.tool_calls.map((tc) => ({
            id: tc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
            type: "function",
            function: {
              name: tc.name,
              arguments:
                typeof tc.args === "string" ? tc.args : JSON.stringify(tc.args || {}),
            },
          }));
        }
        return out;
      }
    }

    // Plain { role, content, ... } object
    const role = msg?.role === "human" ? "user" : msg?.role === "ai" ? "assistant" : msg?.role || "user";
    return {
      ...msg,
      role,
      content:
        msg?.content === null
          ? null
          : typeof msg?.content === "string"
            ? msg.content
            : JSON.stringify(msg?.content ?? ""),
    };
  });
};

/**
 * Converts a Zod or JSON schema into JSON Schema object for OpenRouter tool definitions.
 */
const schemaToJsonSchema = (schema) => {
  if (!schema) return { type: "object", properties: {} };
  if (typeof schema === "object" && !schema._def && !schema._zod && schema.type) {
    return schema;
  }
  try {
    if (typeof z.toJSONSchema === "function") {
      const jsonSchema = z.toJSONSchema(schema);
      if (jsonSchema && typeof jsonSchema === "object") {
        delete jsonSchema.$schema;
        return jsonSchema;
      }
    }
  } catch (_) {}
  return { type: "object", properties: {} };
};

/**
 * Converts LangChain DynamicStructuredTool[] into OpenRouter function tool definitions.
 */
const toOpenRouterTools = (tools = []) => {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description || "",
      parameters: schemaToJsonSchema(t.schema),
    },
  }));
};

/**
 * Maps an @openrouter/sdk ChatResult into a LangChain AIMessage so existing
 * tool loops and extractTokenUsage() work seamlessly.
 */
const toLangChainAIMessage = (result) => {
  const choice = result?.choices?.[0];
  const msg = choice?.message || {};
  const rawToolCalls = msg.toolCalls || msg.tool_calls || [];

  const tool_calls = Array.isArray(rawToolCalls)
    ? rawToolCalls.map((tc) => {
        const rawArgs = tc?.function?.arguments ?? "{}";
        let parsedArgs = {};
        if (typeof rawArgs === "string") {
          try {
            parsedArgs = JSON.parse(rawArgs || "{}");
          } catch {
            parsedArgs = {};
          }
        } else if (rawArgs && typeof rawArgs === "object") {
          parsedArgs = rawArgs;
        }
        return {
          id: tc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
          name: tc?.function?.name || "",
          args: parsedArgs,
          type: "tool_call",
        };
      })
    : [];

  const usage = result?.usage || {};
  const inputTokens = Number(usage.promptTokens ?? usage.prompt_tokens ?? 0);
  const outputTokens = Number(usage.completionTokens ?? usage.completion_tokens ?? 0);
  const totalTokens = Number(usage.totalTokens ?? usage.total_tokens ?? inputTokens + outputTokens);

  return new AIMessage({
    content: msg.content ?? "",
    tool_calls,
    usage_metadata: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: totalTokens,
    },
    response_metadata: {
      model: result?.model,
      finish_reason: choice?.finishReason ?? choice?.finish_reason,
    },
  });
};

/**
 * Creates a chat model wrapper backed by @openrouter/sdk (`openrouter.chat.send`)
 * pinned to the active Super Admin model.
 * Uses a high maxTokens limit (default 4096) so responses are never cut off.
 */
export const createOpenRouterChatModel = async ({
  temperature = 0.2,
  maxTokens = DEFAULT_MAX_TOKENS,
  disableReasoning = true,
  modelIdOverride = "",
} = {}) => {
  if (isGeminiChatProviderActive()) {
    return createGeminiChatModel({ temperature, maxTokens });
  }

  const client = createOpenRouterClient();
  const modelId = String(modelIdOverride || "").trim() || await getActiveChatModelId();
  const effectiveMaxTokens = Math.max(Number(maxTokens) || DEFAULT_MAX_TOKENS, 2048);

  const sendChat = async (messages, extra = {}) => {
    const chatRequest = {
      model: modelId,
      messages: toOpenRouterMessages(messages),
      temperature,
      maxTokens: effectiveMaxTokens,
      stream: false,
      ...(disableReasoning ? { reasoning: { enabled: false } } : {}),
      ...extra,
    };

    const result = await client.chat.send({
      httpReferer: process.env.OPENROUTER_REFERER || "https://salesbuster.ai",
      appTitle: process.env.OPENROUTER_TITLE || "SalesBuster AI",
      chatRequest,
    });

    return toLangChainAIMessage(result);
  };

  const model = {
    modelId,
    invoke: async (messages) => sendChat(messages),
    bindTools: (tools) => {
      const openRouterTools = toOpenRouterTools(tools);
      return {
        modelId,
        invoke: async (messages) =>
          sendChat(
            messages,
            openRouterTools.length > 0
              ? { tools: openRouterTools, toolChoice: "auto" }
              : {}
          ),
      };
    },
  };

  return { model, modelId, client };
};

/**
 * Strips markdown code fences and parses JSON safely from an LLM text response.
 */
export const parseJsonFromModelText = (rawText) => {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("Empty response from OpenRouter model");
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
 * Invokes the active OpenRouter chat model via @openrouter/sdk and returns parsed JSON + raw AIMessage.
 * Uses tool-calling when a Zod schema is provided (compatible with :free models), with JSON-text fallback.
 */
export const invokeOpenRouterJson = async ({
  prompt,
  systemPrompt = "",
  schema = null,
  temperature = 0.1,
  maxTokens = DEFAULT_MAX_TOKENS,
  modelIdOverride = "",
}) => {
  if (isGeminiChatProviderActive()) {
    return invokeGeminiJson({
      prompt,
      systemPrompt,
      schema,
      temperature,
      maxTokens,
    });
  }

  const { client, modelId } = await createOpenRouterChatModel({
    temperature,
    maxTokens,
    modelIdOverride,
  });

  const messages = [];
  if (systemPrompt) {
    messages.push({ role: "system", content: systemPrompt });
  }
  messages.push({ role: "user", content: prompt });

  if (schema) {
    try {
      const toolResult = await client.chat.send({
        httpReferer: process.env.OPENROUTER_REFERER || "https://salesbuster.ai",
        appTitle: process.env.OPENROUTER_TITLE || "SalesBuster AI",
        chatRequest: {
          model: modelId,
          messages,
          temperature,
          maxTokens: Math.max(Number(maxTokens) || DEFAULT_MAX_TOKENS, 2048),
          reasoning: { enabled: false },
          stream: false,
          tools: [
            {
              type: "function",
              function: {
                name: "submit_structured_response",
                description: "Submit the structured JSON response matching the schema.",
                parameters: schemaToJsonSchema(schema),
              },
            },
          ],
          toolChoice: {
            type: "function",
            function: { name: "submit_structured_response" },
          },
        },
      });

      const aiMsg = toLangChainAIMessage(toolResult);
      const toolCallArgs = aiMsg.tool_calls?.[0]?.args;
      if (toolCallArgs && Object.keys(toolCallArgs).length > 0) {
        const parsed = typeof schema.parse === "function" ? schema.parse(toolCallArgs) : toolCallArgs;
        return {
          parsed,
          raw: aiMsg,
          rawText: JSON.stringify(parsed),
          modelId,
        };
      }
      if (aiMsg.content) {
        const jsonObj = parseJsonFromModelText(String(aiMsg.content));
        const parsed = typeof schema.parse === "function" ? schema.parse(jsonObj) : jsonObj;
        return { parsed, raw: aiMsg, rawText: String(aiMsg.content), modelId };
      }
    } catch (_) {
      // Fall through to plain JSON prompt
    }
  }

  const jsonMessages = [
    ...messages,
    {
      role: "system",
      content:
        "Respond ONLY with a valid JSON object matching the requested structure. Do not include markdown fences or extra text.",
    },
  ];

  const textResult = await client.chat.send({
    httpReferer: process.env.OPENROUTER_REFERER || "https://salesbuster.ai",
    appTitle: process.env.OPENROUTER_TITLE || "SalesBuster AI",
    chatRequest: {
      model: modelId,
      messages: jsonMessages,
      temperature,
      maxTokens: Math.max(Number(maxTokens) || DEFAULT_MAX_TOKENS, 2048),
      reasoning: { enabled: false },
      stream: false,
    },
  });

  const aiMsg = toLangChainAIMessage(textResult);
  const rawText = typeof aiMsg.content === "string" ? aiMsg.content : String(aiMsg.content || "");
  const jsonObj = parseJsonFromModelText(rawText);
  const parsed = schema && typeof schema.parse === "function" ? schema.parse(jsonObj) : jsonObj;

  return { parsed, raw: aiMsg, rawText, modelId };
};
