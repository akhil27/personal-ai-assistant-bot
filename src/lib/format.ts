import { config } from "@/lib/config";
import type {
  BriefingResult,
  CalendarEvent,
  DraftResult,
  EmailAnalysis,
  EmailMessage,
  WorkspaceSnapshot,
} from "@/lib/types";

export type AssistantCommand =
  | { type: "brief" }
  | { type: "important" }
  | { type: "agenda" }
  | { type: "status" }
  | { type: "help" }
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

export function parseCommand(rawText: string): AssistantCommand {
  const text = stripLeadingMention(rawText).replace(/\s+/g, " ").trim();
  const lower = text.toLowerCase();
  if (!lower) return { type: "help" };

  if (
    /^(\/?(help|start|commands?)|hi|hello|hey|what can you do\??)$/i.test(lower)
  ) {
    return { type: "help" };
  }
  if (
    /^\/?(brief(ing)?(\s+me)?|email briefing|daily briefing|morning briefing|inbox summary|summari[sz]e( my)? inbox|what'?s in my inbox)[?!.]*$/i.test(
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

  // "draft [a] reply to <target> [about|saying ...]"
  const replyMatch =
    text.match(
      /^(?:\/?draft\s+(?:a\s+|an\s+)?(?:reply|response)|reply)\s+(?:to|for)\s+(.+?)(?:\s+(?:saying|about|with|that|asking|mentioning)\s+([\s\S]+))?$/i,
    ) ??
    text.match(
      /^(?:\/?draft|write)\s+(?:a\s+|an\s+)?(?:reply|response)\s+(?:to|for)\s+(.+?)(?:\s+(?:saying|about|with|that|asking|mentioning)\s+([\s\S]+))?$/i,
    );
  if (replyMatch) {
    return {
      type: "draftReply",
      target: replyMatch[1].replace(/[.?!]+$/, "").trim(),
      instruction: replyMatch[2]?.trim() || undefined,
    };
  }

  // "draft [an] [new] [email] [to] <address> [about|saying ...]"
  const newMatch = text.match(
    /^(?:\/?draft|write|compose)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:email|mail|message|note)?\s*(?:to\s+)?([^\s@]+@[^\s@]+\.[^\s@]+)(?:\s+(?:about|saying|regarding|with|that)\s+([\s\S]+))?$/i,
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
  const draftStart = text.match(/^\/?(?:draft|write|compose)\b([\s\S]*)$/i);
  if (draftStart) {
    const rest = draftStart[1].trim();
    const toMatch = rest.match(/\bto\s+([^,\s]+)(?:\s+(?:about|saying|regarding|that)\s+([\s\S]+))?$/i);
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
      instruction: rest.replace(/^(?:a\s+|an\s+)?(?:reply|response|email|mail|message)\b/i, "").trim() || undefined,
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
    timeZone: "America/New_York",
  });
}

export function formatEventWhen(event: CalendarEvent): string {
  const timeZone = "America/New_York";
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
  const endTime = Number.isNaN(end.getTime()) ? "" : `–${timeFmt.format(end)}`;
  return `${datePart} · ${timeFmt.format(start)}${endTime} ET`;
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

export function formatDraftConfirmation(draft: DraftResult): string {
  const preview = draft.preview
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return [
    `✅ *Draft saved in Gmail* (not sent)`,
    `*To:* ${draft.to}`,
    `*Subject:* ${draft.subject}`,
    "",
    preview,
    "",
    `[Open draft in Gmail](${draft.link})`,
  ].join("\n");
}

export function helpText(): string {
  return [
    `*Hi ${config.ownerName}! I'm your personal assistant for Gmail, Calendar & Drive.*`,
    "",
    "Here's what I can do:",
    "• *brief me* — daily briefing: important emails, calendar, and Drive changes",
    "• *important* — important unread emails and upcoming events right now",
    "• *calendar* — your next 48 hours",
    "• *draft a reply to <sender or email>* — AI-drafted reply saved in Gmail drafts",
    "• *draft a reply to latest about <instructions>* — reply to the newest email",
    "• *draft an email to <address> about <topic>* — new draft saved in Gmail",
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
  ownerSpaceKnown: boolean;
}): string {
  const mark = (ok: boolean) => (ok ? "✅ connected" : "❌ not configured");
  return [
    `*Assistant status*`,
    `• Gmail: ${mark(info.gmail)}`,
    `• Google Calendar: ${mark(info.calendar)}`,
    `• Google Drive: ${mark(info.drive)}`,
    `• Google Chat: ${mark(info.chat)}`,
    `• Gemini AI: ${mark(info.ai)}${info.aiModel ? ` (${info.aiModel})` : ""}`,
    `• Shared state (Redis): ${mark(info.redis)}`,
    `• Auto-draft replies: ${info.autoDraft ? "on" : "off"}`,
    `• Notification space: ${info.ownerSpaceKnown ? "saved" : "not yet — send me a DM first"}`,
    `• Last briefing: ${info.lastBriefing ?? "never"}`,
  ].join("\n");
}

export type { BriefingResult };
