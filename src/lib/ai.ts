import { config } from "@/lib/config";
import type {
  EmailAnalysis,
  EmailMessage,
  InboxAnalysis,
  WritingStyleProfile,
} from "@/lib/types";

const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

// Short per-instance cooldown so repeated requests skip temporarily overloaded
// or rate-limited models and still automatically retry the best model once it recovers.
const modelCooldownUntil = new Map<string, number>();

export function markModelUnavailable(model: string, status?: number): void {
  const ttlMs = status === 429 ? 10 * 60_000 : 3 * 60_000;
  modelCooldownUntil.set(model, Date.now() + ttlMs);
}

export function clearModelCooldown(model: string): void {
  modelCooldownUntil.delete(model);
}

export function orderedCandidateModels(
  models: string[],
  preferredModel?: string,
  now = Date.now(),
): string[] {
  const unique = [
    ...new Set([preferredModel, ...models].filter((m): m is string => Boolean(m))),
  ];
  const healthy: string[] = [];
  const cooling: string[] = [];
  for (const model of unique) {
    const until = modelCooldownUntil.get(model) ?? 0;
    if (until > now) cooling.push(model);
    else healthy.push(model);
  }
  return [...healthy, ...cooling];
}

export interface GeminiOptions {
  system: string;
  prompt: string;
  json?: boolean;
  temperature?: number;
}

function getGeminiKey(): string | null {
  const key = process.env.GEMINI_API_KEY;
  return key && key.trim() ? key.trim() : null;
}

function candidateModels(): string[] {
  return [
    ...new Set([config.geminiModel, ...config.geminiFallbackModels].filter(Boolean)),
  ];
}

function modelTimeoutMs(model: string, interactive = false): number {
  if (/flash-lite/.test(model)) return interactive ? 20_000 : 45_000;
  if (interactive) return 6_000;
  // Non-lite preview/latest models sometimes queue under heavy demand;
  // fail over quickly to the next best available free model.
  return 12_000;
}

async function geminiRequest(
  model: string,
  key: string,
  options: GeminiOptions,
): Promise<string | null> {
  try {
    const res = await fetch(
      `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: options.system }] },
          contents: [{ role: "user", parts: [{ text: options.prompt }] }],
          generationConfig: {
            temperature: options.temperature ?? 0.2,
            ...(options.json ? { responseMimeType: "application/json" } : {}),
          },
        }),
        signal: AbortSignal.timeout(modelTimeoutMs(model)),
      },
    );
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error(
        `Gemini ${model} request failed (${res.status}): ${body.slice(0, 300)}`,
      );
      if (res.status === 429 || res.status >= 500) {
        markModelUnavailable(model, res.status);
      }
      return null;
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();
    if (text) clearModelCooldown(model);
    return text || null;
  } catch (error) {
    console.error(`Gemini ${model} request error:`, error);
    markModelUnavailable(model);
    return null;
  }
}

export interface GeminiToolDeclaration {
  name: string;
  description: string;
  parameters: {
    type: "OBJECT";
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
  };
}

export interface GeminiPart {
  text?: string;
  functionCall?: {
    id?: string;
    name: string;
    args?: Record<string, unknown>;
  };
  functionResponse?: {
    id?: string;
    name: string;
    response: Record<string, unknown>;
  };
  [key: string]: unknown;
}

export interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

/**
 * Runs one step of Gemini function-calling, returning the raw `content` object
 * (preserving thoughtSignature and tool call IDs for multi-turn replay) plus
 * which model answered so later steps in the same turn can skip 503'ing models.
 */
export async function geminiToolStep(options: {
  system: string;
  contents: GeminiContent[];
  tools: GeminiToolDeclaration[];
  temperature?: number;
  preferredModel?: string;
}): Promise<{ content: GeminiContent; model: string } | null> {
  const key = getGeminiKey();
  if (!key) return null;
  const models = orderedCandidateModels(candidateModels(), options.preferredModel);

  for (const model of models) {
    try {
      const res = await fetch(
        `${GEMINI_ENDPOINT}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: options.system }] },
            contents: options.contents,
            tools: [{ functionDeclarations: options.tools }],
            generationConfig: {
              temperature: options.temperature ?? 0.2,
            },
          }),
          signal: AbortSignal.timeout(modelTimeoutMs(model, true)),
        },
      );
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        console.error(
          `Gemini tool ${model} failed (${res.status}): ${body.slice(0, 300)}`,
        );
        if (res.status === 429 || res.status >= 500) {
          markModelUnavailable(model, res.status);
        }
        continue;
      }
      const data = (await res.json()) as {
        candidates?: Array<{ content?: GeminiContent }>;
      };
      const content = data.candidates?.[0]?.content;
      if (content?.parts?.length) {
        clearModelCooldown(model);
        return { content, model };
      }
    } catch (error) {
      console.error(`Gemini tool ${model} error:`, error);
      markModelUnavailable(model);
    }
  }
  return null;
}

