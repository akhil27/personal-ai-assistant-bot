import { stateGet, stateSet } from "@/lib/state";

export const LESSONS_KEY = "assistant:lessons";
const HISTORY_PREFIX = "assistant:chat_history:";
const HISTORY_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_LESSONS = 40;
const MAX_HISTORY_TURNS = 8;

export interface Lesson {
  id: string;
  text: string;
  category?: string;
  createdAt: string;
  source?: string;
}

export interface ChatTurn {
  role: "user" | "model";
  text: string;
  at: string;
}

/**
 * Baseline lessons learned from real mistakes during testing so the assistant
 * never repeats them even before the user adds more corrections.
 */
export const DEFAULT_LESSONS: Array<{ text: string; category: string }> = [
  {
    category: "calendar",
    text: "When asked about past meetings, interviews, or prescreens (e.g. last 30 days), always call list_calendar_events with daysBack covering the requested window AND cross-check Gmail for invites, confirmations, and cancellations before answering.",
  },
  {
    category: "accuracy",
    text: "Never claim the user has no meetings, emails, or files unless you actually queried the exact requested date range (past and/or future) and source. If a tool only checked upcoming events, never state there were no past events.",
  },
  {
    category: "drafting",
    text: "When drafting a new email, never invent or guess a recipient's first name from their email address (for example, do not turn indakhilsarma@gmail.com into 'Indu'). Only use a name explicitly provided by the user or verified in Gmail; otherwise start with 'Hi,'.",
  },
  {
    category: "links",
    text: "When citing emails or Drive files, link the subject or file name directly to its https://mail.google.com/... or https://drive.google.com/... URL. Never use mailto: links instead of the Gmail link.",
  },
  {
    category: "timezone",
    text: "Always report event dates and times accurately in the user's configured local timezone (Central Time / America/Chicago by default), matching the exact timestamps returned by Google Calendar.",
  },
  {
    category: "reminders",
    text: "When the user says 'remind me on <date>' (even right after discussing an event or email), use the conversation context to identify what it is about, call create_reminder to actually save it, and confirm the saved reminder date and text. Never claim you lack a reminder tool.",
  },
];

function makeLessonId(): string {
  return `l_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeLessonText(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 320);
}

function isDuplicate(existing: Lesson[], candidate: string): boolean {
  const norm = candidate.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return existing.some(
    (item) =>
      item.text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === norm,
  );
}

export async function loadLessons(): Promise<Lesson[]> {
  try {
    const saved = await stateGet<Lesson[]>(LESSONS_KEY);
    if (Array.isArray(saved)) return saved;
  } catch (error) {
    console.error("Failed to load lessons:", error);
    return DEFAULT_LESSONS.map((item, idx) => ({
      id: `default_${idx + 1}`,
      text: item.text,
      category: item.category,
      createdAt: new Date(0).toISOString(),
      source: "seed",
    }));
  }

  // Seed default lessons once when the key does not exist yet.
  const seeded: Lesson[] = DEFAULT_LESSONS.map((item, idx) => ({
    id: `default_${idx + 1}`,
    text: item.text,
    category: item.category,
    createdAt: new Date().toISOString(),
    source: "seed",
  }));
  try {
    await stateSet(LESSONS_KEY, seeded);
  } catch (error) {
    console.error("Failed to seed default lessons:", error);
  }
  return seeded;
}

export async function addLesson(
  rawText: string,
  options?: { category?: string; source?: string },
): Promise<{ lesson: Lesson; added: boolean }> {
  const text = normalizeLessonText(rawText);
  if (!text || text.length < 8) {
    throw new Error("Lesson text must be at least 8 characters.");
  }
  const existing = await loadLessons();
  const match = existing.find(
    (item) =>
      item.text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() ===
      text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(),
  );
  if (match) return { lesson: match, added: false };

  const lesson: Lesson = {
    id: makeLessonId(),
    text,
    category: options?.category?.trim() || "general",
    createdAt: new Date().toISOString(),
    source: options?.source || "user-correction",
  };
  if (isDuplicate(existing, text)) return { lesson, added: false };

  const updated = [...existing, lesson].slice(-MAX_LESSONS);
  await stateSet(LESSONS_KEY, updated);
  return { lesson, added: true };
}

export async function removeLesson(idOrMatch: string): Promise<Lesson | null> {
  const needle = idOrMatch.trim().toLowerCase();
  if (!needle) return null;
  const existing = await loadLessons();
  const index = existing.findIndex(
    (item) =>
      item.id.toLowerCase() === needle ||
      item.text.toLowerCase().includes(needle),
  );
  if (index < 0) return null;
  const [removed] = existing.splice(index, 1);
  await stateSet(LESSONS_KEY, existing);
  return removed;
}

export function formatLessonsForPrompt(lessons: Lesson[]): string {
  if (!lessons.length) return "";
  return lessons
    .map((lesson, idx) => `${idx + 1}. [${lesson.category ?? "general"}] ${lesson.text}`)
    .join("\n");
}

function historyKey(channelId: string): string {
  return `${HISTORY_PREFIX}${channelId.replace(/[^a-zA-Z0-9_:-]/g, "_")}`;
}

export async function loadConversationHistory(
  channelId?: string,
): Promise<ChatTurn[]> {
  if (!channelId) return [];
  try {
    const saved = await stateGet<ChatTurn[]>(historyKey(channelId));
    return Array.isArray(saved) ? saved.slice(-MAX_HISTORY_TURNS) : [];
  } catch (error) {
    console.error("Failed to load conversation history:", error);
    return [];
  }
}

export async function appendConversationHistory(
  channelId: string | undefined,
  userText: string,
  assistantText: string,
): Promise<void> {
  if (!channelId) return;
  try {
    const current = await loadConversationHistory(channelId);
    const now = new Date().toISOString();
    const updated: ChatTurn[] = [
      ...current,
      { role: "user" as const, text: userText.slice(0, 1000), at: now },
      { role: "model" as const, text: assistantText.slice(0, 1500), at: now },
    ].slice(-MAX_HISTORY_TURNS);
    await stateSet(historyKey(channelId), updated, HISTORY_TTL_MS);
  } catch (error) {
    console.error("Failed to persist conversation history:", error);
  }
}
