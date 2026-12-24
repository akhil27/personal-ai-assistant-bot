import { describe, expect, it } from "vitest";
import { buildFallbackSearchQuery } from "@/lib/agent";
import {
  clearModelCooldown,
  fallbackInboxAnalysis,
  heuristicAnalysis,
  markModelUnavailable,
  orderedCandidateModels,
  stylePromptText,
} from "@/lib/ai";
import {
  formatBriefing,
  formatDriveFiles,
  formatEventWhen,
  formatImportantAlert,
  formatLessons,
  formatMailboxList,
  formatMailboxOverview,
  formatReminders,
  formatWritingStyle,
  parseCommand,
} from "@/lib/format";
import { parseEmailAddress, parseGmailMessage, parseGmailSummary } from "@/lib/gmail";
import { chunkMessage } from "@/lib/google";
import {
  addLesson,
  appendConversationHistory,
  DEFAULT_LESSONS,
  loadConversationHistory,
  loadLessons,
  removeLesson,
} from "@/lib/memory";
import {
  addReminder,
  deleteReminder,
  getDueReminders,
  listActiveReminders,
  localDateKey,
  markRemindersNotified,
} from "@/lib/reminders";
import { resetState } from "@/lib/state";
import type { EmailMessage, WritingStyleProfile } from "@/lib/types";
import { cleanSentBody } from "@/lib/voice";

function email(overrides: Partial<EmailMessage> = {}): EmailMessage {
  return {
    id: "m1",
    threadId: "t1",
    from: "Jane Doe <jane@example.com>",
    fromEmail: "jane@example.com",
    to: "akhilindraganti27@gmail.com",
    subject: "Quick question",
    snippet: "Can you send the report today?",
    bodyText: "Hi Akhil, can you send the report today? It's urgent for the client meeting.",
    date: "Mon, 22 Dec 2026 10:00:00 -0500",
    unread: true,
    labels: ["INBOX", "UNREAD"],
    messageIdHeader: "<abc@example.com>",
    ...overrides,
  };
}

