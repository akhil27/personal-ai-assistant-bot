import {
  analyzeEmails,
  assistantReply,
  composeEmailDraft,
  draftReplyForEmail,
} from "@/lib/ai";
import {
  config,
  isAiConfigured,
  isCalendarConfigured,
  isChatConfigured,
  isDriveConfigured,
  isGmailConfigured,
} from "@/lib/config";
import {
  formatAgenda,
  formatBriefing,
  formatDraftConfirmation,
  formatEventWhen,
  formatImportantAlert,
  helpText,
  parseCommand,
  senderLabel,
  statusText,
} from "@/lib/format";
import {
  createDraftReply,
  createNewDraft,
  getRecentEmailsForLookup,
  getUnreadInbox,
  threadHasDraft,
} from "@/lib/gmail";
import {
  getStoredRefreshToken,
  hasStoredOwnerSpace,
  rememberOwnerSpace,
  sendChatMessage,
} from "@/lib/google";
import { stateGet, stateSet } from "@/lib/state";
import type {
  BriefingResult,
  CalendarEvent,
  DraftResult,
  EmailAnalysis,
  EmailMessage,
  InboxAnalysis,
  WorkspaceSnapshot,
} from "@/lib/types";
import {
  eventKey,
  getWorkspaceSnapshot,
  isWorkspaceConfigured,
  listUpcomingEvents,
} from "@/lib/workspace";

const SEEN_KEY = "assistant:seen_important";
const SEEN_EVENTS_KEY = "assistant:seen_important_events";
const LAST_BRIEF_KEY = "assistant:last_briefing";
const DRAFTED_PREFIX = "assistant:drafted:";
const SEEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SEEN_EVENTS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_AUTO_DRAFTS = 5;

function workspaceContextText(workspace: WorkspaceSnapshot): string | undefined {
  const parts: string[] = [];
  if (workspace.calendar.length) {
    parts.push(
      "Upcoming calendar events:\n" +
        workspace.calendar
          .slice(0, 10)
          .map(
            (event) =>
              `- ${formatEventWhen(event)}: ${event.title}${
                event.location ? ` (${event.location})` : ""
              }`,
          )
          .join("\n"),
    );
  }
  if (workspace.drive.length) {
    parts.push(
      "Recently changed Google Drive files:\n" +
        workspace.drive
          .slice(0, 10)
          .map(
            (file) =>
              `- ${file.name} (modified ${file.modifiedTime}${file.owner ? `, owner ${file.owner}` : ""})`,
          )
          .join("\n"),
    );
  }
  return parts.length ? parts.join("\n\n") : undefined;
}

async function loadSeenEventKeys(): Promise<string[]> {
  try {
    const keys = await stateGet<string[]>(SEEN_EVENTS_KEY);
    return Array.isArray(keys) ? keys : [];
  } catch {
    return [];
  }
}

async function markSeenEvents(keys: string[]): Promise<void> {
  if (!keys.length) return;
  try {
    const existing = await loadSeenEventKeys();
    const merged = [...new Set([...existing, ...keys])].slice(-300);
    await stateSet(SEEN_EVENTS_KEY, merged, SEEN_EVENTS_TTL_MS);
  } catch (error) {
    console.error("Failed to persist seen calendar event keys:", error);
  }
}

async function getUpcomingEventsSafe(hours: number): Promise<CalendarEvent[]> {
  if (!isWorkspaceConfigured()) return [];
  try {
    return await listUpcomingEvents({ hours, maxResults: 10 });
  } catch (error) {
    console.error("Failed to fetch upcoming calendar events:", error);
    return [];
  }
}