export async function geminiGenerate(options: GeminiOptions): Promise<string | null> {
  const key = getGeminiKey();
  if (!key) return null;
  for (const model of orderedCandidateModels(candidateModels())) {
    const text = await geminiRequest(model, key, options);
    if (text) return text;
  }
  return null;
}

export function extractJson(text: string): unknown | null {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const candidates = [cleaned];
  const firstObj = cleaned.indexOf("{");
  const lastObj = cleaned.lastIndexOf("}");
  if (firstObj >= 0 && lastObj > firstObj) candidates.push(cleaned.slice(firstObj, lastObj + 1));
  const firstArr = cleaned.indexOf("[");
  const lastArr = cleaned.lastIndexOf("]");
  if (firstArr >= 0 && lastArr > firstArr) candidates.push(cleaned.slice(firstArr, lastArr + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next
    }
  }
  return null;
}

function firstName(from: string): string {
  const display = from.replace(/<[^>]+>/g, "").replace(/"/g, "").trim();
  const name = display.split(/[\s,]+/)[0];
  if (!name || /@/.test(name)) return "there";
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function isAutomatedSender(email: EmailMessage): boolean {
  const from = `${email.fromEmail} ${email.from}`.toLowerCase();
  return /no-?reply|do-?not-?reply|notifications?@|newsletter|marketing|mailer|@.*\.(mail|sendgrid|mailchimp)/.test(
    from,
  );
}

const IMPORTANT_PATTERNS = [
  /urgent/i,
  /asap/i,
  /action required/i,
  /deadline/i,
  /due (today|tomorrow|soon|by)/i,
  /invoice/i,
  /payment/i,
  /contract/i,
  /offer letter/i,
  /\binterview(s|ing)?\b/i,
  /\b(invitation to (interview|apply)|schedule (a|an|your) (call|interview|assessment))\b/i,
  /\b(assessment|take[- ]home|codesignal|hackerrank)\b/i,
  /\b(recruiter|hiring manager|next round|final round|onsite)\b/i,
  /\bjob offer\b/i,
  /security alert/i,
  /suspicious/i,
  /unauthorized/i,
  /verify your/i,
  /password/i,
  /approval/i,
  /sign(ed|ature)?\b/i,
  /rsvp/i,
  /important/i,
  /final notice/i,
  /overdue/i,
  /refund/i,
  /tax/i,
];

const REQUEST_PATTERNS = [
  /\?/,
  /\bcan you\b/i,
  /\bcould you\b/i,
  /\bwould you\b/i,
  /\bplease\b/i,
  /\bneed (you|your)\b/i,
  /\blet me know\b/i,
  /\bget back to (me|us)\b/i,
  /\breview\b/i,
  /\bconfirm\b/i,
  /\bapprove\b/i,
  /\bschedule\b/i,
  /\bmeeting\b/i,
  /\brespond\b/i,
];

function fallbackSuggestedReply(email: EmailMessage): string {
  return `Hi ${firstName(email.from)},\n\nThanks for reaching out about "${email.subject}". I've seen your note and will follow up with you shortly.\n\nBest,\n${config.ownerName}`;
}

export function heuristicAnalysis(email: EmailMessage): EmailAnalysis {
  const text = `${email.subject}\n${email.snippet}\n${email.bodyText}`;
  const automated = isAutomatedSender(email);
  let score = 2;
  let reason = "Direct email";

  if (IMPORTANT_PATTERNS.some((re) => re.test(text))) {
    score += 2;
    reason = "Contains time-sensitive or actionable language";
  } else if (REQUEST_PATTERNS.some((re) => re.test(text)) && !automated) {
    score += 1;
    reason = "Looks like a direct request";
  }
  if (!automated) score += 1;
  else score -= 1;
  if (email.labels.includes("IMPORTANT")) score += 1;

  const priority = Math.max(1, Math.min(5, score));
  const important = priority >= 4;
  const needsReply =
    !automated &&
    (REQUEST_PATTERNS.some((re) => re.test(text)) || important) &&
    !/newsletter|digest|unsubscribe/i.test(text);

  const sentences = `${email.snippet || email.bodyText}`
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+/)
    .slice(0, 2)
    .join(" ");
  const summary = sentences
    ? sentences.slice(0, 220)
    : `${email.from} emailed about "${email.subject}".`;

  let category = "other";
  if (/invoice|payment|receipt|bill|refund|bank|tax|finance/i.test(text)) category = "finance";
  else if (/security|password|verify|login|alert/i.test(text)) category = "security";
  else if (/meeting|schedule|calendar|invite|rsvp|call/i.test(text)) category = "scheduling";
  else if (/job|interview|offer|resume|recruit|role|position/i.test(text)) category = "work";
  else if (/newsletter|digest|unsubscribe|promotion/i.test(text)) category = "newsletter";
  else if (!automated) category = "personal";

  return {
    id: email.id,
    important,
    priority,
    category,
    summary,
    needsReply,
    suggestedReply: needsReply ? fallbackSuggestedReply(email) : "",
    reason,
  };
}

export function fallbackInboxAnalysis(emails: EmailMessage[]): InboxAnalysis {
  const analyses = emails.map(heuristicAnalysis);
  const importantCount = analyses.filter((a) => a.important).length;
  const overview = emails.length
    ? `You have ${emails.length} unread email${emails.length === 1 ? "" : "s"} in your inbox — ${importantCount} look${importantCount === 1 ? "s" : ""} important.`
    : "Your inbox is clear — no unread emails in the last couple of days.";
  return { overview, emails: analyses, usedAi: false };
}

function clampPriority(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 3;
  return Math.max(1, Math.min(5, Math.round(n)));
}

/** Renders a learned writing-style profile for injection into AI prompts. */
export function stylePromptText(profile: WritingStyleProfile): string {
  const lines: string[] = [];
  if (profile.summary) lines.push(`Style summary: ${profile.summary}`);
  if (profile.tone) lines.push(`Tone: ${profile.tone}`);
  if (profile.sentenceLength) lines.push(`Sentence length: ${profile.sentenceLength}`);
  if (profile.greetings.length) {
    lines.push(`Typical greetings: ${profile.greetings.join(" | ")}`);
  }
  if (profile.signOffs.length) {
    lines.push(`Typical sign-offs: ${profile.signOffs.join(" | ")}`);
  }
  if (profile.formatting.length) {
    lines.push(`Formatting habits: ${profile.formatting.join("; ")}`);
  }
  if (profile.vocabulary.length) {
    lines.push(`Words/phrases they commonly use: ${profile.vocabulary.join(", ")}`);
  }
  if (profile.quirks.length) {
    lines.push(`Quirks to mirror: ${profile.quirks.join("; ")}`);
  }
  if (profile.samplePhrases.length) {
    lines.push(
      `Example phrasing from their sent emails:\n${profile.samplePhrases
        .map((phrase) => `- "${phrase}"`)
        .join("\n")}`,
    );
  }
  if (profile.avoid.length) {
    lines.push(`Avoid: ${profile.avoid.join("; ")}`);
  }
  return lines.join("\n");
}

export async function analyzeEmails(
  emails: EmailMessage[],
  workspaceContext?: string,
  styleProfile?: WritingStyleProfile | null,
): Promise<InboxAnalysis> {
  if (!emails.length) return fallbackInboxAnalysis(emails);
  const fallback = fallbackInboxAnalysis(emails);
  const key = getGeminiKey();
  if (!key) return fallback;
  const styleBlock = styleProfile
    ? stylePromptText(styleProfile)
    : "";

  const emailBlocks = emails
    .map(
      (e, i) =>
        `EMAIL ${i + 1}
id: ${e.id}
from: ${e.from}
subject: ${e.subject}
date: ${e.date}
gmail labels: ${e.labels.join(", ")}
snippet: ${e.snippet}
body: ${(e.bodyText || e.snippet).slice(0, 1100)}`,
    )
    .join("\n\n---\n\n");

  const system = `You are ${config.ownerName}'s executive email assistant. You analyze unread inbox emails, spot what truly matters, and draft helpful replies in ${config.ownerName}'s voice. Be practical and concise. Never invent facts that are not in the email.`;

  const prompt = `Analyze these ${emails.length} unread inbox emails for ${config.ownerName} (${config.ownerEmail}).
${workspaceContext ? `\nAdditional Google Workspace context (calendar events and recent Drive files) — mention anything time-sensitive from it in the overview if relevant, but only analyze the emails in the emails list:\n${workspaceContext}\n` : ""}${
    styleBlock
      ? `\n${config.ownerName}'s writing style, learned from their sent emails — write every suggestedReply in this voice:\n${styleBlock}\n`
      : ""
  }
Return ONLY JSON matching this exact shape:
{
  "overview": "1-2 sentence plain-text summary of the inbox and what needs attention",
  "emails": [
    {
      "id": "email id exactly as given",
      "important": true,
      "priority": 5,
      "category": "work|finance|security|personal|scheduling|notification|newsletter|other",
      "summary": "1-2 sentence plain-text summary of what the sender wants",
      "needsReply": true,
      "suggestedReply": "A complete ready-to-save reply email body in ${config.ownerName}'s voice, ${
        styleBlock
          ? "using their typical greeting and sign-off."
          : `signed 'Best,\\n${config.ownerName}'.`
      } Empty string if needsReply is false.",
      "reason": "short reason why this is or isn't important"
    }
  ]
}