describe("parseCommand", () => {
  it("routes briefing commands", () => {
    expect(parseCommand("brief me")).toEqual({ type: "brief" });
    expect(parseCommand("@EmailAssistant brief")).toEqual({ type: "brief" });
    expect(parseCommand("/brief")).toEqual({ type: "brief" });
    expect(parseCommand("give me my morning briefing")).toEqual({ type: "brief" });
  });

  it("routes important and status commands", () => {
    expect(parseCommand("important")).toEqual({ type: "important" });
    expect(parseCommand("any important emails?")).toEqual({ type: "important" });
    expect(parseCommand("status")).toEqual({ type: "status" });
    expect(parseCommand("/help")).toEqual({ type: "help" });
  });

  it("parses reply draft commands", () => {
    expect(parseCommand("draft a reply to Jane about confirming the meeting")).toEqual({
      type: "draftReply",
      target: "Jane",
      instruction: "confirming the meeting",
    });
    expect(parseCommand("draft a reply to bob@example.com")).toEqual({
      type: "draftReply",
      target: "bob@example.com",
      instruction: undefined,
    });
    expect(parseCommand("reply to latest saying I'll send it tomorrow")).toEqual({
      type: "draftReply",
      target: "latest",
      instruction: "I'll send it tomorrow",
    });
  });

  it("parses new email draft commands", () => {
    expect(
      parseCommand("draft an email to jane@example.com about the project update"),
    ).toEqual({
      type: "draftNew",
      to: "jane@example.com",
      instruction: "the project update",
    });
    expect(parseCommand("compose to bob@example.com saying hello there")).toEqual({
      type: "draftNew",
      to: "bob@example.com",
      instruction: "hello there",
    });
  });

  it("routes calendar/agenda commands", () => {
    expect(parseCommand("what's on my calendar?")).toEqual({ type: "agenda" });
    expect(parseCommand("calendar")).toEqual({ type: "agenda" });
    expect(parseCommand("agenda")).toEqual({ type: "agenda" });
  });

  it("routes full mailbox, folder, search, drive, and voice commands", () => {
    expect(parseCommand("can you read all my emails?")).toEqual({
      type: "mailbox",
      folder: "all",
      limit: 10,
    });
    expect(parseCommand("read inbox, sent and drafts")).toEqual({
      type: "mailbox",
      folder: "all",
      limit: 10,
    });
    expect(parseCommand("show my inbox 30")).toEqual({
      type: "mailbox",
      folder: "inbox",
      limit: 30,
    });
    expect(parseCommand("sent emails")).toEqual({
      type: "mailbox",
      folder: "sent",
      limit: 20,
    });
    expect(parseCommand("check my drafts")).toEqual({
      type: "mailbox",
      folder: "drafts",
      limit: 20,
    });
    expect(parseCommand("search sent for offer")).toEqual({
      type: "mailbox",
      folder: "sent",
      query: "offer",
    });
    expect(parseCommand("find emails from Jane")).toEqual({
      type: "mailbox",
      folder: "all",
      query: "from Jane",
    });
    expect(parseCommand("drive")).toEqual({ type: "drive", limit: 15 });
    expect(parseCommand("search drive for resume")).toEqual({
      type: "drive",
      query: "resume",
    });
    expect(
      parseCommand("go through my sent emails and understand my writing pattern"),
    ).toEqual({ type: "voiceLearn" });
    expect(parseCommand("learn my voice")).toEqual({ type: "voiceLearn" });
    expect(parseCommand("what's my writing style?")).toEqual({ type: "voiceShow" });
    expect(
      parseCommand("please draft a reply to Jane in my voice saying thanks"),
    ).toEqual({
      type: "draftReply",
      target: "Jane",
      instruction: "thanks",
    });
  });

  it("falls back to chat", () => {
    expect(parseCommand("tell me a joke")).toEqual({
      type: "chat",
      text: "tell me a joke",
    });
  });
});

describe("heuristic email analysis", () => {
  it("flags urgent direct emails as important with a reply draft", () => {
    const result = heuristicAnalysis(email());
    expect(result.important).toBe(true);
    expect(result.needsReply).toBe(true);
    expect(result.suggestedReply).toContain("Best,\nAkhil");
    expect(result.priority).toBeGreaterThanOrEqual(4);
  });

  it("does not flag newsletters as important or needing replies", () => {
    const result = heuristicAnalysis(
      email({
        from: "Newsletter <newsletter@example.com>",
        fromEmail: "newsletter@example.com",
        subject: "Weekly digest",
        snippet: "Top stories this week",
        bodyText: "Unsubscribe from this digest at any time.",
      }),
    );
    expect(result.important).toBe(false);
    expect(result.needsReply).toBe(false);
  });

  it("builds a fallback overview", () => {
    const analysis = fallbackInboxAnalysis([email()]);
    expect(analysis.emails).toHaveLength(1);
    expect(analysis.overview).toContain("1 unread email");
    expect(analysis.usedAi).toBe(false);
  });
});

