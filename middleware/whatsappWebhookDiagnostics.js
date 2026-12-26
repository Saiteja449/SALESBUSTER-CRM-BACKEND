import crypto from "node:crypto";

export const WHATSAPP_DIAGNOSTICS_VERSION = "wa-ingress-v1";

export const whatsappWebhookDiagnostics = (req, res, next) => {
  // Deliberately omit the query string: verification URLs contain verify tokens.
  const path = String(req.originalUrl || req.url || "").split("?")[0];
  const isWebhook = /^\/api\/(?:whatsapp\/(?:cloud\/)?webhook|meta\/webhook|webhooks\/meta)(?:\/|$)/.test(path);
  if (!isWebhook) return next();
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  const details = { diagnosticsVersion: WHATSAPP_DIAGNOSTICS_VERSION, requestId, method: req.method, path };
  const verbose = process.env.WHATSAPP_VERBOSE_LOGS === "true";
  if (verbose) {
    console.log("[WhatsAppMessage]", JSON.stringify({ time: new Date().toISOString(), stage: "http_received", ...details, contentType: req.headers?.["content-type"], hasSignature: Boolean(req.headers?.["x-hub-signature-256"]) }));
  }
  res.once("finish", () => {
    if (verbose || res.statusCode >= 400) {
      const write = res.statusCode >= 500 ? console.error : res.statusCode >= 400 ? console.warn : console.log;
      write("[WhatsAppMessage]", JSON.stringify({ time: new Date().toISOString(), stage: "http_completed", ...details, statusCode: res.statusCode, durationMs: Date.now() - startedAt }));
    }
  });
  next();
};
