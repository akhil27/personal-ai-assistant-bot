import type { gmail_v1 } from "googleapis";
import { appsScriptBridgeConfig, isAppsScriptBridgeConfigured } from "@/lib/config";
import { getGmailClient } from "@/lib/google";
import type {
  DraftResult,
  EmailMessage,
  MailboxStats,
  MailSummary,
} from "@/lib/types";

export const RECENT_INBOX_QUERY =
  "is:unread in:inbox -category:promotions -category:social -category:forums";

export function isGmailProxyConfigured(): boolean {
  return isAppsScriptBridgeConfigured();
}

/**
 * Calls the authenticated Google Apps Script Google bridge (apps-script/Code.gs).
 * Apps Script web apps answer POSTs with a 302 to a one-time echo URL, which
 * must be fetched with GET; the POST body is deliberately not re-sent.
 */
export async function appsScriptRequest<T>(
  action: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const bridge = appsScriptBridgeConfig();
  if (!bridge) throw new Error("Google Apps Script bridge is not configured");
  const res = await fetch(bridge.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ secret: bridge.secret, action, ...payload }),
    redirect: "manual",
    signal: AbortSignal.timeout(60_000),
  });
  let finalRes = res;
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) {
      throw new Error(`Google bridge redirect (${res.status}) had no location`);
    }
    finalRes = await fetch(location, {
      method: "GET",
      signal: AbortSignal.timeout(60_000),
    });
  }
  if (!finalRes.ok) {
    throw new Error(`Google bridge request failed with HTTP ${finalRes.status}`);
  }
  const data = (await finalRes.json()) as T & { error?: unknown };
  if (data && typeof data === "object" && data.error) {
    throw new Error(`Google bridge error: ${String(data.error)}`);
  }
  return data;
}

async function listMessageRefs(
  query: string,
  maxResults: number,
): Promise<Array<{ id: string; threadId?: string }>> {
  if (isGmailProxyConfigured()) {
    const data = await appsScriptRequest<{
      messages?: Array<{ id?: string; threadId?: string }>;
    }>("listMessages", { q: query, maxResults });
    return (data.messages ?? []).filter(
      (m): m is { id: string; threadId?: string } => Boolean(m.id),
    );
  }
  const gmail = await getGmailClient();
  const list = await gmail.users.messages.list({
    userId: "me",
    q: query,
    maxResults,
  });
  return (list.data.messages ?? []).filter(
    (m): m is { id: string; threadId?: string } => Boolean(m.id),
  );
}

async function getMessageFull(id: string): Promise<gmail_v1.Schema$Message | null> {
  try {
    if (isGmailProxyConfigured()) {
      const data = await appsScriptRequest<gmail_v1.Schema$Message>("getMessage", {
        id,
        format: "full",
      });
      return data.id ? data : null;
    }
    const gmail = await getGmailClient();
    const res = await gmail.users.messages.get({ userId: "me", id, format: "full" });
    return res.data.id ? res.data : null;
  } catch (error) {
    console.error(`Failed to fetch Gmail message ${id}:`, error);
    return null;
  }
}

async function getThreadMinimal(
  id: string,
): Promise<gmail_v1.Schema$Thread | null> {
  try {
    if (isGmailProxyConfigured()) {
      return await appsScriptRequest<gmail_v1.Schema$Thread>("getThread", {
        id,
        format: "minimal",
      });
    }
    const gmail = await getGmailClient();
    const res = await gmail.users.threads.get({ userId: "me", id, format: "minimal" });
    return res.data;
  } catch {
    return null;
  }
}

async function createDraftResource(message: {
  raw?: string;
  threadId?: string;
}): Promise<gmail_v1.Schema$Draft> {
  if (isGmailProxyConfigured()) {
    return appsScriptRequest<gmail_v1.Schema$Draft>("createDraft", message);
  }
  const gmail = await getGmailClient();
  const res = await gmail.users.drafts.create({
    userId: "me",
    requestBody: { message },
  });
  return res.data;
}