describe("formatting", () => {
  it("formats a briefing with important emails and draft links", () => {
    const e = email();
    const analysis = heuristicAnalysis(e);
    const text = formatBriefing({
      overview: "One important email needs a reply.",
      emails: [e],
      analyses: [analysis],
      drafts: [
        {
          draftId: "d1",
          messageId: "m2",
          sourceEmailId: e.id,
          to: e.from,
          subject: "Re: Quick question",
          link: "https://mail.google.com/mail/u/0/#drafts?compose=m2",
          preview: "Draft body",
        },
      ],
    });
    expect(text).toContain("Needs your attention");
    expect(text).toContain("Quick question");
    expect(text).toContain("Draft ready");
    expect(text).toContain("Open in Gmail");
  });

  it("includes calendar and Drive sections in briefings", () => {
    const text = formatBriefing({
      overview: "Inbox clear.",
      emails: [],
      analyses: [],
      drafts: [],
      workspace: {
        calendarConfigured: true,
        driveConfigured: true,
        calendar: [
          {
            id: "ev1",
            title: "Interview with Acme",
            start: "2026-12-24T15:00:00-05:00",
            end: "2026-12-24T16:00:00-05:00",
            allDay: false,
            meetLink: "https://meet.google.com/abc-defg-hij",
          },
        ],
        drive: [
          {
            id: "f1",
            name: "Resume.pdf",
            mimeType: "application/pdf",
            modifiedTime: "2026-12-23T18:00:00.000Z",
            link: "https://drive.google.com/file/d/f1/view",
            owner: "Akhil",
            shared: true,
          },
        ],
      },
    });
    expect(text).toContain("Your inbox is clear");
    expect(text).toContain("Interview with Acme");
    expect(text).toContain("Calendar");
    expect(text).toContain("Resume.pdf");
    expect(text).toContain("Drive");
  });

  it("flags interview invites in the heuristic fallback", () => {
    const result = heuristicAnalysis(
      email({
        from: "Recruiter <recruiter@acme.com>",
        fromEmail: "recruiter@acme.com",
        subject: "Interview invitation — Software Engineer",
        snippet: "We'd like to schedule your interview next week.",
        bodyText:
          "Hi Akhil, we'd like to invite you to interview for the Software Engineer role. Please let us know your availability.",
      }),
    );
    expect(result.important).toBe(true);
    expect(result.needsReply).toBe(true);
  });

  it("formats important alerts and returns empty when nothing is important", () => {
    const e = email();
    const analysis = heuristicAnalysis(e);
    const alert = formatImportantAlert([e], [analysis], []);
    expect(alert).toContain("Important email alert");
    expect(alert).toContain("Jane Doe");
    const newsletter = email({
      from: "newsletter@example.com",
      fromEmail: "newsletter@example.com",
      subject: "Newsletter",
      bodyText: "Unsubscribe",
    });
    expect(
      formatImportantAlert([newsletter], [heuristicAnalysis(newsletter)], []),
    ).toBe("");
    const alertWithEvent = formatImportantAlert([newsletter], [], [], undefined, [
      {
        id: "ev1",
        title: "Interview with Acme",
        start: "2026-12-24T15:00:00-05:00",
        end: "2026-12-24T16:00:00-05:00",
        allDay: false,
      },
    ]);
    expect(alertWithEvent).toContain("Interview with Acme");
  });
});

describe("gmail parsing", () => {
  it("parses gmail messages into our email shape", () => {
    const parsed = parseGmailMessage({
      id: "m1",
      threadId: "t1",
      snippet: "Hello there",
      labelIds: ["INBOX", "UNREAD"],
      payload: {
        mimeType: "text/plain",
        headers: [
          { name: "From", value: "Jane Doe <Jane@Example.com>" },
          { name: "To", value: "akhilindraganti27@gmail.com" },
          { name: "Subject", value: "Hello" },
          { name: "Message-ID", value: "<id@example.com>" },
        ],
        body: {
          data: Buffer.from("Full body text here", "utf8").toString("base64url"),
        },
      },
    });
    expect(parsed.fromEmail).toBe("jane@example.com");
    expect(parsed.subject).toBe("Hello");
    expect(parsed.bodyText).toBe("Full body text here");
    expect(parsed.unread).toBe(true);
    expect(parseEmailAddress("Jane <jane@example.com>")).toBe("jane@example.com");
  });
});

describe("chunkMessage", () => {
  it("splits long messages at sensible boundaries", () => {
    const text = Array.from({ length: 50 }, (_, i) => `Line ${i}: ${"x".repeat(80)}`).join(
      "\n",
    );
    const chunks = chunkMessage(text, 500);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("\n")).toContain("Line 0");
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(500);
  });
});

