import { GoogleGenAI } from "@google/genai";
import { GEMINI_MODELS } from "../../configs/gemini.js";
import {
  buildLeadSystemPrompt,
  buildCustomerOpeningTrigger,
  buildPostCallCoachSystemPrompt,
  buildPostCallCoachOpeningTrigger,
} from "./salesCoachPrompts.js";
import { retrieveOrgKbContext } from "../../services/salesCoachService.js";

const COACH_LIVE_FUNCTION_DECLARATIONS = [
  {
    name: "lookup_product_knowledge",
    description:
      "Silently checks details about the company you are calling so you can ask realistic customer questions and notice wrong or vague answers. Never recite these details or speak as if you work for the company.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Specific product, service, pricing, or policy question to look up",
        },
      },
      required: ["query"],
    },
  },
];

/**
 * Resolves the live voice model strictly without fallbacks.
 * Uses process.env.AI_ASSISTANT_LIVE_MODEL if set, otherwise GEMINI_MODELS.LIVE_CAPTURE ("gemini-4-live").
 */
export const getRequiredLiveVoiceModel = () => {
  const model = (process.env.AI_ASSISTANT_LIVE_MODEL || GEMINI_MODELS.LIVE_CAPTURE || "").trim();
  if (!model) {
    throw new Error("Live voice model is not configured. Set AI_ASSISTANT_LIVE_MODEL or GEMINI_MODELS.LIVE_CAPTURE.");
  }
  return model;
};

/**
 * Manages a live bidirectional Gemini 4 Live voice coaching session
 * where the AI acts as a potential customer (Level 1 / 2 / 3) grounded in org KB.
 * No AI wallet checks or deductions. English only.
 */
export class SalesCoachLiveSessionManager {
  constructor({
    socket,
    user,
    organization,
    tenantModels,
    coachSession,
  }) {
    this.socket = socket;
    this.user = user;
    this.organization = organization;
    this.tenantModels = tenantModels;
    this.coachSession = coachSession;
    this.voiceName = coachSession?.voiceName || "Aoede";
    this.session = null;
    this.isActive = false;
    this.pendingAudioQueue = [];
    this.transcriptBuffer = [];
    this.currentUserText = "";
    this.currentAssistantText = "";
    this.startedAtMs = Date.now();
    this.isSpeakingEmitted = false;
    this.hasSentOpening = false;
  }

  async start() {
    const geminiApiKey = process.env.GEMINI_API_KEY;
    if (!geminiApiKey) {
      throw new Error("GEMINI_API_KEY is not configured on the server.");
    }

    const liveModel = getRequiredLiveVoiceModel();
    const ai = new GoogleGenAI({ apiKey: geminiApiKey });

    const kbQuery = [
      this.coachSession?.targetService,
      this.coachSession?.customScenarioBrief,
      ...(this.coachSession?.objectionFocus || []),
    ]
      .filter(Boolean)
      .join(" ") || "services pricing features";

    const kbContext = await retrieveOrgKbContext({
      organization: this.organization,
      query: kbQuery,
      limit: 5,
      tenantModels: this.tenantModels,
      materialIds: this.coachSession?.materialIds || [],
      serviceName: this.coachSession?.targetService || "",
    });

    const systemPrompt = buildLeadSystemPrompt({
      organization: this.organization,
      level: this.coachSession?.level || 1,
      persona: this.coachSession?.persona || "auto",
      targetService: this.coachSession?.targetService || "",
      objectionFocus: this.coachSession?.objectionFocus || [],
      customScenarioBrief: this.coachSession?.customScenarioBrief || "",
      callVariationIndex: this.coachSession?.callVariationIndex || 0,
      hiddenFocusAreas: this.coachSession?.hiddenFocusAreas || [],
      kbContext,
    });

    const config = {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: this.voiceName,
          },
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      tools: [{ functionDeclarations: COACH_LIVE_FUNCTION_DECLARATIONS }],
    };

    this.startedAtMs = Date.now();