Rules:
- priority is 1-5 (5 = urgent/time-sensitive, 4 = important, 1-3 = low priority).
- important = true only for emails that deserve ${config.ownerName}'s attention soon (direct asks, deadlines, money, security, interview invites and recruiting opportunities, personal notes). Interview invitations, recruiter outreach, assessments and job offers are high priority. Newsletters, automated digests, and routine notifications are not important.
- needsReply = true only when a human reply from ${config.ownerName} makes sense. Do not draft replies to newsletters, automated alerts, or no-reply addresses.
- suggestedReply must sound like ${config.ownerName} actually writes: follow the learned writing style above when provided (greeting, tone, rhythm, sign-off, word choice). It must not include a subject line, placeholders like [Name], or markdown. Keep it 2-5 sentences, polite, specific to the email.
- Include one entry for every email id.
- Escape newlines as \\n inside JSON strings.

Emails:

${emailBlocks}`;

  const response = await geminiGenerate({ system, prompt, json: true, temperature: 0.2 });
  if (!response) return fallback;
  const parsed = extractJson(response);
  if (!parsed || typeof parsed !== "object") return fallback;

  const obj = parsed as { overview?: unknown; emails?: unknown };
  const rawEmails = Array.isArray(obj.emails)
    ? (obj.emails as Array<Record<string, unknown>>)
    : Array.isArray(parsed)
      ? (parsed as Array<Record<string, unknown>>)
      : [];
  if (!rawEmails.length) return fallback;

  const byId = new Map(rawEmails.map((item) => [String(item.id ?? ""), item]));
  let matched = 0;
  const analyses: EmailAnalysis[] = emails.map((email, index) => {
    const item = byId.get(email.id) ?? rawEmails[index];
    if (!item) return fallback.emails[index];
    matched += 1;
    const priority = clampPriority(item.priority);
    const important = typeof item.important === "boolean" ? item.important : priority >= 4;
    const needsReply = Boolean(item.needsReply);
    const suggestedReply =
      needsReply && typeof item.suggestedReply === "string" && item.suggestedReply.trim()
        ? item.suggestedReply.trim()
        : needsReply
          ? fallbackSuggestedReply(email)
          : "";
    return {
      id: email.id,
      important,
      priority,
      category: typeof item.category === "string" ? item.category : "other",
      summary:
        typeof item.summary === "string" && item.summary.trim()
          ? item.summary.trim()
          : fallback.emails[index].summary,
      needsReply,
      suggestedReply,
      reason: typeof item.reason === "string" ? item.reason : undefined,
    };
  });

  if (!matched) return fallback;
  const overview =
    typeof obj.overview === "string" && obj.overview.trim()
      ? obj.overview.trim()
      : fallback.overview;
  return { overview, emails: analyses, usedAi: true };
}

export function cleanDraftText(text: string): string {
  return text
    .replace(/^```[a-z]*\s*/i, "")
    .replace(/```\s*$/i, "")
    .replace(/^subject:.*\n+/i, "")
    .trim();
}

export async function draftReplyForEmail(
  email: EmailMessage,
  instruction?: string,
  styleProfile?: WritingStyleProfile | null,
  lessonsText?: string,
): Promise<{ body: string; usedAi: boolean }> {
  const styleBlock = styleProfile ? stylePromptText(styleProfile) : "";
  const system = `You write email replies on behalf of ${config.ownerName} (${config.ownerEmail}) so they sound exactly like ${config.ownerName} wrote them. ${
    styleBlock
      ? `Mirror this writing style learned from ${config.ownerName}'s own sent emails:\n${styleBlock}\n`
      : "Sound natural, warm, and concise."
  }${lessonsText ? `\nRules learned from past corrections (follow strictly):\n${lessonsText}\n` : ""} Output only the reply body text (no subject, no markdown, no placeholders). Use the learned greeting and sign-off patterns when available; otherwise sign off with "Best,\\n${config.ownerName}" unless a different sign-off is clearly requested.`;
  const prompt = `Draft a reply to this email in ${config.ownerName}'s voice.

From: ${email.from}
Subject: ${email.subject}
Date: ${email.date}
Body:
${(email.bodyText || email.snippet).slice(0, 4000)}

${instruction ? `Extra instructions from ${config.ownerName}: ${instruction}` : "Write a sensible, helpful reply that moves the conversation forward."}`;
  const response = await geminiGenerate({ system, prompt, temperature: 0.4 });
  if (response) {
    const body = cleanDraftText(response);
    if (body) return { body, usedAi: true };
  }
  return { body: fallbackSuggestedReply(email), usedAi: false };
}

export async function composeEmailDraft(options: {
  to: string;
  instructions: string;
  styleProfile?: WritingStyleProfile | null;
  lessonsText?: string;
}): Promise<{ to: string; subject: string; body: string; usedAi: boolean }> {
  const styleBlock = options.styleProfile
    ? stylePromptText(options.styleProfile)
    : "";
  const system = `You write complete email drafts for ${config.ownerName} (${config.ownerEmail}) in ${config.ownerName}'s own voice. ${
    styleBlock
      ? `Mirror this writing style learned from ${config.ownerName}'s own sent emails:\n${styleBlock}\n`
      : ""
  }${options.lessonsText ? `\nRules learned from past corrections (follow strictly):\n${options.lessonsText}\n` : ""}CRITICAL: NEVER invent or guess a recipient's first name from their email address (for example, do NOT turn "indakhilsarma@gmail.com" into "Indu"). If no recipient name is explicitly given, greet with "Hi," or "Hi there,". If the user specifies an exact subject (e.g. "subject hi test"), use that exact subject. Output ONLY JSON with {"subject": "...", "body": "..."} where body is plain text, concise and ready to send, matching ${config.ownerName}'s greeting and sign-off habits. No placeholders.`;
  const prompt = `Write an email draft in ${config.ownerName}'s voice.
