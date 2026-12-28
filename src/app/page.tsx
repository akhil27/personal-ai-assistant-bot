import {
  config,
  isAiConfigured,
  isCalendarConfigured,
  isChatConfigured,
  isDriveConfigured,
  isGmailConfigured,
} from "@/lib/config";

export const dynamic = "force-dynamic";

function Badge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "6px 12px",
        borderRadius: 999,
        fontSize: 13,
        fontWeight: 500,
        background: ok ? "rgba(16, 185, 129, 0.14)" : "rgba(239, 68, 68, 0.14)",
        color: ok ? "#6ee7b7" : "#fca5a5",
        border: `1px solid ${ok ? "rgba(16, 185, 129, 0.35)" : "rgba(239, 68, 68, 0.35)"}`,
      }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: 999,
          background: ok ? "#34d399" : "#f87171",
        }}
      />
      {label}
    </span>
  );
}

const COMMAND_GROUPS = [
  {
    title: "Inbox & full mailbox",
    items: [
      { cmd: "brief me", desc: "Daily briefing: emails, calendar (48h), Drive (24h) & reminders" },
      { cmd: "important", desc: "Urgent unread emails, interview invites & upcoming events" },
      { cmd: "read all my emails", desc: "Live totals + recent inbox, sent & drafts" },
      { cmd: "inbox / sent / drafts", desc: "Browse any folder or run search <query>" },
    ],
  },
  {
    title: "Drafting & writing voice",
    items: [
      { cmd: "learn my voice", desc: "Studies your sent mail to capture tone, greetings & sign-offs" },
      { cmd: "draft a reply to <sender>", desc: "Creates a Gmail reply draft in your voice (never sends)" },
      { cmd: "draft an email to <addr>", desc: "Saves a brand-new draft directly in Gmail" },
      { cmd: "my writing style", desc: "Shows your cached voice profile" },
    ],
  },
  {
    title: "Calendar, Drive & memory",
    items: [
      { cmd: "calendar", desc: "Next 48h — or ask naturally for past 30 days & prescreens" },
      { cmd: "drive / search drive <q>", desc: "Lists recent Drive files or searches by name/content" },
      { cmd: "reminders", desc: "View reminders (say “remind me on Jan 19th” to set one)" },
      { cmd: "lessons", desc: "Rules learned from your corrections so mistakes aren’t repeated" },
    ],
  },
];

export default function Home() {
  const checks = {
    gmail: isGmailConfigured(),
    calendar: isCalendarConfigured(),
    drive: isDriveConfigured(),
    chat: isChatConfigured(),
    ai: isAiConfigured(),
    redis: Boolean(process.env.REDIS_URL),
    cron: Boolean(process.env.CRON_SECRET),
  };
  return (
    <main
      style={{
        maxWidth: 880,
        margin: "0 auto",
        padding: "48px 24px 56px",
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif',
      }}
    >
      <header style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 18 }}>
        <div
          style={{
            width: 56,
            height: 56,
            borderRadius: 16,
            background: "linear-gradient(135deg, #2563eb, #7c3aed)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 28,
            boxShadow: "0 10px 28px rgba(79, 70, 229, 0.35)",
          }}
        >
          📬
        </div>
        <div>
          <h1 style={{ fontSize: 30, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>
            {config.ownerName}&apos;s AI Email Assistant
          </h1>
          <p style={{ margin: "4px 0 0", color: "#94a3b8", fontSize: 14 }}>
            Google Chat bot · Gmail · Calendar · Drive · Gemini free tier · Vercel Hobby ($0)
          </p>
        </div>
      </header>

      <p style={{ fontSize: 16, color: "#cbd5e1", lineHeight: 1.65, maxWidth: 740, margin: "0 0 28px" }}>
        Reads your entire inbox, sent mail, drafts, past and upcoming Calendar events, and
        Google Drive. Drafts replies in your own writing voice, remembers corrections, and
        tracks reminders — <strong style={{ color: "#f8fafc" }}>without ever sending email on its own.</strong>
      </p>

      <section
        style={{
          background: "rgba(255,255,255,0.03)",
          border: "1px solid #27273a",
          borderRadius: 14,
          padding: "18px 20px",
          marginBottom: 24,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 12,
          }}
        >
          <h2 style={{ fontSize: 14, textTransform: "uppercase", letterSpacing: "0.08em", color: "#94a3b8", margin: 0 }}>
            Connection status
          </h2>
          <span style={{ fontSize: 12, color: "#64748b" }}>
            Model priority: {config.geminiModel} (+{config.geminiFallbackModels.length} fallbacks)
          </span>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <Badge ok={checks.gmail} label="Gmail" />
          <Badge ok={checks.calendar} label="Calendar" />
          <Badge ok={checks.drive} label="Drive" />
          <Badge ok={checks.chat} label="Google Chat" />
          <Badge ok={checks.ai} label="Gemini AI" />
          <Badge ok={checks.redis} label="Redis state" />
          <Badge ok={checks.cron} label="Daily cron" />
        </div>
        {!checks.gmail && (
          <p style={{ color: "#fbbf24", margin: "12px 0 0", fontSize: 14 }}>
            Connect Gmail via Apps Script bridge or{" "}
            <a href="/api/auth/google" style={{ color: "#93c5fd" }}>
              /api/auth/google
            </a>
          </p>
        )}
      </section>

      <section
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
          gap: 14,
          marginBottom: 24,
        }}
      >
        {COMMAND_GROUPS.map((group) => (
          <div
            key={group.title}
            style={{
              background: "#12121e",
              border: "1px solid #232336",
              borderRadius: 14,
              padding: "18px 18px 14px",
            }}
          >
            <h2 style={{ fontSize: 15, fontWeight: 600, margin: "0 0 12px", color: "#e2e8f0" }}>
              {group.title}
            </h2>
            <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {group.items.map((item) => (
                <li key={item.cmd} style={{ marginBottom: 10, lineHeight: 1.45 }}>
                  <code
                    style={{
                      display: "inline-block",
                      background: "rgba(99, 102, 241, 0.14)",
                      color: "#a5b4fc",
                      padding: "2px 7px",
                      borderRadius: 6,
                      fontSize: 12,
                      marginBottom: 3,
                    }}
                  >
                    {item.cmd}
                  </code>
                  <div style={{ color: "#94a3b8", fontSize: 12.5 }}>{item.desc}</div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      <footer
        style={{
          display: "flex",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: 12,
          color: "#64748b",
          fontSize: 12.5,
          borderTop: "1px solid #1e1e2e",
          paddingTop: 16,
        }}
      >
        <span>
          Draft-only safety · Timezone: <code style={{ color: "#94a3b8" }}>{config.ownerTimezone}</code>
        </span>
        <span>
          Webhook: <code style={{ color: "#94a3b8" }}>/api/webhooks/gchat</code> · Health:{" "}
          <code style={{ color: "#94a3b8" }}>/api/health</code> · Cron:{" "}
          <code style={{ color: "#94a3b8" }}>0 12 * * *</code>
        </span>
      </footer>
    </main>
  );
}