    try {
      this.session = await ai.live.connect({
        model: liveModel,
        config,
        callbacks: {
          onopen: () => {
            console.log(`[SalesCoach Live] WebSocket opened for socket ${this.socket.id}`);
          },
          onmessage: async (serverMsg) => {
            try {
              await this.handleServerMessage(serverMsg);
            } catch (err) {
              console.error(`[SalesCoach Live] Error handling server message for socket ${this.socket.id}:`, err);
            }
          },
          onerror: (err) => {
            console.error(`[SalesCoach Live] Session error for socket ${this.socket.id}:`, err);
            this.socket.emit("coach_voice_error", {
              message: err?.message || "Gemini Live call error.",
            });
          },
          onclose: () => {
            this.isActive = false;
            this.socket.emit("coach_voice_status", { state: "closed" });
          },
        },
      });

      this.isActive = true;

      while (this.pendingAudioQueue.length > 0) {
        const chunk = this.pendingAudioQueue.shift();
        try {
          this.session.sendRealtimeInput({
            audio: { mimeType: "audio/pcm;rate=16000", data: chunk },
          });
        } catch (e) {}
      }

      this.socket.emit("coach_voice_ready", {
        sessionId: String(this.coachSession._id),
        model: liveModel,
      });
      this.socket.emit("coach_voice_status", {
        state: "connected",
        sessionId: String(this.coachSession._id),
        model: liveModel,
      });

      // Trigger the AI customer to open the call once (never repeat on reconnect)
      const hasExistingTurns =
        (Array.isArray(this.coachSession?.transcript) && this.coachSession.transcript.length > 0) ||
        this.transcriptBuffer.length > 0;
      if (!this.hasSentOpening && !hasExistingTurns) {
        this.hasSentOpening = true;
        const openingTrigger = buildCustomerOpeningTrigger({
          organization: this.organization,
          level: this.coachSession?.level || 1,
          persona: this.coachSession?.persona || "auto",
          targetService: this.coachSession?.targetService || "",
          customScenarioBrief: this.coachSession?.customScenarioBrief || "",
          callVariationIndex: this.coachSession?.callVariationIndex || 0,
        });
        try {
          this.session.sendClientContent({
            turns: [
              {
                role: "user",
                parts: [{ text: openingTrigger }],
              },
            ],
            turnComplete: true,
          });
        } catch (e) {
          console.warn("[SalesCoach Live] Failed to send opening trigger:", e.message);
        }
      }
    } catch (err) {
      console.error("[SalesCoach Live] Failed to connect:", err);
      this.socket.emit("coach_voice_error", {
        message: err.message || "Failed to start live coaching call.",
      });
      throw err;
    }
  }

  async handleServerMessage(serverMsg) {
    if (!serverMsg) return;

    // 1. Mid-call Knowledge Base lookup tool
    if (serverMsg.toolCall?.functionCalls?.length > 0) {
      const responses = await Promise.all(
        serverMsg.toolCall.functionCalls.map(async (fc) => {
          if (fc.name === "lookup_product_knowledge") {
            const q = String(fc.args?.query || "services pricing");
            const snippets = await retrieveOrgKbContext({
              organization: this.organization,
              query: q,
              limit: 3,
              tenantModels: this.tenantModels,
              materialIds: this.coachSession?.materialIds || [],
              serviceName: this.coachSession?.targetService || "",
            });
            return {
              id: fc.id,
              name: fc.name,
              response: { output: JSON.stringify({ excerpts: snippets }) },
            };
          }
          return {
            id: fc.id,
            name: fc.name,
            response: { output: JSON.stringify({ error: "Unknown tool" }) },
          };
        })
      );
      if (this.session && this.isActive) {
        try {
          this.session.sendToolResponse({ functionResponses: responses });
        } catch (e) {}
      }
      return;
    }

    const content = serverMsg.serverContent;
    if (!content) return;

    if (content.interrupted) {
      this.isSpeakingEmitted = false;
      this.socket.emit("coach_voice_interrupted");
      this.socket.emit("coach_voice_status", { state: "listening" });
    }

    if (content.modelTurn?.parts) {
      for (const part of content.modelTurn.parts) {
        if (part.inlineData?.data) {
          if (!this.isSpeakingEmitted) {
            this.isSpeakingEmitted = true;
            this.socket.emit("coach_voice_status", { state: "speaking" });
          }
          this.socket.emit("coach_voice_audio_out", {
            mimeType: part.inlineData.mimeType || "audio/pcm;rate=24000",
            data: part.inlineData.data,
          });
        }
        if (part.text) {
          this.currentAssistantText += (this.currentAssistantText ? " " : "") + part.text;
          this.socket.emit("coach_voice_transcript", {
            role: "assistant",
            text: part.text,
          });
        }
      }
    }

    const rawInterim = content.interimInputTranscription || serverMsg.interimInputTranscription;
    const rawFinal = content.inputTranscription || serverMsg.inputTranscription;
    const interimText = typeof rawInterim?.text === "string" ? rawInterim.text : null;
    const finalText = typeof rawFinal?.text === "string" ? rawFinal.text : null;

    if (interimText && (!rawInterim?.finished || !finalText)) {
      this.socket.emit("coach_voice_transcript_interim", { role: "user", text: interimText });
    }

    if (finalText) {
      this.currentUserText += (this.currentUserText ? " " : "") + finalText;
      this.socket.emit("coach_voice_transcript_final", { role: "user", text: finalText });
    } else if (rawInterim?.finished && interimText) {
      this.currentUserText += (this.currentUserText ? " " : "") + interimText;
      this.socket.emit("coach_voice_transcript_final", { role: "user", text: interimText });
    }

    if (content.outputTranscription?.text) {
      const sub = content.outputTranscription.text;
      this.currentAssistantText += (this.currentAssistantText ? " " : "") + sub;
      this.socket.emit("coach_voice_transcript", { role: "assistant", text: sub });
    }

    if (content.turnComplete) {
      this.flushCurrentTurnToBuffer();
      this.isSpeakingEmitted = false;
      this.socket.emit("coach_voice_turn_complete");
      this.socket.emit("coach_voice_status", { state: "listening" });
    }
  }

  flushCurrentTurnToBuffer() {
    const uText = this.currentUserText.trim().replace(/\s+/g, " ");
    const aText = this.currentAssistantText.trim().replace(/\s+/g, " ");
    if (uText) {
      this.transcriptBuffer.push({ role: "user", text: uText, timestamp: new Date() });
    }
    if (aText) {
      this.transcriptBuffer.push({ role: "assistant", text: aText, timestamp: new Date() });
    }
    this.currentUserText = "";
    this.currentAssistantText = "";
  }

  sendAudioChunk(base64Chunk) {
    if (!base64Chunk) return;
    if (!this.session || !this.isActive) {
      if (this.pendingAudioQueue.length < 100) {
        this.pendingAudioQueue.push(base64Chunk);
      }
      return;
    }
    try {
      this.session.sendRealtimeInput({
        audio: { mimeType: "audio/pcm;rate=16000", data: base64Chunk },
      });
    } catch (err) {
      console.warn("[SalesCoach Live] Audio chunk send warning:", err.message);
    }
  }

  async persistTranscript() {
    this.flushCurrentTurnToBuffer();
    const durationSeconds = Math.max(0, Math.round((Date.now() - this.startedAtMs) / 1000));
    try {
      if (this.coachSession?._id && this.tenantModels?.SalesCoachSession) {
        await this.tenantModels.SalesCoachSession.findByIdAndUpdate(this.coachSession._id, {
          $set: {
            transcript: this.transcriptBuffer,
            durationSeconds,
          },
        });
      }
    } catch (err) {
      console.warn("[SalesCoach Live] Failed to persist transcript:", err.message);
    }
    return { transcript: this.transcriptBuffer, durationSeconds };
  }

  async close() {
    this.isActive = false;
    this.pendingAudioQueue = [];
    const saved = await this.persistTranscript();
    if (this.session) {
      try {
        this.session.close();
      } catch (e) {}
      this.session = null;
    }
    this.socket.emit("coach_voice_session_ended", {
      sessionId: String(this.coachSession?._id || ""),
      durationSeconds: saved.durationSeconds,
      turnsCount: saved.transcript.length,
    });
    return saved;
  }
}