async function loadSeenIds(): Promise<string[]> {
  try {
    const ids = await stateGet<string[]>(SEEN_KEY);
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

async function markSeen(ids: string[]): Promise<void> {
  if (!ids.length) return;
  try {
    const existing = await loadSeenIds();
    const merged = [...new Set([...existing, ...ids])].slice(-300);
    await stateSet(SEEN_KEY, merged, SEEN_TTL_MS);
  } catch (error) {
    console.error("Failed to persist seen email ids:", error);
  }
}

async function autoDraftReplies(
  emails: EmailMessage[],
  analyses: EmailAnalysis[],
): Promise<DraftResult[]> {
  if (!config.autoDraft) return [];
  const emailById = new Map(emails.map((e) => [e.id, e]));
  const candidates = analyses
    .filter((a) => a.needsReply && a.suggestedReply?.trim())
    .filter((a) => a.important || a.priority >= 3)
    .slice(0, MAX_AUTO_DRAFTS);

  const drafts: DraftResult[] = [];
  for (const analysis of candidates) {
    const email = emailById.get(analysis.id);
    if (!email) continue;
    const key = `${DRAFTED_PREFIX}${email.id}`;
    try {
      const already = await stateGet<unknown>(key);
      if (already) continue;
      if (await threadHasDraft(email.threadId)) {
        await stateSet(key, { skipped: "thread already has a draft" }, SEEN_TTL_MS);
        continue;
      }
      const draft = await createDraftReply(email, analysis.suggestedReply);
      await stateSet(
        key,
        { draftId: draft.draftId, at: new Date().toISOString() },
        SEEN_TTL_MS,
      );
      drafts.push(draft);
    } catch (error) {
      console.error(`Auto-draft failed for email ${email.id}:`, error);
    }
  }
  return drafts;
}

export async function runBriefing(): Promise<BriefingResult> {
  const [emails, workspace] = await Promise.all([
    getUnreadInbox({ days: 2, maxResults: 15 }),
    getWorkspaceSnapshot({ calendarHours: 48, driveHours: 24 }),
  ]);
  const analysis: InboxAnalysis = await analyzeEmails(
    emails,
    workspaceContextText(workspace),
  );
  const drafts = await autoDraftReplies(emails, analysis.emails);
  const text = formatBriefing({
    overview: analysis.overview,
    emails,
    analyses: analysis.emails,
    drafts,
    usedAi: analysis.usedAi,
    workspace,
  });
  await markSeen(analysis.emails.filter((a) => a.important).map((a) => a.id));
  await markSeenEvents(workspace.calendar.map(eventKey));
  try {
    await stateSet(LAST_BRIEF_KEY, {
      at: new Date().toISOString(),
      emails: emails.length,
      important: analysis.emails.filter((a) => a.important).length,
      drafts: drafts.length,
      events: workspace.calendar.length,
      driveFiles: workspace.drive.length,
    });
  } catch {
    // non-fatal
  }
  return {
    text,
    emails,
    analyses: analysis.emails,
    drafts,
    usedAi: analysis.usedAi,
    workspace,
  };
}

export interface ImportantScanResult {
  text: string;
  emails: EmailMessage[];
  analyses: EmailAnalysis[];
  drafts: DraftResult[];
  usedAi: boolean;
}

export async function runImportantScan(options?: {
  onlyNew?: boolean;
}): Promise<ImportantScanResult> {
  const onlyNew = options?.onlyNew ?? true;
  const [emails, events] = await Promise.all([
    getUnreadInbox({ days: 2, maxResults: 20 }),
    getUpcomingEventsSafe(24),
  ]);
  const analysis = await analyzeEmails(emails);
  const important = analysis.emails.filter((a) => a.important);
  const seen = new Set(onlyNew ? await loadSeenIds() : []);
  const selected = onlyNew ? important.filter((a) => !seen.has(a.id)) : important;
  const seenEvents = new Set(onlyNew ? await loadSeenEventKeys() : []);
  const selectedEvents = onlyNew
    ? events.filter((event) => !seenEvents.has(eventKey(event)))
    : events;

  if (!selected.length && !selectedEvents.length) {
    if (onlyNew) {
      return { text: "", emails, analyses: selected, drafts: [], usedAi: analysis.usedAi };
    }
    return {
      text: "No important unread emails or upcoming events right now ✅",
      emails,
      analyses: [],
      drafts: [],
      usedAi: analysis.usedAi,
    };
  }

  const drafts = await autoDraftReplies(emails, selected);
  const text = formatImportantAlert(
    emails,
    selected,
    drafts,
    onlyNew
      ? `New since your last check · ${new Date().toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          timeZone: "America/New_York",
        })}`
      : undefined,
    selectedEvents,
  );
  await markSeen(important.map((a) => a.id));
  await markSeenEvents(selectedEvents.map(eventKey));
  return { text, emails, analyses: selected, drafts, usedAi: analysis.usedAi };
}

async function resolveEmailForReply(target: string): Promise<EmailMessage> {
  const recent = await getRecentEmailsForLookup(40);
  if (!recent.length) {
    throw new Error("I couldn't find any emails in your inbox from the last two weeks.");
  }
  const normalized = target.trim().toLowerCase();
  if (/^(latest|last|most recent|newest)( email)?$/.test(normalized)) {
    return recent[0];
  }
  const emailMatch = normalized.match(/[^\s<>"]+@[^\s<>"]+\.[^\s<>"]+/);
  if (emailMatch) {
    const address = emailMatch[0].replace(/[.,;:]+$/, "");
    const found = recent.find((e) => e.fromEmail === address);
    if (found) return found;
    throw new Error(
      `I couldn't find a recent email from ${address}. To start a new email instead, say: draft an email to ${address} about <topic>.`,
    );
  }
  const found = recent.find(
    (e) =>
      e.from.toLowerCase().includes(normalized) ||
      senderLabel(e.from).toLowerCase().includes(normalized) ||
      e.subject.toLowerCase().includes(normalized),
  );
  if (found) return found;
  const senders = [...new Set(recent.slice(0, 5).map((e) => senderLabel(e.from)))].join(", ");
  throw new Error(
    `I couldn't find a recent email matching "${target}". Recent senders include: ${senders}. Try "draft a reply to latest".`,
  );
}

async function runDraftReply(target: string, instruction?: string): Promise<string> {
  const email = await resolveEmailForReply(target);
  const { body } = await draftReplyForEmail(email, instruction);
  const draft = await createDraftReply(email, body);
  return formatDraftConfirmation(draft);
}

async function runDraftNew(to: string, instruction: string): Promise<string> {
  const composed = await composeEmailDraft({ to, instructions: instruction });
  const draft = await createNewDraft({
    to: composed.to,
    subject: composed.subject,
    body: composed.body,
  });
  return formatDraftConfirmation(draft);
}

export async function handleAssistantMessage(
  rawText: string,
  channelId?: string,
): Promise<string> {
  if (channelId) await rememberOwnerSpace(channelId);
  const command = parseCommand(rawText);
  try {
    switch (command.type) {
      case "help":
        return helpText();
      case "status": {
        const refreshToken = await getStoredRefreshToken();
        const last = await stateGet<{ at?: string }>(LAST_BRIEF_KEY);
        return statusText({
          gmail: isGmailConfigured() || Boolean(refreshToken),
          calendar: isCalendarConfigured(),
          drive: isDriveConfigured(),
          chat: isChatConfigured(),
          ai: isAiConfigured(),
          aiModel: config.geminiModel,
          redis: Boolean(process.env.REDIS_URL),
          autoDraft: config.autoDraft,
          lastBriefing: last?.at
            ? `${new Date(last.at).toLocaleString("en-US", {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: "America/New_York",
              })} ET`
            : null,
          ownerSpaceKnown: await hasStoredOwnerSpace(),
        });
      }
      case "brief": {
        const result = await runBriefing();
        return result.text;
      }
      case "important": {
        const result = await runImportantScan({ onlyNew: false });
        return result.text || "No important unread emails right now ✅";
      }
      case "agenda": {
        const events = await getUpcomingEventsSafe(48);
        return formatAgenda(events, isCalendarConfigured());
      }
      case "draftReply":
        return await runDraftReply(command.target, command.instruction);
      case "draftNew":
        return await runDraftNew(command.to, command.instruction);
      case "chat":
        return await assistantReply(command.text);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Assistant command failed:", error);
    return `⚠️ Sorry, something went wrong: ${message}\n\nSend *status* to check your setup.`;
  }
}

export async function runCronTask(
  task: "brief" | "important",
): Promise<{ text: string; notified: boolean }> {
  if (task === "important") {
    const result = await runImportantScan({ onlyNew: true });
    if (!result.text) return { text: "", notified: false };
    const notified = await sendChatMessage(result.text).catch((error) => {
      console.error("Failed to send important alert:", error);
      return false;
    });
    return { text: result.text, notified };
  }
  const result = await runBriefing();
  const notified = await sendChatMessage(result.text).catch((error) => {
    console.error("Failed to send briefing:", error);
    return false;
  });
  return { text: result.text, notified };
}
