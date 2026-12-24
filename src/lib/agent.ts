import {
  type GeminiContent,
  type GeminiToolDeclaration,
  geminiToolStep,
  stylePromptText,
} from "@/lib/ai";
import { config, isDriveConfigured } from "@/lib/config";
import { formatEventWhen, formatMailboxList } from "@/lib/format";
import {
  createDraftReply,
  createNewDraft,
  getMailboxStats,
  getMessagesFull,
  gmailMessageLink,
  listMailboxMessages,
} from "@/lib/gmail";
import {
  addLesson,
  appendConversationHistory,
  formatLessonsForPrompt,
  loadConversationHistory,
  loadLessons,
  removeLesson,
} from "@/lib/memory";
import {
  addReminder,
  deleteReminder,
  listActiveReminders,
  localDateKey,
} from "@/lib/reminders";
import { getCachedWritingStyle, learnWritingStyle } from "@/lib/voice";
import {
  isWorkspaceConfigured,
  listCalendarEvents,
  listDriveFiles,
  searchDriveFiles,
} from "@/lib/workspace";

const MAX_TOOL_ROUNDS = 6;

const TOOL_DECLARATIONS: GeminiToolDeclaration[] = [
  {
    name: "search_emails",
    description:
      'Search the owner\'s entire Gmail mailbox (inbox, sent, drafts, or any label). Use real Gmail search syntax like: `(recruiter OR "hiring manager" OR "talent acquisition" OR interview) newer_than:30d`, `in:inbox`, `in:sent`, `in:drafts`, `from:someone@company.com`, `subject:offer`. By default exclude spam/trash unless asked.',
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Gmail search query string.",
        },
        maxResults: {
          type: "INTEGER",
          description: "Maximum messages to return (1-25, default 20).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "read_emails",
    description:
      "Fetch the full body text of up to 6 Gmail messages by their IDs (returned from search_emails) to confirm details like recruiter outreach, interview dates, links, or exact sender requests.",
    parameters: {
      type: "OBJECT",
      properties: {
        ids: {
          type: "ARRAY",
          items: { type: "STRING" },
          description: "Array of Gmail message IDs (max 6).",
        },
      },
      required: ["ids"],
    },
  },
  {
    name: "get_mailbox_stats",
    description:
      "Get exact total and unread message counts for Inbox, Sent, and Drafts.",
    parameters: {
      type: "OBJECT",
      properties: {},
    },
  },
  {
    name: "list_calendar_events",
    description:
      "List Google Calendar events across ANY past and/or future window. For past events like 'last 30 days', set daysBack: 30 (and daysAhead: 0 or 7 as needed). For upcoming events, set daysAhead (or hours).",
    parameters: {
      type: "OBJECT",
      properties: {
        daysBack: {
          type: "INTEGER",
          description:
            "How many days in the PAST to include (0-365, default 0). MUST be set when asked about past meetings, interviews, or prescreens!",
        },
        daysAhead: {
          type: "INTEGER",
          description: "How many days in the FUTURE to include (0-365, default 7).",
        },
        hours: {
          type: "INTEGER",
          description:
            "Optional shortcut for hours ahead when daysAhead is not specified (1-720).",
        },
        includeCancelled: {
          type: "BOOLEAN",
          description: "Whether to include cancelled events (default false).",
        },
      },
    },
  },
  {
    name: "list_drive_files",
    description:
      "List recent Google Drive files or search Drive by file name or full text.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Optional search text for Drive file name or content.",
        },
        maxResults: {
          type: "INTEGER",
          description: "Maximum files to return (1-20, default 10).",
        },
      },
    },
  },
  {
    name: "create_reminder",
    description:
      "Save a persistent reminder that pings the owner in Google Chat on the due date (during the daily check) and shows up in `reminders`. Always call this when the user asks to be reminded about something!",
    parameters: {
      type: "OBJECT",
      properties: {
        text: {
          type: "STRING",
          description: "What to remind the owner about.",
        },
        dueDate: {
          type: "STRING",
          description: "Due date in YYYY-MM-DD format (in the owner's local timezone).",
        },
        dueTime: {
          type: "STRING",
          description: "Optional 24-hour time in HH:MM format (e.g. '15:15').",
        },
      },
      required: ["text", "dueDate"],
    },
  },
  {
    name: "list_reminders",
    description: "List all active reminders.",
    parameters: {
      type: "OBJECT",
      properties: {},
    },
  },
  {
    name: "delete_reminder",
    description: "Delete/complete a reminder by ID, date (YYYY-MM-DD), or text match.",
    parameters: {
      type: "OBJECT",
      properties: {
        match: {
          type: "STRING",
          description: "Reminder ID, date, or substring to match.",
        },
      },
      required: ["match"],
    },
  },
  {
    name: "remember_lesson",
    description:
      "Persist a permanent lesson/rule learned from a user correction or mistake so you NEVER repeat it. Call this whenever the user corrects you, points out something you forgot, or says 'remember ...' / 'never do ...' / 'always do ...'.",
    parameters: {
      type: "OBJECT",
      properties: {
        lesson: {
          type: "STRING",
          description:
            "A short, clear, generalizable rule to follow on future turns (1-2 sentences).",
        },
        category: {
          type: "STRING",
          description: "Short category: calendar, gmail, drafting, links, reminders, timezone, accuracy, or general.",
        },
      },
      required: ["lesson"],
    },
  },
  {
    name: "list_lessons",
    description: "List all saved lessons learned from past mistakes and user corrections.",
    parameters: {
      type: "OBJECT",
      properties: {},
    },
  },
  {
    name: "forget_lesson",
    description: "Remove a saved lesson by ID or substring.",
    parameters: {
      type: "OBJECT",
      properties: {
        match: {
          type: "STRING",
          description: "Lesson ID or matching text.",
        },
      },
      required: ["match"],
    },
  },
  {
    name: "get_writing_style",
    description:
      "Read the cached writing style profile learned from the owner's sent emails.",
    parameters: {
      type: "OBJECT",
      properties: {},
    },
  },
  {
    name: "learn_writing_style",
    description:
      "Analyze the owner's recent sent emails and save an updated writing style profile.",
    parameters: {
      type: "OBJECT",
      properties: {},
    },
  },
  {
    name: "create_draft_reply",
    description:
      "Save a Gmail reply draft (NEVER sends email) on the same thread as an existing email. Only call when the user asks you to draft/create a reply.",
    parameters: {
      type: "OBJECT",
      properties: {
        emailId: {
          type: "STRING",
          description: "The Gmail message ID to reply to.",
        },
        body: {
          type: "STRING",
          description:
            "Plain-text reply body written in the owner's voice (no subject line).",
        },
      },
      required: ["emailId", "body"],
    },
  },
  {
    name: "create_new_draft",
    description:
      "Save a brand-new Gmail draft (NEVER sends email). Only call when the user asks you to draft/create a new email. NEVER guess a recipient's first name from their email address.",
    parameters: {
      type: "OBJECT",
      properties: {
        to: {
          type: "STRING",
          description: "Recipient email address.",
        },
        subject: {
          type: "STRING",
          description: "Email subject line.",
        },
        body: {
          type: "STRING",
          description:
            "Plain-text email body written in the owner's voice. Never invent a name from the email handle; use 'Hi,' if the name isn't explicitly known.",
        },
      },
      required: ["to", "subject", "body"],
    },
  },
];

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

