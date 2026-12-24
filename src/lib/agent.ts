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
import { getCachedWritingStyle, learnWritingStyle } from "@/lib/voice";
import {
  isWorkspaceConfigured,
  listDriveFiles,
  listUpcomingEvents,
  searchDriveFiles,
} from "@/lib/workspace";

const MAX_TOOL_ROUNDS = 5;

const TOOL_DECLARATIONS: GeminiToolDeclaration[] = [
  {
    name: "search_emails",
    description:
      'Search the owner\'s entire Gmail mailbox (inbox, sent, drafts, or any label). Use real Gmail search syntax like: `(recruiter OR "hiring manager" OR "talent acquisition" OR interview) newer_than:30d`, `in:inbox`, `in:sent`, `in:drafts`, `from:someone@company.com`, `subject:offer`, `after:2026/11/23`. By default exclude spam/trash unless asked.',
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
      "List upcoming Google Calendar events starting now. Default window is 168 hours (7 days), max 720 hours (30 days).",
    parameters: {
      type: "OBJECT",
      properties: {
        hours: {
          type: "INTEGER",
          description: "Number of hours ahead to check (1-720, default 168).",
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
      "Save a brand-new Gmail draft (NEVER sends email). Only call when the user asks you to draft/create a new email.",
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
          description: "Plain-text email body written in the owner's voice.",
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
      const hours = clampInt(args.hours, 168, 1, 720);
      const events = await listUpcomingEvents({ hours, maxResults: 20 });
      return {
        configured: true,
        hours,
        count: events.length,
        events: events.map((ev) => ({
          title: ev.title,
          when: formatEventWhen(ev),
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
    timeZone: "America/New_York",
  });
}

function buildSystemPrompt(styleText: string): string {
  return `You are ${config.ownerName}'s personal AI assistant inside Google Chat (${config.ownerEmail}).
Today's date is ${todayString()} (America/New_York).

You have live tools to access Gmail (entire inbox, sent, drafts), Google Calendar, Google Drive, ${config.ownerName}'s writing style, and Gmail draft creation (you NEVER send or delete emails).

CRITICAL RULES:
- Whenever the user asks about their emails, messages, recruiters, hiring managers, jobs, interviews, senders, sent mail, drafts, calendar, or Drive files, you MUST call the relevant tools BEFORE answering.
- NEVER say "Let me check..." or "I'll look..." without actually calling a tool and reporting the real results in the final reply.
- NEVER guess or hallucinate dates, counts, emails, senders, or subjects. Always prefer Gmail's relative date filters (\`newer_than:30d\`, \`newer_than:7d\`, \`newer_than:1d\`) instead of computing \`after:YYYY/MM/DD\` dates manually. If you must use a calendar year, today is ${todayString()}.
- For broad questions like "did any recruiter or hiring manager message me in last 1 month", ALWAYS include topic keywords in \`search_emails\` (do NOT search by date alone — that only returns the newest 20 unrelated emails!). Run targeted searches such as:
  1. \`(recruiter OR "hiring manager" OR "talent acquisition" OR "talent partner" OR staffing OR headhunter OR interview OR "reaching out") newer_than:30d -in:spam -in:trash\`
  2. If that looks dominated by automated job alerts (LinkedIn/Indeed/Glassdoor/ZipRecruiter), run a second search excluding them: \`(recruiter OR "hiring manager" OR "talent acquisition" OR interview OR "next steps" OR "phone screen" OR "coding assessment") newer_than:30d -from:jobalerts-noreply -from:noreply -in:spam -in:trash\`
  If snippets aren't clear, call \`read_emails\` on the top promising ones. Clearly separate **real human recruiter / hiring manager outreach** from automated job-board digests.
- When citing emails or Drive files, link the **email subject** or **file name** directly using the exact \`https://...\` URL returned by the tool: \`[Subject](https://mail.google.com/...)\` or \`[File name](https://drive.google.com/...)\`. Do NOT use \`mailto:\` links instead of the Gmail link.
- Only call \`create_draft_reply\` or \`create_new_draft\` when the user explicitly asks to draft or create an email/reply.
${styleText ? `\n${config.ownerName}'s learned writing voice (use this when drafting emails):\n${styleText}\n` : ""}
Keep answers concise, clear, scannable, and formatted for Google Chat (*bold*, bullet points, clickable links).`;
}

/**
 * Runs a grounded, tool-calling assistant turn against live Gmail, Calendar,
 * and Drive. Falls back to a real Gmail search if Gemini is unavailable.
 */
export async function runAgentChat(question: string): Promise<string> {
  const style = await getCachedWritingStyle().catch(() => null);
  const styleText = style ? stylePromptText(style) : "";
  const system = buildSystemPrompt(styleText);
  const contents: GeminiContent[] = [
    { role: "user", parts: [{ text: question }] },
  ];

  let preferredModel: string | undefined;
  let calledAnyTool = false;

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
      if (text) return text;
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

  // Fallback: execute a real Gmail search so the user never gets an empty promise.
  try {
    const query = buildFallbackSearchQuery(question);
    const items = await listMailboxMessages(query, 15);
    if (!calledAnyTool || items.length) {
      return formatMailboxList({ folder: "all", items, query });
    }
  } catch (error) {
    console.error("Agent fallback search failed:", error);
  }

  return "I tried searching your mailbox, but the AI service is temporarily busy. Please try again in a moment, or run `search <keywords>` directly (for example: `search hiring manager`).";
}