Recipient: ${options.to}
What it should say: ${options.instructions}`;
  const response = await geminiGenerate({ system, prompt, json: true, temperature: 0.4 });
  if (response) {
    const parsed = extractJson(response) as { subject?: unknown; body?: unknown } | null;
    if (
      parsed &&
      typeof parsed.subject === "string" &&
      typeof parsed.body === "string" &&
      parsed.subject.trim() &&
      parsed.body.trim()
    ) {
      return {
        to: options.to,
        subject: parsed.subject.trim(),
        body: cleanDraftText(parsed.body),
        usedAi: true,
      };
    }
  }
  const shortTopic = options.instructions.replace(/\s+/g, " ").trim().slice(0, 60);
  const subject = shortTopic
    ? shortTopic.charAt(0).toUpperCase() + shortTopic.slice(1)
    : "Quick note";
  return {
    to: options.to,
    subject,
    body: `Hi,\n\n${options.instructions.trim()}\n\nBest,\n${config.ownerName}`,
    usedAi: false,
  };
}

export async function assistantReply(question: string): Promise<string> {
  const system = `You are ${config.ownerName}'s friendly personal assistant inside Google Chat. You help with Gmail, Google Calendar and Google Drive. You CAN:
- read the ENTIRE mailbox: all inbox, sent, and drafts messages (not just unread), and search any Gmail query
- create Gmail drafts whenever asked: reply drafts and brand-new emails (you NEVER send email; everything is saved as a draft)
- write drafts in ${config.ownerName}'s own voice, learned by analyzing their sent emails
- check Google Calendar (next 48 hours) and list or search Google Drive files
- send daily briefings and important-email/calendar alerts
Never say you cannot read all emails or cannot create drafts — you can. Keep answers short and plain text. If the user asks how to do something, give the exact command: "read all my emails", "inbox", "sent", "drafts", "search <query>", "learn my voice", "my writing style", "draft a reply to <sender|email|latest> [about ...]", "draft an email to <address> about <topic>", "calendar", "drive [search <query>]", "brief me", "important", "status", "help".`;
  const response = await geminiGenerate({
    system,
    prompt: `User message: ${question}`,
    temperature: 0.5,
  });
  return (
    response ??
    `Yes — here's what I can do:\n\n• *read all my emails* — entire inbox, sent, and drafts\n• *inbox* / *sent* / *drafts* — list messages with links\n• *search <query>* — search your whole mailbox\n• *learn my voice* — study your sent emails and learn your writing style\n• *draft a reply to <sender/email/latest>* — reply draft in your voice (saved, never sent)\n• *draft an email to <address> about <topic>* — new draft in your voice\n• *calendar* — next 48 hours\n• *drive* / *search drive <query>* — list or search Drive files\n• *brief me* / *important* — daily briefing and alerts\n• *status* / *help* — setup and commands`
  );
}
