import { config } from "@/lib/config";
import type { Lesson } from "@/lib/memory";
import type { Reminder } from "@/lib/reminders";
import type {
  BriefingResult,
  CalendarEvent,
  DriveFile,
  DraftResult,
  EmailAnalysis,
  EmailMessage,
  MailboxFolder,
  MailboxStats,
  MailSummary,
  WorkspaceSnapshot,
  WritingStyleProfile,
} from "@/lib/types";

export type AssistantCommand =
  | { type: "brief" }
  | { type: "important" }
  | { type: "agenda" }
  | { type: "status" }
  | { type: "help" }
  | { type: "mailbox"; folder: MailboxFolder; query?: string; limit?: number }
  | { type: "drive"; query?: string; limit?: number }
  | { type: "voiceLearn" }
  | { type: "voiceShow" }
  | { type: "lessons" }
  | { type: "reminders" }
  | { type: "draftReply"; target: string; instruction?: string }
  | { type: "draftNew"; to: string; instruction: string }
  | { type: "chat"; text: string };

export function stripLeadingMention(text: string): string {
  const trimmed = text.trim();
  const mention = new RegExp(`^@${config.botUserName}\\b[,\\s]*`, "i");
  if (mention.test(trimmed)) return trimmed.replace(mention, "").trim();
  if (/^@\S+\s+/.test(trimmed) && trimmed.split(/\s+/).length > 1) {
    // The adapter rewrites app mentions to @<userName>; drop any leading @token.
    return trimmed.replace(/^@\S+\s+/, "").trim();
  }
  return trimmed;
}

/** Removes polite lead-ins so "can you read all my emails?" parses as a command. */
export function stripPolitePrefixes(text: string): string {
  let current = text.trim();
  const prefix =
    /^(?:(?:hey|hi|hello|ok(?:ay)?|so)\b[,.!]?\s+|(?:please|pls)\b[,]?\s+|(?:can|could|would|will)\s+you(?:\s+please)?\s+|(?:can|could)\s+you\s+help\s+me(?:\s+with)?\s+|i\s+(?:want|need|would\s+like)\s+you\s+to\s+|go\s+ahead\s+and\s+)/i;
  for (let i = 0; i < 5; i += 1) {
    const next = current.replace(prefix, "").trim();
    if (next === current) break;
    current = next;
  }
  return current;
}

function parseLimit(raw: string | undefined, fallback: number): number {
  const n = raw ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(3, Math.min(40, Math.round(n)));
}

function cleanTarget(raw: string): string {
  return raw.replace(/[?!.]+$/, "").replace(/\s+/g, " ").trim();
}