function headerMap(
  headers: gmail_v1.Schema$MessagePartHeader[] | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const h of headers ?? []) {
    if (h.name) map[h.name.toLowerCase()] = h.value ?? "";
  }
  return map;
}

// Minimal RFC 2047 decoder for common UTF-8 encoded headers.
function decodeHeader(value: string): string {
  return value
    .replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_m, enc: string, data: string) => {
      try {
        if (enc.toUpperCase() === "B") {
          return Buffer.from(data, "base64").toString("utf8");
        }
        return data
          .replace(/_/g, " ")
          .replace(/=([0-9A-F]{2})/gi, (_x, hex: string) =>
            String.fromCharCode(parseInt(hex, 16)),
          );
      } catch {
        return data;
      }
    })
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function decodePart(data: string | undefined | null): string {
  if (!data) return "";
  return Buffer.from(data, "base64url").toString("utf8");
}

function extractBody(payload: gmail_v1.Schema$MessagePart | undefined): string {
  if (!payload) return "";
  const mime = (payload.mimeType ?? "").toLowerCase();
  if (mime === "text/plain" && payload.body?.data) return decodePart(payload.body.data);
  if (mime === "text/html" && payload.body?.data) {
    return stripHtml(decodePart(payload.body.data));
  }
  if (payload.parts?.length) {
    // Prefer text/plain, then text/html, then recurse.
    const plain = payload.parts.find((p) => (p.mimeType ?? "").toLowerCase() === "text/plain");
    if (plain?.body?.data) return decodePart(plain.body.data);
    for (const part of payload.parts) {
      const text = extractBody(part);
      if (text) return text;
    }
  }
  return "";
}

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseEmailAddress(from: string): string {
  const angle = from.match(/<([^>\s]+@[^>\s]+)>/);
  if (angle) return angle[1].toLowerCase();
  const plain = from.match(/[^\s<>"]+@[^\s<>"]+/);
  return plain ? plain[0].toLowerCase() : from.trim().toLowerCase();
}

export function parseGmailMessage(message: gmail_v1.Schema$Message): EmailMessage {
  const headers = headerMap(message.payload?.headers);
  const from = decodeHeader(headers.from ?? "");
  const body = normalizeWhitespace(extractBody(message.payload));
  return {
    id: message.id ?? "",
    threadId: message.threadId ?? "",
    from: from || "Unknown sender",
    fromEmail: parseEmailAddress(from),
    to: decodeHeader(headers.to ?? ""),
    subject: decodeHeader(headers.subject ?? "(no subject)"),
    snippet: decodeHeader(message.snippet ?? ""),
    bodyText: body.slice(0, 8000),
    date: headers.date ?? "",
    unread: Boolean(message.labelIds?.includes("UNREAD")),
    labels: message.labelIds ?? [],
    messageIdHeader: headers["message-id"],
    references: headers.references,
  };
}

export function gmailMessageLink(id: string): string {
  return `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}`;
}

/** Parses a Gmail message fetched with `format: "metadata"` into a list row. */
export function parseGmailSummary(
  message: gmail_v1.Schema$Message,
): MailSummary {
  const headers = headerMap(message.payload?.headers);
  const from = decodeHeader(headers.from ?? "");
  const internalDate = message.internalDate
    ? new Date(Number(message.internalDate)).toUTCString()
    : "";
  const date = decodeHeader(headers.date ?? "") || internalDate;
  const labels = message.labelIds ?? [];
  const id = message.id ?? "";
  return {
    id,
    threadId: message.threadId ?? "",
    from: from || "Unknown sender",
    fromEmail: parseEmailAddress(from),
    to: decodeHeader(headers.to ?? ""),
    subject: decodeHeader(headers.subject ?? "(no subject)"),
    snippet: decodeHeader(message.snippet ?? ""),
    date,
    unread: Boolean(labels.includes("UNREAD")),
    labels,
    link: labels.includes("DRAFT") ? draftLink(id) : gmailMessageLink(id),
  };
}

/**
 * Lists lightweight message headers for any Gmail query (inbox, sent, drafts,
 * or search), newest first. Works with the entire mailbox, not just unread.
 */
