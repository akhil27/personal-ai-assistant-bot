export interface EmailMessage {
  id: string;
  threadId: string;
  from: string;
  fromEmail: string;
  to: string;
  subject: string;
  snippet: string;
  bodyText: string;
  date: string;
  unread: boolean;
  labels: string[];
  messageIdHeader?: string;
  references?: string;
}

export interface EmailAnalysis {
  id: string;
  important: boolean;
  priority: number;
  category: string;
  summary: string;
  needsReply: boolean;
  suggestedReply: string;
  reason?: string;
}

export interface InboxAnalysis {
  overview: string;
  emails: EmailAnalysis[];
  usedAi: boolean;
}

export interface DraftResult {
  draftId: string;
  messageId: string;
  threadId?: string;
  sourceEmailId?: string;
  to: string;
  subject: string;
  link: string;
  preview: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  link?: string;
  meetLink?: string;
  organizer?: string;
  attendees?: string[];
  description?: string;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  link?: string;
  owner?: string;
  shared: boolean;
}

export interface WorkspaceSnapshot {
  calendar: CalendarEvent[];
  drive: DriveFile[];
  calendarConfigured: boolean;
  driveConfigured: boolean;
  calendarError?: string;
  driveError?: string;
}

export interface BriefingResult {
  text: string;
  emails: EmailMessage[];
  analyses: EmailAnalysis[];
  drafts: DraftResult[];
  usedAi: boolean;
  workspace?: WorkspaceSnapshot;
}