export function parseCommand(rawText: string): AssistantCommand {
  const withoutMention = stripLeadingMention(rawText);
  let text = stripPolitePrefixes(withoutMention).replace(/\s+/g, " ").trim();
  // "reply in my voice" — voice is applied from the learned profile anyway.
  text = text
    .replace(/[,;]*\s+(?:in|using)\s+my\s+(?:own\s+)?(?:voice|writing\s+style|style)\b/gi, "")
    .replace(/[,;]*\s+\b(?:matching|like)\s+my\s+(?:voice|writing\s+style)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const lower = text.toLowerCase();
  if (!lower) return { type: "help" };
  const originalLower = withoutMention.replace(/\s+/g, " ").trim().toLowerCase();

  if (
    /^(\/?(help|start|commands?)|hi|hello|hey|what can you do\??)$/i.test(
      originalLower,
    ) ||
    /^(\/?(help|commands?)|what can you do|what do you do)[?!.]*$/i.test(lower)
  ) {
    return { type: "help" };
  }
  if (
    /^\/?(brief(ing)?(\s+me)?|email briefing|daily briefing|morning briefing|inbox summary|summari[sz]e( my)? inbox)[?!.]*$/i.test(
      lower,
    ) ||
    /\b(give me|send me|get me|show me)\b.*\b(briefing|inbox summary)\b/i.test(lower)
  ) {
    return { type: "brief" };
  }
  if (
    /^\/?(important|important emails?|check important|any important( emails?)?|urgent emails?)[?!.]*$/i.test(
      lower,
    )
  ) {
    return { type: "important" };
  }

  // Writing voice commands.
  if (
    /^(?:\/?(?:learn|train|study|analy[sz]e|refresh|review|check|understand)|go\s+through|look\s+through)\b.*\b(voice|writing(?:\s+(?:style|pattern|voice))?|sent\s+(?:emails?|mail|messages?)|how\s+i\s+write)\b/i.test(
      lower,
    ) ||
    /^\/?learn\b.*\bmy\b.*\b(voice|style|pattern)\b/i.test(lower)
  ) {
    return { type: "voiceLearn" };
  }
  if (
    /^(?:\/?(?:show|view|display|check)(?:\s+me)?(?:\s+my)?\s+(?:writing\s+(?:style|voice|pattern)|voice(?:\s+profile)?|how\s+i\s+write)|(?:my|what'?s\s+my|what\s+is\s+my|check\s+my)\s+(?:writing\s+(?:style|voice|pattern)|voice(?:\s+profile)?|how\s+i\s+write))[?!.]*$/i.test(
      lower,
    )
  ) {
    return { type: "voiceShow" };
  }

  // Drive list / search.
  const driveSearch =
    text.match(
      /^(?:\/?(?:search|find|look\s+for)\s+(?:in\s+)?(?:my\s+)?(?:google\s+)?drive(?:\s+(?:for\s+)?(.+?))?|\/?find\s+(.+?)\s+in\s+(?:my\s+)?(?:google\s+)?drive)[?!.]*$/i,
    );
  if (driveSearch) {
    const query = cleanTarget(driveSearch[1] ?? driveSearch[2] ?? "");
    if (!query) return { type: "drive" };
    return { type: "drive", query };
  }
  const driveList =
    text.match(
      /^(?:\/?(?:drive|google\s+drive|my\s+drive|drive\s+files?|recent\s+drive(?:\s+files?)?)|what'?s\s+(?:in|on)\s+my\s+drive|show(?:\s+me)?(?:\s+my)?\s+drive(?:\s+files?)?|list(?:\s+my)?\s+drive(?:\s+files?)?|recent\s+drive(?:\s+files?)?)(?:\s+(\d+))?[?!.]*$/i,
    );
  if (driveList) {
    return { type: "drive", limit: parseLimit(driveList[1], 15) };
  }

  // Folder-scoped mail search: "search inbox for invoice", "find in sent ...".
  const folderSearch = text.match(
    /^(?:\/?(?:search|find|look\s+for|scan)\s+(?:in\s+)?(?:my\s+)?(inbox|sent(?:\s+(?:emails?|mail|messages?))?|drafts?)\s+(?:for\s+)?(.+?))[?!.]*$/i,
  );
  if (folderSearch) {
    const rawFolder = folderSearch[1].toLowerCase();
    const folder: MailboxFolder = rawFolder.startsWith("sent")
      ? "sent"
      : rawFolder.startsWith("draft")
        ? "drafts"
        : "inbox";
    return { type: "mailbox", folder, query: cleanTarget(folderSearch[2]) };
  }

  // Any-mail search: "search invoice", "find emails from Jane", "look for ...".
  const mailSearch = text.match(
    /^(?:\/?(?:search|find|look\s+for))\s+(?:my\s+)?(?:(?:emails?|mails?|messages?|mailbox)\s+)?(?:for\s+)?(.+?)[?!.]*$/i,
  );
  if (mailSearch && cleanTarget(mailSearch[1])) {
    return { type: "mailbox", folder: "all", query: cleanTarget(mailSearch[1]) };
  }

  // Whole-mailbox overview: "read all my emails", "read inbox, sent and drafts", etc.
  const allMail = text.match(
    /^(?:\/?(?:(?:read|show|list|check|get|see|open|view|fetch|scan)\s+(?:me\s+)?)?(?:all|entire|every(?:thing)?)(?:\s+of)?\s+(?:my\s+)?(?:(?:inbox|sent|draft)\s+)?(?:emails?|mails?|messages?|mailbox|inbox)|(?:read|show|list|check|get|see|scan|go\s+through|open|view)\s+(?:all\s+)?(?:entire\s+)?(?:of\s+)?(?:my\s+)?(?:(?:emails?|mails?|messages?)|inbox,?\s+sent,?\s+(?:and|&)\s+drafts?))(?:\s+(\d+))?[?!.]*$/i,
  );
  if (allMail) {
    return { type: "mailbox", folder: "all", limit: parseLimit(allMail[1], 10) };
  }

  // Inbox list.
  const inbox = text.match(
    /^(?:\/?(?:inbox|my\s+inbox|all\s+inbox|read(?:\s+my)?\s+inbox|show(?:\s+me)?(?:\s+my)?\s+inbox|list(?:\s+my)?\s+inbox|check(?:\s+my)?\s+inbox|what'?s\s+in\s+my\s+inbox|open(?:\s+my)?\s+inbox)(?:\s+(\d+))?)[?!.]*$/i,
  );
  if (inbox) {
    return { type: "mailbox", folder: "inbox", limit: parseLimit(inbox[1], 20) };
  }

  // Sent list.
  const sent = text.match(
    /^(?:\/?(?:sent|my\s+sent(?:\s+(?:emails?|mail|messages?))?|sent\s+(?:emails?|mail|messages?)|read(?:\s+my)?\s+sent(?:\s+(?:emails?|mail))?|show(?:\s+me)?(?:\s+my)?\s+sent(?:\s+(?:emails?|mail))?|list(?:\s+my)?\s+sent(?:\s+(?:emails?|mail))?|check(?:\s+my)?\s+sent(?:\s+(?:emails?|mail))?|emails?\s+i(?:\s+have)?\s+sent|messages?\s+i(?:\s+have)?\s+sent)(?:\s+(\d+))?)[?!.]*$/i,
  );
  if (sent) {
    return { type: "mailbox", folder: "sent", limit: parseLimit(sent[1], 20) };
  }

  // Drafts list (plural only; "draft ..." remains a draft-creation command).
  const drafts = text.match(
    /^(?:\/?(?:drafts|my\s+drafts|gmail\s+drafts|saved\s+drafts|read(?:\s+my)?\s+drafts|show(?:\s+me)?(?:\s+my)?\s+drafts|list(?:\s+my)?\s+drafts|check(?:\s+my)?\s+drafts|what'?s\s+in\s+my\s+drafts|open(?:\s+my)?\s+drafts)(?:\s+(\d+))?)[?!.]*$/i,
  );
  if (drafts) {
    return { type: "mailbox", folder: "drafts", limit: parseLimit(drafts[1], 20) };
  }

  if (
    /^\/?(?:lessons|my\s+lessons|what\s+have\s+you\s+learned|remembered\s+lessons|learned\s+rules|my\s+rules|mistakes)[?!.]*$/i.test(
      lower,
    )
  ) {
    return { type: "lessons" };
  }
  if (
    /^\/?(?:reminders|my\s+reminders|show(?:\s+me)?(?:\s+my)?\s+reminders|list(?:\s+my)?\s+reminders|check(?:\s+my)?\s+reminders)[?!.]*$/i.test(
      lower,
    )
  ) {
    return { type: "reminders" };
  }
  if (
    /^\/?(calendar|agenda|schedule|events?|upcoming)(\s+(today|tomorrow|events?|meetings?|schedule))?[?!.]*$/i.test(
      lower,
    ) ||
    /\bwhat'?s (on )?my (calendar|schedule|agenda)\b/i.test(lower) ||
    /\b(what|anything) (do i have )?(on )?(today|tomorrow)\b.*\b(calendar|schedule)\b/i.test(
      lower,
    )
  ) {
    return { type: "agenda" };
  }
  if (/^\/?status$/i.test(lower)) return { type: "status" };

  // "draft [a] reply to <target> [about|saying ...]" (and natural variants).
  const instructionTail =
    "(?:\\s+(?:saying|about|with|that|asking|mentioning|telling(?:\\s+\\w+)?(?:\\s+that)?)\\s+([\\s\\S]+))?$";
  const replyMatch =
    text.match(
      new RegExp(
        `^(?:\\/?(?:draft|write|make|create|compose|prepare))\\s+(?:me\\s+)?(?:a\\s+|an\\s+)?(?:(?:new\\s+)?(?:email|mail|message|note|draft)\\s+)?(?:replying|reply|response)\\s+(?:to|for)\\s+(.+?)${instructionTail}`,
        "i",
      ),
    ) ??
    text.match(
      new RegExp(
        `^(?:\\/?(?:draft|write|make|create|compose|prepare))\\s+(?:me\\s+)?(?:a\\s+|an\\s+)?draft(?:\\s+(?:replying|reply|response))?\\s+(?:to|for)\\s+(.+?)${instructionTail}`,
        "i",
      ),
    ) ??
    text.match(
      new RegExp(`^\\/?reply\\s+(?:to|for)\\s+(.+?)${instructionTail}`, "i"),
    );
  if (replyMatch) {
    return {
      type: "draftReply",
      target: cleanTarget(replyMatch[1]),
      instruction: replyMatch[2]?.trim() || undefined,
    };
  }

  // "draft [an] [new] [email] [to] <address> [about|saying ...]"
  const newMatch = text.match(
    /^(?:\/?(?:draft|write|compose|make|create|prepare))\s+(?:me\s+)?(?:a\s+|an\s+)?(?:(?:new|quick|short|fresh)\s+)?(?:(?:email|mail|message|note|draft)\s+)*(?:to\s+|for\s+)?([^\s@]+@[^\s@]+\.[^\s@]+)(?:\s+(?:about|saying|regarding|with|that|telling(?:\s+\w+)?(?:\s+that)?)\s+([\s\S]+))?$/i,
  );
  if (newMatch) {
    return {
      type: "draftNew",
      to: newMatch[1].replace(/[.,;:]+$/, "").toLowerCase(),
      instruction:
        newMatch[2]?.trim() ||
        `Write a short, friendly email to ${newMatch[1]}.`,
    };
  }

  // "draft an email to <name> about ..." without a valid email address.
  const draftStart = text.match(
    /^\/?(?:draft|write|compose|make|create|prepare)\b([\s\S]*)$/i,
  );
  if (draftStart) {
    const rest = draftStart[1]
      .replace(/^(?:me\s+)?(?:a\s+|an\s+)?(?:draft\s+)?/i, "")
      .trim();
    const toMatch = rest.match(
      /\bto\s+([^,\s]+)(?:\s+(?:about|saying|regarding|that)\s+([\s\S]+))?$/i,
    );
    if (toMatch && /@/.test(toMatch[1])) {
      return {
        type: "draftNew",
        to: toMatch[1].replace(/[.,;:]+$/, "").toLowerCase(),
        instruction: toMatch[2]?.trim() || "Write a short, friendly email.",
      };
    }
    return {
      type: "draftReply",
      target: "latest",
      instruction:
        rest
          .replace(
            /^(?:a\s+|an\s+)?(?:new\s+)?(?:reply|response|email|mail|message|draft)\b/i,
            "",
          )
          .trim() || undefined,
    };
  }

  return { type: "chat", text };
}

export function senderLabel(from: string): string {
  const display = from.replace(/<[^>]+>/g, "").replace(/"/g, "").trim();
  return display || from.trim();
}

function formatOverviewDate(date = new Date()): string {
  return date.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: config.ownerTimezone,
  });
}

export function formatEventWhen(event: CalendarEvent): string {
  const timeZone = config.ownerTimezone;
  if (event.allDay) {
    const date = new Date(`${event.start.slice(0, 10)}T12:00:00Z`);
    return `${date.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone,
    })} · All day`;
  }
  const start = new Date(event.start);
  if (Number.isNaN(start.getTime())) return event.start;
  const end = new Date(event.end);
  const datePart = start.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone,
  });
  const timeFmt = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  const tzAbbr =
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "short",
    })
      .formatToParts(start)
      .find((part) => part.type === "timeZoneName")?.value ?? "";
  const endTime = Number.isNaN(end.getTime()) ? "" : `–${timeFmt.format(end)}`;
  return `${datePart} · ${timeFmt.format(start)}${endTime}${tzAbbr ? ` ${tzAbbr}` : ""}`;
}

function calendarLines(events: CalendarEvent[], limit: number): string[] {
  return events.slice(0, limit).map((event) => {
    const link = event.meetLink || event.link;
    const title = link ? `[${event.title}](${link})` : event.title;
    const extras = [
      event.location,
      event.attendees?.length ? `with ${event.attendees.slice(0, 3).join(", ")}` : "",
    ].filter(Boolean);
    return `• *${formatEventWhen(event)}* — ${title}${extras.length ? ` (${extras.join(" · ")})` : ""}`;
  });
}

function formatWorkspaceSections(workspace?: WorkspaceSnapshot): string[] {
  if (!workspace) return [];
  const lines: string[] = [];
  if (workspace.calendarConfigured) {
    if (workspace.calendar.length) {
      lines.push(`*📅 Calendar — next 48 hours (${workspace.calendar.length})*`);
      lines.push(...calendarLines(workspace.calendar, 8));
      if (workspace.calendar.length > 8) {
        lines.push(`_…and ${workspace.calendar.length - 8} more events._`);
      }
    } else {
      lines.push("*📅 Calendar:* nothing scheduled in the next 48 hours.");
    }
    lines.push("");
  }
  if (workspace.driveConfigured) {
    if (workspace.drive.length) {
      lines.push(`*📁 Drive — changed in the last 24h (${workspace.drive.length})*`);
      workspace.drive.slice(0, 5).forEach((file) => {
        const name = file.link ? `[${file.name}](${file.link})` : file.name;
        const meta = [file.owner, file.shared ? "shared" : "modified"]
          .filter(Boolean)
          .join(" · ");
        lines.push(`• ${name}${meta ? ` — ${meta}` : ""}`);
      });
      if (workspace.drive.length > 5) {
        lines.push(`_…and ${workspace.drive.length - 5} more changed files._`);
      }
    } else {
      lines.push("*📁 Drive:* no files changed in the last 24 hours.");
    }
    lines.push("");
  }
  return lines;
}

export function formatBriefing(result: {
  overview: string;
  emails: EmailMessage[];
  analyses: EmailAnalysis[];
  drafts: DraftResult[];
  usedAi?: boolean;
  workspace?: WorkspaceSnapshot;
}): string {
  const { overview, emails, analyses, drafts, workspace } = result;
  const emailById = new Map(emails.map((e) => [e.id, e]));
  const draftByEmailId = new Map<string, DraftResult>();
  for (const draft of drafts) {
    if (draft.sourceEmailId) draftByEmailId.set(draft.sourceEmailId, draft);
  }

  const ranked = [...analyses].sort((a, b) => {
    if (a.important !== b.important) return a.important ? -1 : 1;
    return b.priority - a.priority;
  });
  const important = ranked.filter((a) => a.important);
  const rest = ranked.filter((a) => !a.important);

  const lines: string[] = [];
  lines.push(`*Good morning, ${config.ownerName}!* ☀️`);
  lines.push(`_Daily briefing · ${formatOverviewDate()}_`);
  lines.push("");
  lines.push(overview);
  lines.push("");

  if (!emails.length) {
    lines.push("Your inbox is clear — no unread emails in the last couple of days. Enjoy the quiet! 🎉");
    lines.push("");
  } else {
    if (important.length) {
      lines.push(`*Needs your attention (${important.length})*`);
      important.slice(0, 8).forEach((analysis, index) => {
        const email = emailById.get(analysis.id);
        if (!email) return;
        lines.push(
          `*${index + 1}. ${senderLabel(email.from)}* — ${email.subject}`,
        );
        lines.push(analysis.summary);
        if (analysis.reason) lines.push(`_Why:_ ${analysis.reason}`);
        const draft =
          draftByEmailId.get(email.id) ??
          drafts.find((d) => d.subject === `Re: ${email.subject}`);
        if (draft) {
          lines.push(`*Draft ready:* [Open in Gmail](${draft.link})`);
        } else if (analysis.needsReply) {
          lines.push(`_No draft created — ask me: "draft a reply to ${senderLabel(email.from)}"_`);
        }
        lines.push("");
      });
    }

    if (rest.length) {
      lines.push(`*Also in your inbox (${rest.length})*`);
      rest.slice(0, 8).forEach((analysis) => {
        const email = emailById.get(analysis.id);
        if (!email) return;
        lines.push(
          `• *${senderLabel(email.from)}* — ${email.subject} — ${analysis.summary}`,
        );
      });
      if (rest.length > 8) lines.push(`_…and ${rest.length - 8} more low-priority emails._`);
      lines.push("");
    }
  }

  lines.push(...formatWorkspaceSections(workspace));

  if (emails.length) {
    const importantCount = important.length;
    const draftNote = drafts.length
      ? `${drafts.length} repl${drafts.length === 1 ? "y" : "ies"} drafted and saved (not sent)`
      : "no drafts created";
    lines.push(
      `_${emails.length} unread reviewed · ${importantCount} important · ${draftNote}_`,
    );
  }
  return lines.join("\n").trim();
}

export function formatAgenda(events: CalendarEvent[], configured: boolean): string {
  if (!configured) {
    return "Google Calendar isn't connected yet. Configure the Apps Script bridge to enable it (see *status*).";
  }
  if (!events.length) return "*📅 Calendar*\n\nNothing scheduled in the next 48 hours.";
  const lines = [`*📅 Calendar — next 48 hours (${events.length})*`, ""];
  lines.push(...calendarLines(events, 15));
  if (events.length > 15) lines.push(`_…and ${events.length - 15} more events._`);
  return lines.join("\n");
}

export function formatImportantAlert(
  emails: EmailMessage[],
  analyses: EmailAnalysis[],
  drafts: DraftResult[],
  intro?: string,
  events: CalendarEvent[] = [],
): string {
  const emailById = new Map(emails.map((e) => [e.id, e]));
  const important = analyses
    .filter((a) => a.important)
    .sort((a, b) => b.priority - a.priority);
  if (!important.length && !events.length) return "";
  const lines: string[] = [];
  lines.push(
    important.length
      ? `*🔔 Important email alert*`
      : `*🔔 Important alert — upcoming calendar*`,
  );
  if (intro) lines.push(intro);
  lines.push("");
  important.forEach((analysis, index) => {
    const email = emailById.get(analysis.id);
    if (!email) return;
    lines.push(`*${index + 1}. ${senderLabel(email.from)}* — ${email.subject}`);
    lines.push(analysis.summary);
    if (analysis.reason) lines.push(`_Why:_ ${analysis.reason}`);
    const draft =
      drafts.find((d) => d.sourceEmailId === email.id) ??
      drafts.find((d) => d.subject === `Re: ${email.subject}`);
    if (draft) lines.push(`*Draft ready:* [Open in Gmail](${draft.link})`);
    lines.push("");
  });
  if (events.length) {
    lines.push("*📅 Upcoming calendar*");
    lines.push(...calendarLines(events, 5));
    lines.push("");
  }
  return lines.join("\n").trim();
}

export function formatDraftConfirmation(
  draft: DraftResult,
  styleNote?: string,
): string {
  const preview = draft.preview
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const lines = [
    `✅ *Draft saved in Gmail* (not sent)`,
    `*To:* ${draft.to}`,
    `*Subject:* ${draft.subject}`,
    "",
    preview,
    "",
    `[Open draft in Gmail](${draft.link})`,
  ];
  if (styleNote) lines.push(`_${styleNote}_`);
  return lines.join("\n");
}

function formatShortDate(raw: string): string {
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw.slice(0, 16);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: config.ownerTimezone,
  });
}

