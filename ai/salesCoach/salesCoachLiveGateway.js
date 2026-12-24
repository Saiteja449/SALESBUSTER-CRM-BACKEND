import { GoogleGenAI } from "@google/genai";
import { GEMINI_MODELS } from "../../configs/gemini.js";
import {
  buildLeadSystemPrompt,
  buildCustomerOpeningTrigger,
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
            await this.handleServerMessage(serverMsg);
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