const DEBRIEF_LIVE_FUNCTION_DECLARATIONS = [
  {
    name: "lookup_product_knowledge",
    description:
      "Checks accurate details about the organization's services, pricing, features, or policies so your coaching advice and suggested better responses are factually correct.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Specific product, service, pricing, or policy question to look up",
        },
      },
      required: ["query"],
    },
  },
];

/**
 * Manages a live bidirectional Gemini Live post-call coaching helper session
 * inside the Detailed Review / Evaluation Scorecard drawer.
 * Does NOT overwrite the original call transcript or score.
 */
export class SalesCoachDebriefLiveSessionManager {
  constructor({
    socket,
    user,
    organization,
    tenantModels = null,
    coachSession,
    voiceName = "Kore",
  }) {
    this.socket = socket;
    this.user = user;
    this.organization = organization;
    this.tenantModels = tenantModels;
    this.coachSession = coachSession;
    this.voiceName = voiceName || "Kore";
    this.session = null;
    this.isActive = false;
    this.pendingAudioQueue = [];
    this.startedAtMs = Date.now();
    this.isSpeakingEmitted = false;
    this.hasSentOpening = false;
  }

  async start() {
    const geminiApiKey = process.env.GEMINI_API_KEY;
    if (!geminiApiKey) {
      throw new Error("GEMINI_API_KEY is not configured on the server.");
    }

    const liveModel = getRequiredLiveVoiceModel();
    const ai = new GoogleGenAI({ apiKey: geminiApiKey });

    const kbQuery = [
      this.coachSession?.targetService,
      ...(this.coachSession?.objectionFocus || []),
      ...(this.coachSession?.evaluation?.mistakes || []).slice(0, 2).map((m) => m.category),
    ]
      .filter(Boolean)
      .join(" ") || "services pricing features";

    const kbContext = await retrieveOrgKbContext({
      organization: this.organization,
      query: kbQuery,
      limit: 4,
      tenantModels: this.tenantModels,
      materialIds: this.coachSession?.materialIds || [],
      serviceName: this.coachSession?.targetService || "",
    });

    const systemPrompt = buildPostCallCoachSystemPrompt({
      organization: this.organization,
      session: this.coachSession,
      kbContext,
    });

    const config = {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: this.voiceName,
          },
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: {
        parts: [{ text: systemPrompt }],
      },
      tools: [{ functionDeclarations: DEBRIEF_LIVE_FUNCTION_DECLARATIONS }],
    };