function formatMailRow(
  item: MailSummary,
  index: number,
  folder: MailboxFolder,
): string {
  const party =
    folder === "sent" || folder === "drafts"
      ? `To: ${senderLabel(item.to || "—")}`
      : senderLabel(item.from);
  const unreadTag = item.unread && folder !== "sent" ? " • unread" : "";
  const when = formatShortDate(item.date);
  const subject = item.subject || "(no subject)";
  const snippet = item.snippet
    ? `\n  ${item.snippet.replace(/\s+/g, " ").trim().slice(0, 110)}`
    : "";
  const meta = [when, unreadTag.replace(/^ • /, "")].filter(Boolean).join(" · ");
  return `*${index + 1}. ${party}* — [${subject}](${item.link})${meta ? ` _(${meta})_` : ""}${snippet}`;
}

export function formatMailboxOverview(data: {
  stats?: MailboxStats | null;
  inbox: MailSummary[];
  sent: MailSummary[];
  drafts: MailSummary[];
}): string {
  const lines: string[] = [`*📬 Your Gmail mailbox*`];
  if (data.stats) {
    lines.push(
      `_Inbox: ${data.stats.inbox.total} total (${data.stats.inbox.unread} unread) · Sent: ${data.stats.sent.total} · Drafts: ${data.stats.drafts.total}_`,
    );
  }
  lines.push("");

  const addSection = (
    title: string,
    items: MailSummary[],
    folder: MailboxFolder,
    emptyText: string,
    moreHint: string,
  ) => {
    lines.push(`*${title} (${items.length} shown)*`);
    if (!items.length) {
      lines.push(emptyText);
    } else {
      items.forEach((item, index) => {
        lines.push(formatMailRow(item, index, folder));
      });
      lines.push(`_${moreHint}_`);
    }
    lines.push("");
  };

  addSection(
    "📥 Inbox",
    data.inbox,
    "inbox",
    "No inbox messages found.",
    'Say "inbox 30" to see more, or "search <query>" to find any email.',
  );
  addSection(
    "📤 Sent",
    data.sent,
    "sent",
    "No sent messages found.",
    'Say "sent 30" to see more, or "learn my voice" so I study your writing style.',
  );
  addSection(
    "📝 Drafts",
    data.drafts,
    "drafts",
    "No drafts saved right now.",
    'Say "drafts" to refresh, or "draft a reply to <sender>" to create one.',
  );

  return lines.join("\n").trim();
}

