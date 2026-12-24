import { isAppsScriptBridgeConfigured } from "@/lib/config";
import { appsScriptRequest } from "@/lib/gmail";
import type { CalendarEvent, DriveFile, WorkspaceSnapshot } from "@/lib/types";

interface RawCalendarEvent {
  id?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  status?: string;
  organizer?: { displayName?: string; email?: string };
  attendees?: Array<{ displayName?: string; email?: string; responseStatus?: string }>;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  conferenceData?: {
    entryPoints?: Array<{ uri?: string; entryPointType?: string }>;
  };
}

interface RawDriveFile {
  id?: string;
  name?: string;
  title?: string;
  mimeType?: string;
  modifiedTime?: string;
  modifiedDate?: string;
  webViewLink?: string;
  alternateLink?: string;
  shared?: boolean;
  owners?: Array<{ displayName?: string; emailAddress?: string }>;
  ownerNames?: string[];
}

export function isWorkspaceConfigured(): boolean {
  return isAppsScriptBridgeConfigured();
}

function normalizeCalendarEvent(raw: RawCalendarEvent): CalendarEvent | null {
  const start = raw.start?.dateTime ?? raw.start?.date;
  if (!raw.id || !start) return null;
  const end = raw.end?.dateTime ?? raw.end?.date ?? start;
  const allDay = Boolean(raw.start?.date && !raw.start?.dateTime);
  const meetLink =
    raw.hangoutLink ??
    raw.conferenceData?.entryPoints?.find((entry) => entry.uri)?.uri ??
    undefined;
  const attendees = (raw.attendees ?? [])
    .map((a) => a.displayName || a.email || "")
    .filter(Boolean)
    .slice(0, 8);
  return {
    id: raw.id,
    title: raw.summary?.trim() || "(untitled event)",
    start,
    end,
    allDay,
    location: raw.location?.trim() || undefined,
    link: raw.htmlLink || undefined,
    meetLink,
    organizer:
      raw.organizer?.displayName || raw.organizer?.email || undefined,
    attendees: attendees.length ? attendees : undefined,
    description: raw.description?.trim().slice(0, 500) || undefined,
  };
}

/**
 * Lists Google Calendar events across any past and/or future window.
 * Supports explicit ISO bounds (`timeMin`/`timeMax`) or relative offsets
 * (`daysBack` / `daysAhead` / `hoursAhead`).
 */
export async function listCalendarEvents(options?: {
  timeMin?: string;
  timeMax?: string;
  daysBack?: number;
  daysAhead?: number;
  hoursAhead?: number;
  maxResults?: number;
  includeCancelled?: boolean;
}): Promise<{ events: CalendarEvent[]; timeMin: string; timeMax: string }> {
  const now = new Date();
  const timeMin =
    options?.timeMin ??
    new Date(
      now.getTime() - (options?.daysBack ?? 0) * 24 * 60 * 60 * 1000,
    ).toISOString();
  const aheadMs =
    options?.hoursAhead !== undefined
      ? options.hoursAhead * 60 * 60 * 1000
      : (options?.daysAhead ?? 7) * 24 * 60 * 60 * 1000;
  const timeMax =
    options?.timeMax ?? new Date(now.getTime() + aheadMs).toISOString();
  if (!isAppsScriptBridgeConfigured()) return { events: [], timeMin, timeMax };

  const data = await appsScriptRequest<{ items?: RawCalendarEvent[] }>(
    "listCalendarEvents",
    {
      timeMin,
      timeMax,
      maxResults: options?.maxResults ?? 25,
    },
  );
  const events = (data.items ?? [])
    .filter((event) => options?.includeCancelled || event.status !== "cancelled")
    .map(normalizeCalendarEvent)
    .filter((event): event is CalendarEvent => Boolean(event))
    .sort((a, b) => a.start.localeCompare(b.start));
  return { events, timeMin, timeMax };
}

export async function listUpcomingEvents(options?: {
  hours?: number;
  maxResults?: number;
}): Promise<CalendarEvent[]> {
  const { events } = await listCalendarEvents({
    daysBack: 0,
    hoursAhead: options?.hours ?? 48,
    maxResults: options?.maxResults ?? 15,
  });
  return events;
}

