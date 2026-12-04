import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";

dotenv.config();

/**
 * Resolves the platform Gemini API key from environment variables.
 * @returns {string} Gemini API key
 */
export const getGeminiApiKey = () => {
  return process.env.GEMINI_API_KEY || "";
};

/**
 * Creates an instance of GoogleGenAI SDK with the platform key.
 * @returns {GoogleGenAI}
 */
export const createGeminiClient = () => {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      "Gemini API key is not configured. Please set GEMINI_API_KEY in environment."
    );
  }
  return new GoogleGenAI({ apiKey });
};

/**
 * Configured Gemini Model IDs
 */
export const GEMINI_MODELS = {
  LIVE_CAPTURE: "gemini-3.8-live",
  LIVE_TRANSCRIBE: "gemini-3.5-transcribe-live",
};