export async function listMailboxMessages(
  query: string,
  maxResults = 25,
): Promise<MailSummary[]> {
  if (isGmailProxyConfigured()) {
    const data = await appsScriptRequest<{
      messages?: gmail_v1.Schema$Message[];
    }>("listMailbox", { q: query, maxResults });
    return (data.messages ?? [])
      .filter((m) => Boolean(m.id))
      .map(parseGmailSummary);
  }
  const gmail = await getGmailClient();
  const list = await gmail.users.messages.list({
    userId: "me",
    q: query,
    maxResults,
  });
  const ids = (list.data.messages ?? [])
    .map((m) => m.id)
    .filter((id): id is string => Boolean(id));
  const summaries: MailSummary[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const batch = await Promise.all(
      ids.slice(i, i + 5).map(async (id) => {
        try {
          const res = await gmail.users.messages.get({
            userId: "me",
            id,
            format: "metadata",
            metadataHeaders: ["From", "To", "Subject", "Date"],
          });
          return res.data.id ? parseGmailSummary(res.data) : null;
        } catch {
          return null;
        }
      }),
    );
    for (const summary of batch) if (summary) summaries.push(summary);
  }
  return summaries;
}

export async function getMailboxStats(): Promise<MailboxStats> {
  if (isGmailProxyConfigured()) {
    const stats = await appsScriptRequest<Partial<MailboxStats>>("mailboxStats", {});
    return {
      inbox: {
        total: stats.inbox?.total ?? 0,
        unread: stats.inbox?.unread ?? 0,
      },
      sent: { total: stats.sent?.total ?? 0 },
      drafts: { total: stats.drafts?.total ?? 0 },
    };
  }
  const gmail = await getGmailClient();
  const [inbox, sent, drafts] = await Promise.all([
    gmail.users.labels.get({ userId: "me", id: "INBOX" }),
    gmail.users.labels.get({ userId: "me", id: "SENT" }),
    gmail.users.labels.get({ userId: "me", id: "DRAFT" }),
  ]);
  return {
    inbox: {
      total: inbox.data.messagesTotal ?? 0,
      unread: inbox.data.messagesUnread ?? 0,
    },
    sent: { total: sent.data.messagesTotal ?? 0 },
    drafts: { total: drafts.data.messagesTotal ?? 0 },
  };
}

/** Fetches full messages in bulk (used for style learning from sent mail). */
export async function getMessagesFull(
  ids: string[],
): Promise<EmailMessage[]> {
  if (!ids.length) return [];
  if (isGmailProxyConfigured()) {
    const emails: EmailMessage[] = [];
    for (let i = 0; i < ids.length; i += 20) {
      const data = await appsScriptRequest<{
        messages?: gmail_v1.Schema$Message[];
      }>("getMessages", { ids: ids.slice(i, i + 20), format: "full" });
      for (const message of data.messages ?? []) {
        if (message.id) emails.push(parseGmailMessage(message));
      }
    }
    return emails;
  }
  const gmail = await getGmailClient();
  const emails: EmailMessage[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const batch = await Promise.all(
      ids.slice(i, i + 5).map(async (id) => {
        try {
          const res = await gmail.users.messages.get({
            userId: "me",
            id,
            format: "full",
          });
          return res.data.id ? parseGmailMessage(res.data) : null;
        } catch {
          return null;
        }
      }),
    );
    for (const email of batch) if (email) emails.push(email);
  }
  return emails;
}

/** Recent human-written sent emails, used to learn the owner's writing voice. */
export async function getSentEmailsForStyle(
  maxResults = 25,
): Promise<EmailMessage[]> {
  const summaries = await listMailboxMessages("in:sent -in:chats", maxResults);
  const emails = await getMessagesFull(summaries.map((m) => m.id));
  return emails.filter((email) => email.bodyText.trim().length >= 20);
}