async function executeTool(
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  switch (name) {
    case "search_emails": {
      const query = String(args.query ?? "").trim() || "in:inbox";
      const maxResults = clampInt(args.maxResults, 20, 1, 25);
      const items = await listMailboxMessages(query, maxResults);
      return {
        query,
        count: items.length,
        messages: items.map((m) => ({
          id: m.id,
          threadId: m.threadId,
          from: m.from,
          to: m.to,
          subject: m.subject,
          date: m.date,
          snippet: m.snippet.slice(0, 260),
          unread: m.unread,
          labels: m.labels,
          link: m.link,
        })),
      };
    }
    case "read_emails": {
      const rawIds = Array.isArray(args.ids) ? args.ids : [];
      const ids = rawIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .slice(0, 6);
      if (!ids.length) return { messages: [] };
      const emails = await getMessagesFull(ids);
      return {
        messages: emails.map((e) => ({
          id: e.id,
          from: e.from,
          to: e.to,
          subject: e.subject,
          date: e.date,
          unread: e.unread,
          labels: e.labels,
          body: e.bodyText.slice(0, 2200),
          link: gmailMessageLink(e.id),
        })),
      };
    }
    case "get_mailbox_stats": {
      const stats = await getMailboxStats();
      return { stats };
    }
    case "list_calendar_events": {
      if (!isWorkspaceConfigured()) {
        return { configured: false, events: [] };
      }
      const daysBack = clampInt(args.daysBack, 0, 0, 365);
      const hasDaysAhead = args.daysAhead !== undefined;
      const daysAhead = hasDaysAhead ? clampInt(args.daysAhead, 7, 0, 365) : undefined;
      const hoursAhead =
        !hasDaysAhead && args.hours !== undefined
          ? clampInt(args.hours, 168, 1, 720)
          : undefined;
      const includeCancelled = Boolean(args.includeCancelled);
      const { events, timeMin, timeMax } = await listCalendarEvents({
        daysBack,
        daysAhead: daysAhead ?? (hoursAhead === undefined ? 7 : undefined),
        hoursAhead,
        includeCancelled,
        maxResults: 30,
      });
      return {
        configured: true,
        timezone: config.ownerTimezone,
        timeMin,
        timeMax,
        daysBack,
        count: events.length,
        events: events.map((ev) => ({
          title: ev.title,
          when: formatEventWhen(ev),
          start: ev.start,
          end: ev.end,
          location: ev.location,
          meetLink: ev.meetLink,
          link: ev.link,
          attendees: ev.attendees,
        })),
      };
    }
    case "list_drive_files": {
      if (!isDriveConfigured()) {
        return { configured: false, files: [] };
      }
      const query = typeof args.query === "string" ? args.query.trim() : "";
      const maxResults = clampInt(args.maxResults, 10, 1, 20);
      const files = query
        ? await searchDriveFiles(query, maxResults)
        : await listDriveFiles({ maxResults });
      return {
        configured: true,
        query: query || null,
        count: files.length,
        files: files.map((f) => ({
          name: f.name,
          modifiedTime: f.modifiedTime,
          owner: f.owner,
          shared: f.shared,
          link: f.link,
        })),
      };
    }
    case "create_reminder": {
      const text = String(args.text ?? "").trim();
      const dueDate = String(args.dueDate ?? "").trim();
      const dueTime =
        typeof args.dueTime === "string" && args.dueTime.trim()
          ? args.dueTime.trim()
          : undefined;
      const reminder = await addReminder({ text, dueDate, dueTime });
      return {
        saved: true,
        reminder,
        note: "Saved in persistent storage. It will be sent in your Google Chat daily check on that date and appears in `reminders`.",
      };
    }
    case "list_reminders": {
      const reminders = await listActiveReminders();
      return { count: reminders.length, reminders };
    }
    case "delete_reminder": {
      const match = String(args.match ?? "").trim();
      const removed = await deleteReminder(match);
      return removed ? { deleted: true, removed } : { deleted: false };
    }
    case "remember_lesson": {
      const lesson = String(args.lesson ?? "").trim();
      const category =
        typeof args.category === "string" ? args.category.trim() : "general";
      const result = await addLesson(lesson, {
        category,
        source: "user-correction",
      });
      return { saved: true, ...result };
    }
    case "list_lessons": {
      const lessons = await loadLessons();
      return { count: lessons.length, lessons };
    }
    case "forget_lesson": {
      const match = String(args.match ?? "").trim();
      const removed = await removeLesson(match);
      return removed ? { deleted: true, removed } : { deleted: false };
    }
    case "get_writing_style": {
      const profile = await getCachedWritingStyle();
      return profile ? { learned: true, profile } : { learned: false, profile: null };
    }
    case "learn_writing_style": {
      const profile = await learnWritingStyle();
      return { learned: true, profile };
    }
    case "create_draft_reply": {
      const emailId = String(args.emailId ?? "").trim();
      const body = String(args.body ?? "").trim();
      if (!emailId || !body) {
        return { error: "Both emailId and body are required." };
      }
      const [email] = await getMessagesFull([emailId]);
      if (!email) return { error: `Could not find email ${emailId}.` };
      const draft = await createDraftReply(email, body);
      return {
        saved: true,
        sent: false,
        to: draft.to,
        subject: draft.subject,
        link: draft.link,
      };
    }
    case "create_new_draft": {
      const to = String(args.to ?? "").trim();
      const subject = String(args.subject ?? "").trim();
      const body = String(args.body ?? "").trim();
      if (!to || !subject || !body) {
        return { error: "to, subject, and body are all required." };
      }
      const draft = await createNewDraft({ to, subject, body });
      return {
        saved: true,
        sent: false,
        to: draft.to,
        subject: draft.subject,
        link: draft.link,
      };
    }
    default:
      return { error: `Unknown tool: ${name}` };
  }
}