    this.startedAtMs = Date.now();

    try {
      this.session = await ai.live.connect({
        model: liveModel,
        config,
        callbacks: {
          onopen: () => {
            console.log(`[SalesCoach Debrief Live] WebSocket opened for socket ${this.socket.id}`);
          },
          onmessage: async (serverMsg) => {
            try {
              await this.handleServerMessage(serverMsg);
            } catch (err) {
              console.error(`[SalesCoach Debrief Live] Error handling server message for socket ${this.socket.id}:`, err);
            }
          },
          onerror: (err) => {
            console.error(`[SalesCoach Debrief Live] Session error for socket ${this.socket.id}:`, err);
            this.socket.emit("coach_debrief_error", {
              message: err?.message || "Live Coach Helper error.",
            });
          },
          onclose: () => {
            this.isActive = false;
            this.socket.emit("coach_debrief_status", { state: "closed" });
          },
        },
      });

      this.isActive = true;

      while (this.pendingAudioQueue.length > 0) {
        const chunk = this.pendingAudioQueue.shift();
        try {
          this.session.sendRealtimeInput({
            audio: { mimeType: "audio/pcm;rate=16000", data: chunk },
          });
        } catch (e) {}
      }

      this.socket.emit("coach_debrief_ready", {
        sessionId: String(this.coachSession._id),
        model: liveModel,
      });
      this.socket.emit("coach_debrief_status", {
        state: "connected",
        sessionId: String(this.coachSession._id),
        model: liveModel,
      });

      if (!this.hasSentOpening) {
        this.hasSentOpening = true;
        const openingTrigger = buildPostCallCoachOpeningTrigger({
          session: this.coachSession,
        });
        try {
          this.session.sendClientContent({
            turns: [
              {
                role: "user",
                parts: [{ text: openingTrigger }],
              },
            ],
            turnComplete: true,
          });
        } catch (e) {
          console.warn("[SalesCoach Debrief Live] Failed to send opening trigger:", e.message);
        }
      }
    } catch (err) {
      console.error("[SalesCoach Debrief Live] Failed to connect:", err);
      this.socket.emit("coach_debrief_error", {
        message: err.message || "Failed to start Live Coach Helper.",
      });
      throw err;
    }
  }

  async handleServerMessage(serverMsg) {
    if (!serverMsg) return;

    if (serverMsg.toolCall?.functionCalls?.length > 0) {
      const responses = await Promise.all(
        serverMsg.toolCall.functionCalls.map(async (fc) => {
          if (fc.name === "lookup_product_knowledge") {
            const q = String(fc.args?.query || "services pricing");
            const snippets = await retrieveOrgKbContext({
              organization: this.organization,
              query: q,
              limit: 3,
              tenantModels: this.tenantModels,
              materialIds: this.coachSession?.materialIds || [],
              serviceName: this.coachSession?.targetService || "",
            });
            return {
              id: fc.id,
              name: fc.name,
              response: { output: JSON.stringify({ excerpts: snippets }) },
            };
          }
          return {
            id: fc.id,
            name: fc.name,
            response: { output: JSON.stringify({ error: "Unknown tool" }) },
          };
        })
      );
      if (this.session && this.isActive) {
        try {
          this.session.sendToolResponse({ functionResponses: responses });
        } catch (e) {}
      }
      return;
    }

    const content = serverMsg.serverContent;
    if (!content) return;

    if (content.interrupted) {
      this.isSpeakingEmitted = false;
      this.socket.emit("coach_debrief_interrupted");
      this.socket.emit("coach_debrief_status", { state: "listening" });
    }

    if (content.modelTurn?.parts) {
      for (const part of content.modelTurn.parts) {
        if (part.inlineData?.data) {
          if (!this.isSpeakingEmitted) {
            this.isSpeakingEmitted = true;
            this.socket.emit("coach_debrief_status", { state: "speaking" });
          }
          this.socket.emit("coach_debrief_audio_out", {
            mimeType: part.inlineData.mimeType || "audio/pcm;rate=24000",
            data: part.inlineData.data,
          });
        }
        if (part.text) {
          this.socket.emit("coach_debrief_transcript", {
            role: "assistant",
            text: part.text,
          });
        }
      }
    }

    const rawInterim = content.interimInputTranscription || serverMsg.interimInputTranscription;
    const rawFinal = content.inputTranscription || serverMsg.inputTranscription;
    const interimText = typeof rawInterim?.text === "string" ? rawInterim.text : null;
    const finalText = typeof rawFinal?.text === "string" ? rawFinal.text : null;

    if (interimText && (!rawInterim?.finished || !finalText)) {
      this.socket.emit("coach_debrief_transcript_interim", { role: "user", text: interimText });
    }

    if (finalText) {
      this.socket.emit("coach_debrief_transcript_final", { role: "user", text: finalText });
    } else if (rawInterim?.finished && interimText) {
      this.socket.emit("coach_debrief_transcript_final", { role: "user", text: interimText });
    }

    if (content.outputTranscription?.text) {
      this.socket.emit("coach_debrief_transcript", {
        role: "assistant",
        text: content.outputTranscription.text,
      });
    }

    if (content.turnComplete) {
      this.isSpeakingEmitted = false;
      this.socket.emit("coach_debrief_turn_complete");
      this.socket.emit("coach_debrief_status", { state: "listening" });
    }
  }

  sendAudioChunk(base64Chunk) {
    if (!base64Chunk) return;
    if (!this.session || !this.isActive) {
      if (this.pendingAudioQueue.length < 100) {
        this.pendingAudioQueue.push(base64Chunk);
      }
      return;
    }
    try {
      this.session.sendRealtimeInput({
        audio: { mimeType: "audio/pcm;rate=16000", data: base64Chunk },
      });
    } catch (err) {
      console.warn("[SalesCoach Debrief Live] Audio chunk send warning:", err.message);
    }
  }

  async close() {
    this.isActive = false;
    this.pendingAudioQueue = [];
    const durationSeconds = Math.max(0, Math.round((Date.now() - this.startedAtMs) / 1000));
    if (this.session) {
      try {
        this.session.close();
      } catch (e) {}
      this.session = null;
    }
    this.socket.emit("coach_debrief_session_ended", {
      sessionId: String(this.coachSession?._id || ""),
      durationSeconds,
    });
    return { durationSeconds };
  }
}
