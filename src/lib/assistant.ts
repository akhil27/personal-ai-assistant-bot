import { runAgentChat } from "@/lib/agent";
import {
  analyzeEmails,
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
  formatDriveFiles,
  formatDueRemindersSection,
  formatEventWhen,
  formatImportantAlert,
  formatLessons,
  formatMailboxList,
  formatMailboxOverview,
  formatReminders,
  formatWritingStyle,
  helpText,
  parseCommand,
  senderLabel,
  statusText,
} from "@/lib/format";
import {
  createDraftReply,
  createNewDraft,
  getMailboxStats,
  getRecentEmailsForLookup,
  getUnreadInbox,
  listMailboxMessages,
  searchEmailsForReply,
  threadHasDraft,
} from "@/lib/gmail";
import {
  getStoredRefreshToken,
  hasStoredOwnerSpace,
  rememberOwnerSpace,
  sendChatMessage,
} from "@/lib/google";
import {
  appendConversationHistory,
  formatLessonsForPrompt,
  loadLessons,
} from "@/lib/memory";
import {
  getDueReminders,
  listActiveReminders,
  markRemindersNotified,
} from "@/lib/reminders";
import { stateGet, stateSet } from "@/lib/state";
import type {
  BriefingResult,
  CalendarEvent,
  DraftResult,
  EmailAnalysis,
  EmailMessage,
  InboxAnalysis,
  MailboxFolder,
  WorkspaceSnapshot,
  WritingStyleProfile,
} from "@/lib/types";
import {
  getCachedWritingStyle,
  getWritingStyle,
  learnWritingStyle,
} from "@/lib/voice";
import {
  eventKey,
  getWorkspaceSnapshot,
  isWorkspaceConfigured,
  listDriveFiles,
  listUpcomingEvents,
  searchDriveFiles,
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

async function getStyleSafe(
  refreshIfMissing: boolean,
): Promise<WritingStyleProfile | null> {
  try {
    return await getWritingStyle({ refreshIfMissing });
  } catch (error) {
    console.error("Failed to load writing style:", error);
    return null;
  }
}

export async function runBriefing(): Promise<BriefingResult> {
  const [emails, workspace, style, dueReminders] = await Promise.all([
    getUnreadInbox({ days: 2, maxResults: 15 }),
    getWorkspaceSnapshot({ calendarHours: 48, driveHours: 24 }),
    getStyleSafe(false),
    getDueReminders().catch(() => []),
  ]);
  const analysis: InboxAnalysis = await analyzeEmails(
    emails,
    workspaceContextText(workspace),
    style,
  );
  const drafts = await autoDraftReplies(emails, analysis.emails);
  const briefingBody = formatBriefing({
    overview: analysis.overview,
    emails,
    analyses: analysis.emails,
    drafts,
    usedAi: analysis.usedAi,
    workspace,
  });
  const reminderBlock = formatDueRemindersSection(dueReminders);
  const text = reminderBlock ? `${reminderBlock}\n\n${briefingBody}` : briefingBody;
  if (dueReminders.length) {
    await markRemindersNotified(dueReminders.map((r) => r.id)).catch((err) =>
      console.error("Failed to mark reminders notified:", err),
    );
  }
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
  const [emails, events, style, dueReminders] = await Promise.all([
    getUnreadInbox({ days: 2, maxResults: 20 }),
    getUpcomingEventsSafe(24),
    getStyleSafe(false),
    onlyNew ? getDueReminders().catch(() => []) : Promise.resolve([]),
  ]);
  const analysis = await analyzeEmails(emails, undefined, style);
  const important = analysis.emails.filter((a) => a.important);
  const seen = new Set(onlyNew ? await loadSeenIds() : []);
  const selected = onlyNew ? important.filter((a) => !seen.has(a.id)) : important;
  const seenEvents = new Set(onlyNew ? await loadSeenEventKeys() : []);
  const selectedEvents = onlyNew
    ? events.filter((event) => !seenEvents.has(eventKey(event)))
    : events;

  if (!selected.length && !selectedEvents.length && !dueReminders.length) {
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
  const alertBody = formatImportantAlert(
    emails,
    selected,
    drafts,
    onlyNew
      ? `New since your last check · ${new Date().toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          timeZone: config.ownerTimezone,
        })}`
      : undefined,
    selectedEvents,
  );
  const reminderBlock = formatDueRemindersSection(dueReminders);
  const text = [reminderBlock, alertBody].filter(Boolean).join("\n\n");
  if (dueReminders.length) {
    await markRemindersNotified(dueReminders.map((r) => r.id)).catch((err) =>
      console.error("Failed to mark reminders notified:", err),
    );
  }
  await markSeen(important.map((a) => a.id));
  await markSeenEvents(selectedEvents.map(eventKey));
  return { text, emails, analyses: selected, drafts, usedAi: analysis.usedAi };
}

async function resolveEmailForReply(target: string): Promise<EmailMessage> {
  const recent = await getRecentEmailsForLookup(40);
  const normalized = target.trim().toLowerCase();
  if (/^(latest|last|most recent|newest)( email)?$/.test(normalized)) {
    if (recent.length) return recent[0];
    throw new Error("I couldn't find any emails in your inbox from the last two weeks.");
  }
  const emailMatch = normalized.match(/[^\s<>"]+@[^\s<>"]+\.[^\s<>"]+/);
  if (emailMatch) {
    const address = emailMatch[0].replace(/[.,;:]+$/, "");
    const found = recent.find((e) => e.fromEmail === address);
    if (found) return found;
    // Search the wider mailbox beyond the last 14 days / 40 messages.
    const older = await searchEmailsForReply(`from:${address}`, 5);
    if (older.length) return older[0];
    throw new Error(
      `I couldn't find an email from ${address}. To start a new email instead, say: draft an email to ${address} about <topic>.`,
    );
  }
  const found = recent.find(
    (e) =>
      e.from.toLowerCase().includes(normalized) ||
      senderLabel(e.from).toLowerCase().includes(normalized) ||
      e.subject.toLowerCase().includes(normalized),
  );
  if (found) return found;
  const escaped = target.trim().replace(/"/g, "");
  if (escaped) {
    const older = await searchEmailsForReply(`"${escaped}"`, 5);
    if (older.length) return older[0];
  }
  const senders = [...new Set(recent.slice(0, 5).map((e) => senderLabel(e.from)))].join(", ");
  throw new Error(
    `I couldn't find an email matching "${target}".${senders ? ` Recent senders include: ${senders}.` : ""} Try "draft a reply to latest".`,
  );
}

function styleNote(style: WritingStyleProfile | null, usedAi: boolean): string | undefined {
  if (!style || !usedAi) return undefined;
  return `Written in your learned voice (${style.sampleCount} sent email${style.sampleCount === 1 ? "" : "s"}).`;
}

async function runDraftReply(target: string, instruction?: string): Promise<string> {
  const [email, style, lessons] = await Promise.all([
    resolveEmailForReply(target),
    getStyleSafe(true),
    loadLessons().catch(() => []),
  ]);
  const { body, usedAi } = await draftReplyForEmail(
    email,
    instruction,
    style,
    formatLessonsForPrompt(lessons),
  );
  const draft = await createDraftReply(email, body);
  return formatDraftConfirmation(draft, styleNote(style, usedAi));
}

async function runDraftNew(to: string, instruction: string): Promise<string> {
  const [style, lessons] = await Promise.all([
    getStyleSafe(true),
    loadLessons().catch(() => []),
  ]);
  const composed = await composeEmailDraft({
    to,
    instructions: instruction,
    styleProfile: style,
    lessonsText: formatLessonsForPrompt(lessons),
  });
  const draft = await createNewDraft({
    to: composed.to,
    subject: composed.subject,
    body: composed.body,
  });
  return formatDraftConfirmation(draft, styleNote(style, composed.usedAi));
}

async function runMailboxCommand(
  folder: MailboxFolder,
  query?: string,
  limit?: number,
): Promise<string> {
  if (folder === "all" && !query) {
    const perFolder = Math.min(Math.max(limit ?? 8, 5), 15);
    const [stats, inbox, sent, drafts] = await Promise.all([
      getMailboxStats().catch(() => null),
      listMailboxMessages("in:inbox", perFolder),
      listMailboxMessages("in:sent", perFolder),
      listMailboxMessages("in:drafts", perFolder),
    ]);
    return formatMailboxOverview({ stats, inbox, sent, drafts });
  }
  const baseQuery =
    folder === "inbox"
      ? "in:inbox"
      : folder === "sent"
        ? "in:sent"
        : folder === "drafts"
          ? "in:drafts"
          : "-in:spam -in:trash";
  const fullQuery = query ? `${baseQuery} (${query})` : baseQuery;
  const [items, stats] = await Promise.all([
    listMailboxMessages(fullQuery, limit ?? 20),
    query ? Promise.resolve(null) : getMailboxStats().catch(() => null),
  ]);
  return formatMailboxList({ folder, items, query, stats });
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
        const [refreshToken, last, style] = await Promise.all([
          getStoredRefreshToken(),
          stateGet<{ at?: string }>(LAST_BRIEF_KEY),
          getCachedWritingStyle(),
        ]);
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
            ? new Date(last.at).toLocaleString("en-US", {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: config.ownerTimezone,
                timeZoneName: "short",
              })
            : null,
          writingStyle: style
            ? { sampleCount: style.sampleCount, learnedAt: style.learnedAt }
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
      case "mailbox":
        return await runMailboxCommand(
          command.folder,
          command.query,
          command.limit,
        );
      case "drive": {
        if (!isDriveConfigured()) {
          return formatDriveFiles([], false, command.query);
        }
        const files = command.query
          ? await searchDriveFiles(command.query, command.limit ?? 15)
          : await listDriveFiles({ maxResults: command.limit ?? 15 });
        return formatDriveFiles(files, true, command.query);
      }
      case "voiceLearn": {
        const profile = await learnWritingStyle();
        return formatWritingStyle(profile, true);
      }
      case "voiceShow": {
        const profile = await getCachedWritingStyle();
        return formatWritingStyle(profile, false);
      }
      case "lessons":
        return formatLessons(await loadLessons());
      case "reminders":
        return formatReminders(await listActiveReminders());
      case "agenda": {
        const events = await getUpcomingEventsSafe(48);
        const reply = formatAgenda(events, isCalendarConfigured());
        await appendConversationHistory(channelId, rawText, reply);
        return reply;
      }
      case "draftReply": {
        const reply = await runDraftReply(command.target, command.instruction);
        await appendConversationHistory(channelId, rawText, reply);
        return reply;
      }
      case "draftNew": {
        const reply = await runDraftNew(command.to, command.instruction);
        await appendConversationHistory(channelId, rawText, reply);
        return reply;
      }
      case "chat":
        return await runAgentChat(command.text, channelId);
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
