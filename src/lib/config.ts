export const config = {
  botUserName: process.env.BOT_USERNAME ?? "EmailAssistant",
  ownerEmail: (process.env.OWNER_EMAIL ?? "akhilindraganti27@gmail.com").toLowerCase(),
  ownerName: process.env.OWNER_NAME ?? "Akhil",
  ownerTimezone: process.env.OWNER_TIMEZONE ?? "America/Chicago",
  autoDraft: process.env.AUTO_DRAFT !== "false",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.8-flash",
  geminiFallbackModels: (
    process.env.GEMINI_FALLBACK_MODELS ??
    "gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite"
  )
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean),
};

export interface AppsScriptBridgeConfig {
  url: string;
  secret: string;
}

/**
 * Shared secret bridge to the owner's Google Apps Script web app, which proxies
 * Gmail, Google Calendar and Google Drive on the owner's behalf. Both the legacy
 * GMAIL_* and the generic GOOGLE_* variable names are accepted.
 */
export function appsScriptBridgeConfig(): AppsScriptBridgeConfig | null {
  const url = process.env.GOOGLE_APPS_SCRIPT_URL || process.env.GMAIL_APPS_SCRIPT_URL;
  const secret =
    process.env.GOOGLE_APPS_SCRIPT_SECRET || process.env.GMAIL_APPS_SCRIPT_SECRET;
  if (!url || !secret) return null;
  return { url, secret };
}

export function isAppsScriptBridgeConfigured(): boolean {
  return Boolean(appsScriptBridgeConfig());
}

export function appUrl(): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}

export function isChatConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CHAT_CREDENTIALS);
}

export function isGmailConfigured(): boolean {
  if (isAppsScriptBridgeConfigured()) return true;
  return Boolean(
    process.env.GOOGLE_CLIENT_ID &&
      process.env.GOOGLE_CLIENT_SECRET &&
      process.env.GOOGLE_REFRESH_TOKEN,
  );
}

export function isCalendarConfigured(): boolean {
  return isAppsScriptBridgeConfigured();
}

export function isDriveConfigured(): boolean {
  return isAppsScriptBridgeConfigured();
}

export function isAiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

export function serviceAccountCredentials():
  | { client_email: string; private_key: string; project_id?: string }
  | null {
  const raw = process.env.GOOGLE_CHAT_CREDENTIALS;
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    try {
      // Vercel env values sometimes contain escaped newlines.
      return JSON.parse(raw.replace(/\\n/g, "\n"));
    } catch {
      return null;
    }
  }
}