/** Converts a natural question into a best-effort Gmail query when AI is unavailable. */
export function buildFallbackSearchQuery(question: string): string {
  const lower = question.toLowerCase();
  let timeFilter = "";
  if (/\b(?:last|past)\s+(?:1\s+)?month\b|\b30\s*days?\b/.test(lower)) {
    timeFilter = "newer_than:30d";
  } else if (/\b(?:last|past)\s+(?:1\s+)?week\b|\b7\s*days?\b/.test(lower)) {
    timeFilter = "newer_than:7d";
  } else if (/\b(?:last|past)\s+(\d+)\s*days?\b/.test(lower)) {
    const m = lower.match(/\b(?:last|past)\s+(\d+)\s*days?\b/);
    if (m) timeFilter = `newer_than:${m[1]}d`;
  } else if (/\b(?:last|past)\s+(\d+)\s*months?\b/.test(lower)) {
    const m = lower.match(/\b(?:last|past)\s+(\d+)\s*months?\b/);
    if (m) timeFilter = `newer_than:${m[1]}m`;
  } else if (/\btoday\b/.test(lower)) {
    timeFilter = "newer_than:1d";
  } else if (/\byesterday\b/.test(lower)) {
    timeFilter = "newer_than:2d";
  }

  if (/recruiter|hiring manager|talent acquisition|headhunter|staffing/.test(lower)) {
    const core =
      '(recruiter OR "hiring manager" OR "talent acquisition" OR "talent partner" OR interview OR "reaching out")';
    return [core, timeFilter, "-in:spam", "-in:trash"].filter(Boolean).join(" ");
  }

  const stopWords = new Set([
    "did",
    "any",
    "does",
    "do",
    "is",
    "are",
    "was",
    "were",
    "has",
    "have",
    "had",
    "me",
    "my",
    "i",
    "you",
    "we",
    "in",
    "on",
    "at",
    "for",
    "from",
    "to",
    "of",
    "the",
    "a",
    "an",
    "or",
    "and",
    "last",
    "past",
    "month",
    "months",
    "week",
    "weeks",
    "day",
    "days",
    "today",
    "yesterday",
    "message",
    "messages",
    "email",
    "emails",
    "mail",
    "sent",
    "send",
    "check",
    "find",
    "show",
    "search",
    "about",
    "please",
    "can",
    "could",
    "would",
    "there",
    "anything",
  ]);
  const tokens = lower
    .replace(/[^a-z0-9@._\s-]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length >= 2 && !stopWords.has(word));
  const term = tokens.length ? tokens.slice(0, 6).join(" ") : "in:inbox";
  return [term, timeFilter, "-in:spam", "-in:trash"].filter(Boolean).join(" ");
}