function normalizeDriveFile(raw: RawDriveFile): DriveFile | null {
  const id = raw.id ?? "";
  if (!id) return null;
  const name = raw.name?.trim() || raw.title?.trim() || "Untitled file";
  const modifiedTime = raw.modifiedTime ?? raw.modifiedDate ?? "";
  const link =
    raw.webViewLink ??
    raw.alternateLink ??
    `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;
  const owner =
    raw.owners?.[0]?.displayName ||
    raw.owners?.[0]?.emailAddress ||
    raw.ownerNames?.[0] ||
    undefined;
  return {
    id,
    name,
    mimeType: raw.mimeType ?? "application/octet-stream",
    modifiedTime,
    link,
    owner,
    shared: Boolean(raw.shared),
  };
}

async function fetchDriveFiles(
  query: string,
  maxResults: number,
): Promise<DriveFile[]> {
  if (!isAppsScriptBridgeConfigured()) return [];
  const data = await appsScriptRequest<{
    files?: RawDriveFile[];
    items?: RawDriveFile[];
  }>("listDriveFiles", { q: query, maxResults });
  const files = data.files ?? data.items ?? [];
  return files
    // Skip the Apps Script project behind this bridge; editing the bridge
    // shouldn't show up as Drive activity in the daily briefing.
    .filter((file) => file.mimeType !== "application/vnd.google-apps.script")
    .map(normalizeDriveFile)
    .filter((file): file is DriveFile => Boolean(file))
    .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
}

export async function listRecentDriveFiles(options?: {
  hours?: number;
  maxResults?: number;
}): Promise<DriveFile[]> {
  if (!isAppsScriptBridgeConfigured()) return [];
  const modifiedAfter = new Date(
    Date.now() - (options?.hours ?? 24) * 60 * 60 * 1000,
  ).toISOString();
  return fetchDriveFiles(
    `trashed = false and modifiedTime > '${modifiedAfter}'`,
    options?.maxResults ?? 10,
  );
}

/** Lists recently modified Drive files with no time window. */
export async function listDriveFiles(options?: {
  maxResults?: number;
}): Promise<DriveFile[]> {
  return fetchDriveFiles("trashed = false", options?.maxResults ?? 15);
}

/** Searches Drive by file name or full text. */
export async function searchDriveFiles(
  query: string,
  maxResults = 15,
): Promise<DriveFile[]> {
  const safe = query.replace(/\\/g, "\\\\").replace(/'/g, "\\'").trim();
  if (!safe) return listDriveFiles({ maxResults });
  return fetchDriveFiles(
    `trashed = false and (name contains '${safe}' or fullText contains '${safe}')`,
    maxResults,
  );
}

export async function getWorkspaceSnapshot(options?: {
  calendarHours?: number;
  driveHours?: number;
}): Promise<WorkspaceSnapshot> {
  const configured = isAppsScriptBridgeConfigured();
  if (!configured) {
    return {
      calendar: [],
      drive: [],
      calendarConfigured: false,
      driveConfigured: false,
    };
  }
  const [calendarResult, driveResult] = await Promise.allSettled([
    listUpcomingEvents({ hours: options?.calendarHours ?? 48 }),
    listRecentDriveFiles({ hours: options?.driveHours ?? 24 }),
  ]);
  if (calendarResult.status === "rejected") {
    console.error("Calendar fetch failed:", calendarResult.reason);
  }
  if (driveResult.status === "rejected") {
    console.error("Drive fetch failed:", driveResult.reason);
  }
  return {
    calendar: calendarResult.status === "fulfilled" ? calendarResult.value : [],
    drive: driveResult.status === "fulfilled" ? driveResult.value : [],
    calendarConfigured: true,
    driveConfigured: true,
    calendarError:
      calendarResult.status === "rejected"
        ? String(calendarResult.reason instanceof Error ? calendarResult.reason.message : calendarResult.reason)
        : undefined,
    driveError:
      driveResult.status === "rejected"
        ? String(driveResult.reason instanceof Error ? driveResult.reason.message : driveResult.reason)
        : undefined,
  };
}

export function eventKey(event: CalendarEvent): string {
  return `${event.id}:${event.start}`;
}
