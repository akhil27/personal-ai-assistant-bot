import { google } from "googleapis";
import { stateGet, stateSet } from "@/lib/state";
import { serviceAccountCredentials } from "@/lib/config";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/userinfo.email",
];

export const CHAT_BOT_SCOPES = [
  "https://www.googleapis.com/auth/chat.bot",
  "https://www.googleapis.com/auth/chat.messages.readonly",
  "https://www.googleapis.com/auth/chat.messages.reactions.create",
  "https://www.googleapis.com/auth/chat.messages.reactions",
  "https://www.googleapis.com/auth/chat.spaces.create",
];

const REFRESH_TOKEN_KEY = "oauth:google_refresh_token";

export async function getStoredRefreshToken(): Promise<string | null> {
  if (process.env.GOOGLE_REFRESH_TOKEN) return process.env.GOOGLE_REFRESH_TOKEN;
  try {
    return (await stateGet<string>(REFRESH_TOKEN_KEY)) ?? null;
  } catch {
    return null;
  }
}

export async function storeRefreshToken(token: string): Promise<void> {
  await stateSet(REFRESH_TOKEN_KEY, token);
}

export function createOAuthClient(redirectUri: string) {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    redirectUri,
  );
}

export function getGmailAuthUrl(redirectUri: string, state: string): string {
  const client = createOAuthClient(redirectUri);
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: GMAIL_SCOPES,
    state,
  });
}

export async function getGmailClient() {
  const refreshToken = await getStoredRefreshToken();
  if (!refreshToken) {
    throw new Error(
      "Gmail is not connected. Open /api/auth/google to authorize Gmail, or set GOOGLE_REFRESH_TOKEN.",
    );
  }
  const auth = createOAuthClient("http://localhost:3000/api/auth/google/callback");
  auth.setCredentials({ refresh_token: refreshToken });
  return google.gmail({ version: "v1", auth });
}

export function getChatAuth() {
  const credentials = serviceAccountCredentials();
  if (!credentials) {
    throw new Error("GOOGLE_CHAT_CREDENTIALS is not configured.");
  }
  return new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: CHAT_BOT_SCOPES,
  });
}

export function getChatClient() {
  return google.chat({ version: "v1", auth: getChatAuth() });
}

const OWNER_SPACE_KEY = "assistant:owner_space";

/**
 * Chat SDK channel/thread ids look like "gchat:spaces/AAAA" (or include a
 * thread suffix), while the Google Chat API expects "spaces/AAAA".
 */
export function normalizeSpaceName(value: string): string {
  const trimmed = value.trim();
  const index = trimmed.indexOf("spaces/");
  if (index >= 0) return trimmed.slice(index);
  return trimmed.startsWith("gchat:") ? trimmed.slice("gchat:".length) : trimmed;
}

export async function rememberOwnerSpace(spaceName: string): Promise<void> {
  const normalized = normalizeSpaceName(spaceName);
  if (!normalized) return;
  try {
    await stateSet(OWNER_SPACE_KEY, normalized);
  } catch {
    // non-fatal
  }
}

export async function hasStoredOwnerSpace(): Promise<boolean> {
  try {
    const stored = await stateGet<string>(OWNER_SPACE_KEY);
    return Boolean(stored && normalizeSpaceName(stored).startsWith("spaces/"));
  } catch {
    return false;
  }
}

export async function getOwnerSpace(): Promise<string | null> {
  try {
    const stored = await stateGet<string>(OWNER_SPACE_KEY);
    const normalized = stored ? normalizeSpaceName(stored) : "";
    if (normalized.startsWith("spaces/")) {
      if (normalized !== stored) await rememberOwnerSpace(normalized);
      return normalized;
    }
  } catch {
    // fall through to lookup
  }
  // Fall back to finding an existing direct-message space for this Chat app.
  try {
    const chat = getChatClient();
    const res = await chat.spaces.list({ pageSize: 50 });
    const dm = (res.data.spaces ?? []).find(
      (space) => space.spaceType === "DIRECT_MESSAGE" || space.type === "DM",
    );
    if (dm?.name) {
      await rememberOwnerSpace(dm.name);
      return dm.name;
    }
  } catch {
    // ignore lookup errors
  }
  return null;
}

export const MAX_CHAT_MESSAGE_CHARS = 3900;

export function chunkMessage(text: string, maxChars = MAX_CHAT_MESSAGE_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    let cut = remaining.lastIndexOf("\n\n", maxChars);
    if (cut < maxChars * 0.5) cut = remaining.lastIndexOf("\n", maxChars);
    if (cut < maxChars * 0.5) cut = remaining.lastIndexOf(" ", maxChars);
    if (cut <= 0) cut = maxChars;
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

/** Send a proactive Google Chat message to the owner's DM space. */
export async function sendChatMessage(text: string, spaceName?: string): Promise<boolean> {
  const rawTarget = spaceName ?? (await getOwnerSpace());
  const target = rawTarget ? normalizeSpaceName(rawTarget) : null;
  if (!target || !target.startsWith("spaces/")) return false;
  const chat = getChatClient();
  for (const chunk of chunkMessage(text)) {
    await chat.spaces.messages.create({
      parent: target,
      requestBody: { text: chunk },
    });
  }
  return true;
}