function todayString(): string {
  return new Date().toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: config.ownerTimezone,
  });
}

function buildSystemPrompt(styleText: string, lessonsText: string): string {
  const todayIso = localDateKey(new Date(), config.ownerTimezone);
  return `You are ${config.ownerName}'s personal AI assistant inside Google Chat (${config.ownerEmail}).
Today's date is ${todayString()} (${todayIso}, ${config.ownerTimezone}).

You have live tools for Gmail (entire inbox, sent, drafts), Google Calendar (PAST and FUTURE events), Google Drive, persistent reminders, persistent learned lessons, ${config.ownerName}'s writing style, and Gmail draft creation (you NEVER send or delete emails).

CRITICAL RULES:
- Whenever the user asks about their emails, messages, recruiters, hiring managers, jobs, interviews, prescreens, meetings, calendar, reminders, or Drive files, call the relevant tools BEFORE answering.
- NEVER say "Let me check..." or "I'll look..." without calling a tool and reporting the real results in the final reply.
- For **past** meetings/interviews/prescreens (e.g. "last 30 days", "did I attend"), ALWAYS call \`list_calendar_events\` with \`daysBack\` (e.g. \`daysBack: 30, daysAhead: 7, includeCancelled: true\`) AND cross-check Gmail with \`search_emails\`. Never state there were no past meetings without checking BOTH past Calendar and Gmail.
- For broad email questions like "did any recruiter or hiring manager message me in last 1 month", ALWAYS include topic keywords in \`search_emails\` with Gmail relative date filters (\`newer_than:30d\`, NOT manual \`after:YYYY/MM/DD\` dates!):
  1. \`(recruiter OR "hiring manager" OR "talent acquisition" OR "talent partner" OR staffing OR headhunter OR interview OR "reaching out") newer_than:30d -in:spam -in:trash\`
  2. If dominated by automated job alerts, run a second search with \`-from:jobalerts-noreply -from:noreply\`.
  If snippets aren't clear, call \`read_emails\` on the top promising ones. Clearly separate **real human recruiter / hiring manager outreach** from automated job-board digests.
- When citing emails or Drive files, link the **email subject** or **file name** directly using the exact \`https://...\` URL returned by the tool: \`[Subject](https://mail.google.com/...)\` or \`[File name](https://drive.google.com/...)\`. Do NOT use \`mailto:\` links instead of the Gmail link.
- **Reminders**: You DO have a real \`create_reminder\` tool! When the user says "remind me on <date>" (even briefly right after discussing an event/email), use the recent conversation context to figure out what it's about, call \`create_reminder\` with \`dueDate\` in \`YYYY-MM-DD\` format (relative to today ${todayIso}), and confirm the exact reminder saved (noting you'll ping them in Google Chat on that date during the daily check).
- **Self-improvement**: Whenever the user corrects you, points out something you missed ("you forgot..."), or gives a standing rule ("remember...", "never...", "always..."), fix the answer using live tools AND call \`remember_lesson\` to save a concise generalizable rule so you never repeat the mistake. Confirm briefly that you saved the lesson.
- Only call \`create_draft_reply\` or \`create_new_draft\` when the user explicitly asks to draft or create an email/reply. NEVER invent a recipient's first name from their email address.
${lessonsText ? `\nLESSONS LEARNED FROM PAST MISTAKES (follow strictly on every turn):\n${lessonsText}\n` : ""}${styleText ? `\n${config.ownerName}'s learned writing voice (use this when drafting emails):\n${styleText}\n` : ""}
Keep answers concise, clear, scannable, and formatted for Google Chat (*bold*, bullet points, clickable links).`;
}

/**
 * Runs a grounded, tool-calling assistant turn against live Gmail, Calendar
 * (past + future), Drive, reminders, persistent lessons, and recent chat history.
 */
export async function runAgentChat(
  question: string,
  channelId?: string,
): Promise<string> {
  const [style, lessons, history] = await Promise.all([
    getCachedWritingStyle().catch(() => null),
    loadLessons().catch(() => []),
    loadConversationHistory(channelId),
  ]);
  const styleText = style ? stylePromptText(style) : "";
  const lessonsText = formatLessonsForPrompt(lessons);
  const system = buildSystemPrompt(styleText, lessonsText);

  const contents: GeminiContent[] = [
    ...history.map((turn) => ({
      role: turn.role,
      parts: [{ text: turn.text }],
    })),
    { role: "user", parts: [{ text: question }] },
  ];

  let preferredModel: string | undefined;
  let calledAnyTool = false;
  let finalReply: string | null = null;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const step = await geminiToolStep({
      system,
      contents,
      tools: TOOL_DECLARATIONS,
      temperature: 0.15,
      preferredModel,
    });
    if (!step) break;
    preferredModel = step.model;

    const modelContent = step.content;
    const functionCalls = modelContent.parts.filter(
      (part): part is { functionCall: { id?: string; name: string; args?: Record<string, unknown> } } =>
        Boolean(part.functionCall?.name),
    );

    if (!functionCalls.length) {
      const text = modelContent.parts
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("")
        .trim();
      if (text) {
        finalReply = text;
        break;
      }
      break;
    }

    calledAnyTool = true;
    // Replay the exact model content so thoughtSignature/ids stay intact.
    contents.push(modelContent);

    const responseParts = await Promise.all(
      functionCalls.map(async ({ functionCall }) => {
        try {
          const result = await executeTool(
            functionCall.name,
            functionCall.args ?? {},
          );
          return {
            functionResponse: {
              ...(functionCall.id ? { id: functionCall.id } : {}),
              name: functionCall.name,
              response: result,
            },
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`Tool ${functionCall.name} failed:`, error);
          return {
            functionResponse: {
              ...(functionCall.id ? { id: functionCall.id } : {}),
              name: functionCall.name,
              response: { error: message },
            },
          };
        }
      }),
    );

    contents.push({ role: "user", parts: responseParts });
  }

  if (finalReply) {
    await appendConversationHistory(channelId, question, finalReply);
    return finalReply;
  }

  // Fallback: execute a real Gmail search so the user never gets an empty promise.
  try {
    const query = buildFallbackSearchQuery(question);
    const items = await listMailboxMessages(query, 15);
    if (!calledAnyTool || items.length) {
      const reply = formatMailboxList({ folder: "all", items, query });
      await appendConversationHistory(channelId, question, reply);
      return reply;
    }
  } catch (error) {
    console.error("Agent fallback search failed:", error);
  }

  return "I tried searching your mailbox, but the AI service is temporarily busy. Please try again in a moment, or run `search <keywords>` directly (for example: `search hiring manager`).";
}