export function formatMailboxList(data: {
  folder: MailboxFolder;
  items: MailSummary[];
  query?: string;
  stats?: MailboxStats | null;
}): string {
  const labels: Record<MailboxFolder, string> = {
    inbox: "📥 Inbox",
    sent: "📤 Sent",
    drafts: "📝 Drafts",
    all: "📬 Mailbox",
  };
  let heading = labels[data.folder];
  if (data.query) {
    heading = `🔎 ${heading} search: "${data.query}"`;
  } else if (data.stats) {
    if (data.folder === "inbox") {
      heading += ` — ${data.stats.inbox.total} total (${data.stats.inbox.unread} unread)`;
    } else if (data.folder === "sent") {
      heading += ` — ${data.stats.sent.total} total`;
    } else if (data.folder === "drafts") {
      heading += ` — ${data.stats.drafts.total} total`;
    }
  }

  if (!data.items.length) {
    return data.query
      ? `*${heading}*\n\nNo emails matched "${data.query}".`
      : `*${heading}*\n\nNothing here right now.`;
  }

  const lines = [`*${heading}*`, `_Showing ${data.items.length} most recent_`, ""];
  data.items.forEach((item, index) => {
    lines.push(formatMailRow(item, index, data.folder));
  });
  return lines.join("\n").trim();
}

