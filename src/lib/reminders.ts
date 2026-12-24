import { config } from "@/lib/config";
import { stateGet, stateSet } from "@/lib/state";

export const REMINDERS_KEY = "assistant:reminders";
const MAX_REMINDERS = 100;

export interface Reminder {
  id: string;
  text: string;
  /** YYYY-MM-DD in ownerTimezone */
  dueDate: string;
  /** Optional HH:MM (24h) in ownerTimezone */
  dueTime?: string;
  /** ISO timestamp when reminder becomes due */
  dueAt: string;
  createdAt: string;
  notifiedAt?: string;
}

function makeReminderId(): string {
  return `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Formats a Date as YYYY-MM-DD in the owner's configured timezone. */
export function localDateKey(date = new Date(), timeZone = config.ownerTimezone): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function computeDueAt(dueDate: string, dueTime?: string): string {
  const dateMatch = dueDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) {
    throw new Error(`Invalid dueDate "${dueDate}". Use YYYY-MM-DD.`);
  }
  const timeMatch = dueTime?.match(/^(\d{1,2}):(\d{2})$/);
  const hour = timeMatch ? Math.max(0, Math.min(23, Number(timeMatch[1]))) : 7;
  const minute = timeMatch ? Math.max(0, Math.min(59, Number(timeMatch[2]))) : 0;
  // Build UTC instant roughly matching the owner's local wall clock (UTC-6 CST default fallback).
  const candidate = new Date(
    `${dueDate}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00.000Z`,
  );
  if (Number.isNaN(candidate.getTime())) {
    throw new Error(`Invalid reminder date/time: ${dueDate} ${dueTime ?? ""}`.trim());
  }
  // Adjust using Intl offset for ownerTimezone so e.g. 07:00 CST = 13:00 UTC.
  const tzString = candidate.toLocaleString("en-US", { timeZone: config.ownerTimezone });
  const utcString = candidate.toLocaleString("en-US", { timeZone: "UTC" });
  const offsetMs = new Date(utcString).getTime() - new Date(tzString).getTime();
  return new Date(candidate.getTime() + offsetMs).toISOString();
}

export async function loadReminders(): Promise<Reminder[]> {
  try {
    const saved = await stateGet<Reminder[]>(REMINDERS_KEY);
    return Array.isArray(saved) ? saved : [];
  } catch (error) {
    console.error("Failed to load reminders:", error);
    return [];
  }
}

export async function addReminder(options: {
  text: string;
  dueDate: string;
  dueTime?: string;
}): Promise<Reminder> {
  const text = options.text.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!text) throw new Error("Reminder text is required.");
  const dueDate = options.dueDate.trim();
  const dueTime = options.dueTime?.trim() || undefined;
  const dueAt = computeDueAt(dueDate, dueTime);

  const existing = await loadReminders();
  const reminder: Reminder = {
    id: makeReminderId(),
    text,
    dueDate,
    dueTime,
    dueAt,
    createdAt: new Date().toISOString(),
  };
  const updated = [...existing, reminder]
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .slice(-MAX_REMINDERS);
  await stateSet(REMINDERS_KEY, updated);
  return reminder;
}

export async function listActiveReminders(): Promise<Reminder[]> {
  const all = await loadReminders();
  return all
    .filter((r) => !r.notifiedAt)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

export async function getDueReminders(now = new Date()): Promise<Reminder[]> {
  const today = localDateKey(now);
  const all = await loadReminders();
  return all.filter(
    (r) =>
      !r.notifiedAt &&
      (r.dueDate <= today || new Date(r.dueAt).getTime() <= now.getTime()),
  );
}

export async function markRemindersNotified(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const idSet = new Set(ids);
  const all = await loadReminders();
  const now = new Date().toISOString();
  const updated = all.map((r) => (idSet.has(r.id) ? { ...r, notifiedAt: now } : r));
  await stateSet(REMINDERS_KEY, updated);
}

export async function deleteReminder(idOrMatch: string): Promise<Reminder | null> {
  const needle = idOrMatch.trim().toLowerCase();
  if (!needle) return null;
  const all = await loadReminders();
  const index = all.findIndex(
    (r) =>
      r.id.toLowerCase() === needle ||
      r.text.toLowerCase().includes(needle) ||
      r.dueDate === needle,
  );
  if (index < 0) return null;
  const [removed] = all.splice(index, 1);
  await stateSet(REMINDERS_KEY, all);
  return removed;
}