describe("mailbox, drive, and voice helpers", () => {
  it("builds draft compose links for draft summaries", () => {
    const summary = parseGmailSummary({
      id: "d123",
      threadId: "t123",
      labelIds: ["DRAFT"],
      snippet: "Draft preview",
      payload: {
        headers: [
          { name: "To", value: "bob@example.com" },
          { name: "Subject", value: "Follow-up" },
        ],
      },
    });
    expect(summary.link).toBe("https://mail.google.com/mail/u/0/#drafts?compose=d123");
    expect(summary.to).toBe("bob@example.com");
  });

  it("strips quoted reply chains when learning writing voice", () => {
    const cleaned = cleanSentBody(
      "Sounds good, let's meet Tuesday.\n\nThanks,\nAkhil\n\nOn Mon, Dec 22, 2026 Jane wrote:\n> Are you free?",
    );
    expect(cleaned).toContain("Sounds good");
    expect(cleaned).not.toContain("Are you free?");
    expect(cleaned).not.toContain("Jane wrote:");
  });

  it("formats mailbox overview, list, drive, and writing style", () => {
    const item = {
      id: "m1",
      threadId: "t1",
      from: "Jane <jane@example.com>",
      fromEmail: "jane@example.com",
      to: "akhilindraganti27@gmail.com",
      subject: "Hello",
      snippet: "Quick check-in",
      date: "Mon, 22 Dec 2026 10:00:00 -0500",
      unread: true,
      labels: ["INBOX", "UNREAD"],
      link: "https://mail.google.com/mail/u/0/#all/m1",
    };
    const overview = formatMailboxOverview({
      stats: { inbox: { total: 100, unread: 12 }, sent: { total: 40 }, drafts: { total: 3 } },
      inbox: [item],
      sent: [item],
      drafts: [],
    });
    expect(overview).toContain("Inbox: 100 total (12 unread)");
    expect(overview).toContain("Sent: 40");
    expect(overview).toContain("Drafts: 3");

    const list = formatMailboxList({ folder: "sent", items: [item], query: "offer" });
    expect(list).toContain('search: "offer"');
    expect(list).toContain("To: akhilindraganti27@gmail.com");

    const drive = formatDriveFiles(
      [
        {
          id: "f1",
          name: "Resume.pdf",
          mimeType: "application/pdf",
          modifiedTime: "2026-12-23T18:00:00.000Z",
          link: "https://drive.google.com/file/d/f1/view",
          shared: false,
        },
      ],
      true,
      "resume",
    );
    expect(drive).toContain('Drive search: "resume"');
    expect(drive).toContain("Resume.pdf");

    const profile: WritingStyleProfile = {
      summary: "Direct and friendly.",
      tone: "warm and concise",
      sentenceLength: "short",
      greetings: ["Hi <name>,"],
      signOffs: ["Thanks,\nAkhil"],
      formatting: ["short paragraphs"],
      vocabulary: ["sounds good"],
      quirks: ["uses brief acknowledgements"],
      samplePhrases: ["Sounds good — I'll send it over."],
      avoid: ["corporate jargon"],
      sampleCount: 15,
      learnedAt: "2026-12-23T20:00:00.000Z",
      usedAi: true,
    };
    expect(stylePromptText(profile)).toContain("warm and concise");
    expect(formatWritingStyle(profile, true)).toContain("Learned your writing voice!");
    expect(formatWritingStyle(null)).toContain("learn my voice");
  });

  it("builds smart fallback Gmail search queries for natural questions", () => {
    const recruiter = buildFallbackSearchQuery(
      "did any recruiter or hiring manager message me in last 1 month",
    );
    expect(recruiter).toContain("recruiter");
    expect(recruiter).toContain('"hiring manager"');
    expect(recruiter).toContain("newer_than:30d");
    expect(recruiter).toContain("-in:spam");

    const plain = buildFallbackSearchQuery("hiring manager");
    expect(plain).toContain('"hiring manager"');
    expect(plain).toContain("-in:spam");

    const invoice = buildFallbackSearchQuery("any invoice from Acme last week?");
    expect(invoice).toContain("invoice");
    expect(invoice).toContain("acme");
    expect(invoice).toContain("newer_than:7d");
  });

  it("deprioritizes cooled-down Gemini models and restores them after recovery", () => {
    const models = ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.5-flash-lite"];
    clearModelCooldown("gemini-3.8-flash");
    clearModelCooldown("gemini-3.7-flash");
    clearModelCooldown("gemini-3.5-flash-lite");

    expect(orderedCandidateModels(models)).toEqual(models);

    markModelUnavailable("gemini-3.8-flash", 503);
    markModelUnavailable("gemini-3.7-flash", 429);
    expect(orderedCandidateModels(models)).toEqual([
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
      "gemini-3.7-flash",
    ]);

    clearModelCooldown("gemini-3.8-flash");
    expect(orderedCandidateModels(models)).toEqual([
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.7-flash",
    ]);
  });
});