export function formatDriveFiles(
  files: DriveFile[],
  configured: boolean,
  query?: string,
): string {
  if (!configured) {
    return "Google Drive isn't connected yet. Configure the Apps Script bridge to enable it (see *status*).";
  }
  const heading = query ? `📁 Drive search: "${query}"` : "📁 Google Drive — recent files";
  if (!files.length) {
    return query
      ? `*${heading}*\n\nNo Drive files matched "${query}".`
      : `*${heading}*\n\nNo files found in your Drive.`;
  }
  const lines = [`*${heading} (${files.length})*`, ""];
  files.forEach((file, index) => {
    const title = file.link ? `[${file.name}](${file.link})` : file.name;
    const meta = [
      file.modifiedTime ? `modified ${formatShortDate(file.modifiedTime)}` : "",
      file.owner ? `owner ${file.owner}` : "",
      file.shared ? "shared" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    lines.push(`*${index + 1}.* ${title}${meta ? ` _(${meta})_` : ""}`);
  });
  return lines.join("\n").trim();
}

export function formatWritingStyle(
  profile: WritingStyleProfile | null,
  learnedJustNow = false,
): string {
  if (!profile) {
    return [
      "*✍️ Your writing voice*",
      "",
      "I haven't analyzed your sent emails yet.",
      'Say *"learn my voice"* and I will read your sent emails to learn your tone, greetings, sign-offs, and writing habits. I also do this automatically the first time you ask me to draft an email.',
    ].join("\n");
  }
  const lines: string[] = [
    learnedJustNow
      ? "*✍️ Learned your writing voice!*"
      : "*✍️ Your writing voice profile*",
    `_Based on ${profile.sampleCount} sent email${profile.sampleCount === 1 ? "" : "s"} · ${
      profile.usedAi ? "Gemini analysis" : "basic analysis"
    } · ${formatShortDate(profile.learnedAt)}_`,
    "",
    profile.summary,
    "",
    `• *Tone:* ${profile.tone}`,
    `• *Sentence rhythm:* ${profile.sentenceLength}`,
  ];
  if (profile.greetings.length) {
    lines.push(`• *Greetings:* ${profile.greetings.join(", ")}`);
  }
  if (profile.signOffs.length) {
    lines.push(`• *Sign-offs:* ${profile.signOffs.join(", ")}`);
  }
  if (profile.formatting.length) {
    lines.push(`• *Formatting:* ${profile.formatting.join("; ")}`);
  }
  if (profile.vocabulary.length) {
    lines.push(`• *Common phrasing:* ${profile.vocabulary.join(", ")}`);
  }
  if (profile.quirks.length) {
    lines.push(`• *Habits:* ${profile.quirks.join("; ")}`);
  }
  if (profile.avoid.length) {
    lines.push(`• *Avoid:* ${profile.avoid.join("; ")}`);
  }
  if (profile.samplePhrases.length) {
    lines.push("");
    lines.push("*Example lines in your voice:*");
    profile.samplePhrases.slice(0, 5).forEach((phrase) => {
      lines.push(`> ${phrase}`);
    });
  }
  lines.push("");
  lines.push(
    `_Every draft I create will match this voice. Say "learn my voice" anytime to refresh it._`,
  );
  return lines.join("\n").trim();
}

export function formatLessons(lessons: Lesson[]): string {
  if (!lessons.length) {
    return "*🧠 Learned lessons*\n\nNo saved lessons yet. Whenever you correct me in chat, I'll remember it so I don't repeat the mistake.";
  }
  const lines = [`*🧠 Lessons I've learned (${lessons.length})*`, ""];
  lessons.forEach((lesson, idx) => {
    const tag = lesson.category ? ` _(${lesson.category})_` : "";
    lines.push(`*${idx + 1}.*${tag} ${lesson.text}`);
  });
  lines.push("");
  lines.push(
    `_Correct me anytime (e.g. "remember to always ...") and I'll save it here._`,
  );
  return lines.join("\n");
}

export function formatReminders(reminders: Reminder[]): string {
  if (!reminders.length) {
    return "*⏰ Reminders*\n\nNo active reminders right now. Say *\"remind me on Jan 19 about ...\"* to set one.";
  }
  const lines = [`*⏰ Reminders (${reminders.length})*`, ""];
  reminders.forEach((reminder, idx) => {
    const when = reminder.dueTime
      ? `${reminder.dueDate} at ${reminder.dueTime}`
      : reminder.dueDate;
    lines.push(`*${idx + 1}. ${when}* — ${reminder.text}`);
  });
  lines.push("");
  lines.push(
    `_I'll ping you in Google Chat on each reminder's date during your daily check._`,
  );
  return lines.join("\n");
}

export function formatDueRemindersSection(reminders: Reminder[]): string {
  if (!reminders.length) return "";
  const lines = [`*⏰ Reminders due (${reminders.length})*`];
  reminders.forEach((reminder) => {
    const time = reminder.dueTime ? ` (${reminder.dueTime})` : "";
    lines.push(`• ${reminder.text}${time}`);
  });
  return lines.join("\n");
}

export function helpText(): string {
  return [
    `*Hi ${config.ownerName}! I'm your personal assistant for Gmail, Calendar & Drive.*`,
    "",
    "Here's what I can do:",
    "• *read all my emails* — overview of your entire inbox, sent, and drafts",
    "• *inbox* / *sent* / *drafts* — browse any folder (add a count, e.g. *inbox 30*)",
    "• *search <query>* — search your whole mailbox (or *search sent <query>*)",
    "• *brief me* — daily briefing: important emails, calendar, and Drive changes",
    "• *important* — important unread emails and upcoming events right now",
    "• *calendar* — your next 48 hours (ask naturally for past meetings too!)",
    "• *drive* / *search drive <query>* — list or search Google Drive files",
    "• *reminders* — view reminders (or say *remind me on Jan 19 about ...*)",
    "• *lessons* — view rules I've learned from corrections",
    "• *learn my voice* — study your sent emails and learn your writing style",
    "• *my writing style* — show your learned voice profile",
    "• *draft a reply to <sender or email>* — reply draft in your voice, saved in Gmail",
    "• *draft a reply to latest about <instructions>* — reply to the newest email",
    "• *draft an email to <address> about <topic>* — new draft in your voice",
    "• *status* — check connections",
    "",
    "I never send email without you — everything is saved as a draft for you to review.",
  ].join("\n");
}

export function statusText(info: {
  gmail: boolean;
  chat: boolean;
  calendar: boolean;
  drive: boolean;
  ai: boolean;
  aiModel?: string;
  redis: boolean;
  autoDraft: boolean;
  lastBriefing?: string | null;
  writingStyle?: { sampleCount: number; learnedAt: string } | null;
  ownerSpaceKnown: boolean;
}): string {
  const mark = (ok: boolean) => (ok ? "✅ connected" : "❌ not configured");
  const styleLine = info.writingStyle
    ? `learned from ${info.writingStyle.sampleCount} sent emails`
    : 'not yet — say "learn my voice"';
  return [
    `*Assistant status*`,
    `• Gmail (inbox, sent, drafts): ${mark(info.gmail)}`,
    `• Google Calendar: ${mark(info.calendar)}`,
    `• Google Drive: ${mark(info.drive)}`,
    `• Google Chat: ${mark(info.chat)}`,
    `• Gemini AI: ${mark(info.ai)}${info.aiModel ? ` (${info.aiModel})` : ""}`,
    `• Shared state (Redis): ${mark(info.redis)}`,
    `• Writing voice: ${styleLine}`,
    `• Auto-draft replies: ${info.autoDraft ? "on" : "off"}`,
    `• Notification space: ${info.ownerSpaceKnown ? "saved" : "not yet — send me a DM first"}`,
    `• Last briefing: ${info.lastBriefing ?? "never"}`,
  ].join("\n");
}

export type { BriefingResult };
