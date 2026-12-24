import { describe, expect, it } from "vitest";
import { fallbackInboxAnalysis, heuristicAnalysis } from "@/lib/ai";
import { parseCommand } from "@/lib/format";
import { formatBriefing, formatImportantAlert } from "@/lib/format";
import { parseEmailAddress, parseGmailMessage } from "@/lib/gmail";
import { chunkMessage } from "@/lib/google";
import type { EmailMessage } from "@/lib/types";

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