describe("lessons memory, conversation history, reminders, and timezone", () => {
  it("routes lessons and reminders commands", () => {
    expect(parseCommand("lessons")).toEqual({ type: "lessons" });
    expect(parseCommand("what have you learned?")).toEqual({ type: "lessons" });
    expect(parseCommand("reminders")).toEqual({ type: "reminders" });
    expect(parseCommand("show my reminders")).toEqual({ type: "reminders" });
  });

  it("formats event timestamps in configured Central Time (not hardcoded ET)", () => {
    const formatted = formatEventWhen({
      id: "ev1",
      title: "Prescreen",
      start: "2026-12-18T14:00:00-06:00",
      end: "2026-12-18T14:30:00-06:00",
      allDay: false,
    });
    expect(formatted).toContain("2:00");
    expect(formatted).toContain("CST");
  });

  it("seeds, deduplicates, adds, and removes persistent lessons", async () => {
    resetState();
    const initial = await loadLessons();
    expect(initial.length).toBe(DEFAULT_LESSONS.length);
    expect(formatLessons(initial)).toContain("Lessons I've learned");

    const { added } = await addLesson("Always check Drive before answering doc questions.", {
      category: "drive",
    });
    expect(added).toBe(true);
    const dup = await addLesson("Always check Drive before answering doc questions.");
    expect(dup.added).toBe(false);

    const removed = await removeLesson("Always check Drive");
    expect(removed?.category).toBe("drive");
    expect((await loadLessons()).length).toBe(DEFAULT_LESSONS.length);
  });

  it("keeps rolling multi-turn chat history per channel", async () => {
    resetState();
    await appendConversationHistory("space/abc", "any meetings?", "Checking past 30 days.");
    await appendConversationHistory("space/abc", "you forgot this?", "Sorry — saved a lesson.");
    const history = await loadConversationHistory("space/abc");
    expect(history).toHaveLength(4);
    expect(history[0].role).toBe("user");
    expect(history[3].text).toContain("saved a lesson");
  });

  it("creates, lists, triggers due, notifies, and deletes reminders", async () => {
    resetState();
    const future = await addReminder({
      text: "Intro interview with Aspen AI Product Team",
      dueDate: "2027-01-19",
      dueTime: "15:15",
    });
    const past = await addReminder({
      text: "Follow up on prescreen",
      dueDate: "2026-01-01",
    });
    expect((await listActiveReminders()).length).toBe(2);
    expect(formatReminders([future])).toContain("Aspen AI Product Team");
    expect(localDateKey(new Date("2026-12-24T02:00:00Z"), "America/Chicago")).toBe(
      "2026-12-23",
    );

    const due = await getDueReminders(new Date("2026-12-24T02:00:00Z"));
    expect(due.map((r) => r.id)).toEqual([past.id]);

    await markRemindersNotified([past.id]);
    expect((await listActiveReminders()).map((r) => r.id)).toEqual([future.id]);

    const deleted = await deleteReminder("Aspen AI");
    expect(deleted?.id).toBe(future.id);
    expect(await listActiveReminders()).toHaveLength(0);
  });
});