export async function listEmails(
  query: string,
  maxResults = 15,
): Promise<EmailMessage[]> {
  const messages = await listMessageRefs(query, maxResults);
  const ids = messages.map((m) => m.id);
  if (!ids.length) return [];

  const emails: EmailMessage[] = [];
  // Fetch a few at a time to keep API bursts modest.
  for (let i = 0; i < ids.length; i += 5) {
    const batch = await Promise.all(
      ids.slice(i, i + 5).map(async (id) => {
        const message = await getMessageFull(id);
        return message ? parseGmailMessage(message) : null;
      }),
    );
    for (const email of batch) if (email) emails.push(email);
  }
  return emails;
}

export function unreadInboxQuery(days = 2): string {
  return `${RECENT_INBOX_QUERY} newer_than:${days}d`;
}

export async function getUnreadInbox(options?: {
  days?: number;
  maxResults?: number;
}): Promise<EmailMessage[]> {
  return listEmails(unreadInboxQuery(options?.days ?? 2), options?.maxResults ?? 15);
}

export async function searchEmailsForReply(
  query: string,
  maxResults = 5,
): Promise<EmailMessage[]> {
  return listEmails(`(${query}) -in:spam -in:trash`, maxResults);
}

export async function getRecentEmailsForLookup(maxResults = 40): Promise<EmailMessage[]> {
  const messages = await listMessageRefs("in:inbox newer_than:14d", maxResults);
  const ids = messages.map((m) => m.id);
  const emails: EmailMessage[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const batch = await Promise.all(
      ids.slice(i, i + 5).map(async (id) => {
        const message = await getMessageFull(id);
        return message ? parseGmailMessage(message) : null;
      }),
    );
    for (const email of batch) if (email) emails.push(email);
  }
  return emails;
}

function encodeWord(text: string): string {
  // Keep headers ASCII-safe; encode non-ASCII subjects with RFC 2047.
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

function base64Lines(text: string): string {
  return Buffer.from(text, "utf8")
    .toString("base64")
    .replace(/(.{76})/g, "$1\r\n");
}

function buildRawMessage(options: {
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}): string {
  const lines = [
    `To: ${options.to}`,
    `Subject: ${encodeWord(options.subject)}`,
  ];
  if (options.inReplyTo) lines.push(`In-Reply-To: ${options.inReplyTo}`);
  if (options.references) lines.push(`References: ${options.references}`);
  lines.push(
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    base64Lines(options.body.trim()),
  );
  return Buffer.from(lines.join("\r\n"), "utf8").toString("base64url");
}

function draftLink(messageId: string): string {
  return `https://mail.google.com/mail/u/0/#drafts?compose=${encodeURIComponent(messageId)}`;
}

export async function threadHasDraft(threadId: string): Promise<boolean> {
  if (!threadId) return false;
  const thread = await getThreadMinimal(threadId);
  return (thread?.messages ?? []).some((m) => m.labelIds?.includes("DRAFT"));
}

export async function createDraftReply(
  email: EmailMessage,
  body: string,
): Promise<DraftResult> {
  const subject = /^re:/i.test(email.subject) ? email.subject : `Re: ${email.subject}`;
  const references = [email.references, email.messageIdHeader]
    .filter(Boolean)
    .join(" ")
    .trim();
  const raw = buildRawMessage({
    to: email.from,
    subject,
    body,
    inReplyTo: email.messageIdHeader,
    references: references || undefined,
  });
  const draft = await createDraftResource({ raw, threadId: email.threadId });
  const messageId = draft.message?.id ?? draft.id ?? "";
  return {
    draftId: draft.id ?? "",
    messageId,
    threadId: email.threadId,
    sourceEmailId: email.id,
    to: email.from,
    subject,
    link: draftLink(messageId),
    preview: body.trim().slice(0, 500),
  };
}

export async function createNewDraft(options: {
  to: string;
  subject: string;
  body: string;
}): Promise<DraftResult> {
  const raw = buildRawMessage(options);
  const draft = await createDraftResource({ raw });
  const messageId = draft.message?.id ?? draft.id ?? "";
  return {
    draftId: draft.id ?? "",
    messageId,
    to: options.to,
    subject: options.subject,
    link: draftLink(messageId),
    preview: options.body.trim().slice(0, 500),
  };
}
