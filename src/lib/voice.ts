import { extractJson, geminiGenerate } from "@/lib/ai";
import { config } from "@/lib/config";
import { getSentEmailsForStyle } from "@/lib/gmail";
import { stateGet, stateSet } from "@/lib/state";
import type { EmailMessage, WritingStyleProfile } from "@/lib/types";

export const WRITING_STYLE_KEY = "assistant:writing_style";
const STYLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SAMPLES = 25;
const MAX_SAMPLE_CHARS = 600;

function asStringArray(value: unknown, limit = 8): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, limit);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** Strips quoted reply chains so we analyze what Akhil actually wrote. */
export function cleanSentBody(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^>/.test(trimmed)) continue;
    if (/^On .+ wrote:$/i.test(trimmed)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(trimmed)) break;
    if (/^From:\s.+/i.test(trimmed) && kept.length > 0) break;
    kept.push(line);
  }
  return kept.join("\n").trim();
}

function stripSignature(body: string): string {
  return body.replace(/^--\s*$/gm, "").trim();
}

function heuristicProfile(samples: EmailMessage[]): WritingStyleProfile {
  const bodies = samples
    .map((sample) => stripSignature(cleanSentBody(sample.bodyText)))
    .filter((body) => body.length >= 20);
  const greetingCounts = new Map<string, number>();
  const signOffCounts = new Map<string, number>();
  let sentences = 0;
  let words = 0;

  for (const body of bodies) {
    const lines = body
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    const first = lines[0];
    const greeting = first.match(
      /^(hi|hey|hello|dear|good morning|good afternoon|good evening)\b[^.!?\n]{0,30}[,!]?/i,
    );
    if (greeting) {
      const key = greeting[0].replace(/\s+/g, " ").trim();
      greetingCounts.set(key, (greetingCounts.get(key) ?? 0) + 1);
    }
    for (const line of lines.slice(-3)) {
      const signOff = line.match(
        /^(best|thanks|thank you|regards|best regards|warm regards|cheers|sincerely|talk soon|take care)\b[^.!?\n]{0,20}[,!]?/i,
      );
      if (signOff) {
        const key = signOff[0].replace(/\s+/g, " ").trim();
        signOffCounts.set(key, (signOffCounts.get(key) ?? 0) + 1);
      }
    }
    const stripped = first.replace(/^(hi|hey|hello|dear)\b[^,!]*[,!]?/i, "").trim();
    const text = stripped || body;
    const split = text.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 2);
    sentences += Math.max(1, split.length);
    words += text.split(/\s+/).length;
  }

  const top = (counts: Map<string, number>, limit = 4) =>
    [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([value]) => value);
  const avgWordsPerSentence = sentences
    ? Math.round(words / sentences)
    : 0;
  const greetings = top(greetingCounts);
  const signOffs = top(signOffCounts);
  const sentenceLength = avgWordsPerSentence
    ? avgWordsPerSentence <= 10
      ? `short (about ${avgWordsPerSentence} words per sentence)`
      : avgWordsPerSentence <= 18
        ? `medium (about ${avgWordsPerSentence} words per sentence)`
        : `long (about ${avgWordsPerSentence} words per sentence)`
    : "varied";

  return {
    summary: `Learned from ${bodies.length} sent email${bodies.length === 1 ? "" : "s"} (basic analysis): ${sentenceLength} sentences.`,
    tone: "natural, direct, and friendly",
    sentenceLength,
    greetings,
    signOffs,
    formatting: [],
    vocabulary: [],
    quirks: [],
    samplePhrases: bodies
      .slice(0, 3)
      .map((body) => stripSignature(cleanSentBody(body)).split("\n")[0].trim())
      .filter((line) => line.length > 3 && line.length < 140),
    avoid: ["corporate jargon", "overly formal filler", "invented facts"],
    sampleCount: bodies.length,
    learnedAt: new Date().toISOString(),
    usedAi: false,
  };
}

function normalizeProfile(
  raw: Record<string, unknown>,
  samples: EmailMessage[],
  fallback: WritingStyleProfile,
): WritingStyleProfile {
  const pickArray = (value: unknown, fallbackValue: string[]) => {
    const list = asStringArray(value);
    return list.length ? list : fallbackValue;
  };
  const summary = asString(raw.summary) || fallback.summary;
  return {
    summary,
    tone: asString(raw.tone) || fallback.tone,
    sentenceLength:
      asString(raw.sentenceLength) || fallback.sentenceLength,
    greetings: pickArray(raw.greetings, fallback.greetings),
    signOffs: pickArray(raw.signOffs, fallback.signOffs),
    formatting: pickArray(raw.formatting, fallback.formatting),
    vocabulary: pickArray(raw.vocabulary, fallback.vocabulary),
    quirks: pickArray(raw.quirks, fallback.quirks),
    samplePhrases: pickArray(raw.samplePhrases, fallback.samplePhrases),
    avoid: pickArray(raw.avoid, fallback.avoid),
    sampleCount: samples.length,
    learnedAt: new Date().toISOString(),
    usedAi: true,
  };
}

export async function getCachedWritingStyle(): Promise<WritingStyleProfile | null> {
  try {
    const profile = await stateGet<WritingStyleProfile>(WRITING_STYLE_KEY);
    if (!profile || typeof profile !== "object" || !profile.summary) return null;
    return profile;
  } catch (error) {
    console.error("Failed to read cached writing style:", error);
    return null;
  }
}

export async function getWritingStyle(options?: {
  refreshIfMissing?: boolean;
}): Promise<WritingStyleProfile | null> {
  const cached = await getCachedWritingStyle();
  if (cached) return cached;
  if (!options?.refreshIfMissing) return null;
  try {
    return await learnWritingStyle();
  } catch (error) {
    console.error("Could not learn writing style on demand:", error);
    return null;
  }
}

/**
 * Reads recent sent mail and builds a structured profile of Akhil's writing
 * voice (greetings, sign-offs, tone, rhythm, vocabulary, quirks), then caches
 * it in Redis so drafts can mirror the voice without re-analyzing every time.
 */
export async function learnWritingStyle(): Promise<WritingStyleProfile> {
  const samples = await getSentEmailsForStyle(MAX_SAMPLES);
  const cleaned = samples
    .map((sample) => ({
      ...sample,
      bodyText: stripSignature(cleanSentBody(sample.bodyText)).slice(
        0,
        MAX_SAMPLE_CHARS,
      ),
    }))
    .filter((sample) => sample.bodyText.trim().length >= 20);
  if (!cleaned.length) {
    throw new Error(
      "I couldn't find any sent emails to learn from. Send a few emails first, then try again.",
    );
  }

  const fallback = heuristicProfile(cleaned);
  const blocks = cleaned
    .map(
      (sample, index) =>
        `SENT EMAIL ${index + 1}
To: ${sample.to}
Subject: ${sample.subject}
Body:
${sample.bodyText}`,
    )
    .join("\n\n---\n\n");

  const system = `You analyze a person's sent emails to capture their real writing voice so an assistant can draft emails that sound like them. Be concrete and evidence-based. Never invent traits that aren't supported by the samples. Return only JSON.`;
  const prompt = `Analyze the writing style of ${config.ownerName} (${config.ownerEmail}) from these ${cleaned.length} sent emails.

Return ONLY JSON with this exact shape:
{
  "summary": "2-3 sentence plain-text description of how ${config.ownerName} writes emails",
  "tone": "tone description",
  "sentenceLength": "short description of sentence length and rhythm",
  "greetings": ["typical greetings they actually use, e.g. Hi <name>,"],
  "signOffs": ["typical sign-offs they actually use"],
  "formatting": ["formatting habits, e.g. short paragraphs, no bullet points, lowercase sign-off"],
  "vocabulary": ["recurring words or phrases they favor"],
  "quirks": ["distinctive habits worth imitating"],
  "samplePhrases": ["3-6 short verbatim-style phrases or sentences that capture their voice"],
  "avoid": ["things that would NOT sound like ${config.ownerName}, e.g. overly formal or wordy phrases"]
}

Rules:
- Base everything on the sent emails below.
- Ignore quoted reply chains, signatures, phone numbers, and legal disclaimers.
- Keep each array item short and practical. Escape newlines as \\n.

Sent emails:

${blocks}`;

  let profile = fallback;
  try {
    const response = await geminiGenerate({
      system,
      prompt,
      json: true,
      temperature: 0.2,
    });
    if (response) {
      const parsed = extractJson(response);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        profile = normalizeProfile(
          parsed as Record<string, unknown>,
          cleaned,
          fallback,
        );
      }
    }
  } catch (error) {
    console.error("Gemini style analysis failed; using heuristic profile:", error);
  }

  try {
    await stateSet(WRITING_STYLE_KEY, profile, STYLE_TTL_MS);
  } catch (error) {
    console.error("Failed to cache writing style:", error);
  }
  return profile;
}
