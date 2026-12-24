import { config, isAiConfigured, isChatConfigured, isGmailConfigured } from "@/lib/config";

export const dynamic = "force-dynamic";

function Badge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      style={{
        display: "inline-block",
        padding: "4px 10px",
        borderRadius: 999,
        fontSize: 13,
        background: ok ? "#052e1a" : "#2a1010",
        color: ok ? "#6ee7b7" : "#fca5a5",
        border: `1px solid ${ok ? "#065f46" : "#7f1d1d"}`,
        marginRight: 8,
        marginBottom: 8,
      }}
    >
      {ok ? "✓" : "✗"} {label}
    </span>
  );
}

export default function Home() {
  const checks = {
    gmail: isGmailConfigured(),
    chat: isChatConfigured(),
    ai: isAiConfigured(),
    redis: Boolean(process.env.REDIS_URL),
  };
  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "64px 24px" }}>
      <div style={{ fontSize: 44 }}>📬</div>
      <h1 style={{ fontSize: 34, margin: "12px 0 8px" }}>
        {config.ownerName}&apos;s AI Email Assistant
      </h1>
      <p style={{ fontSize: 17, color: "#a1a1aa", lineHeight: 1.6 }}>
        A personal Google Chat bot built with the Vercel Chat SDK. It briefs your
        inbox, drafts replies straight into Gmail drafts, and pings you when
        important emails arrive — without ever sending mail on its own.
      </p>

      <section style={{ margin: "32px 0" }}>
        <h2 style={{ fontSize: 18 }}>Connection status</h2>
        <Badge ok={checks.gmail} label="Gmail" />
        <Badge ok={checks.chat} label="Google Chat" />
        <Badge ok={checks.ai} label="Gemini AI" />
        <Badge ok={checks.redis} label="Redis state" />
        {!checks.gmail && (
          <p style={{ color: "#fbbf24" }}>
            Connect Gmail:{" "}
            <a href="/api/auth/google" style={{ color: "#93c5fd" }}>
              /api/auth/google
            </a>
          </p>
        )}
      </section>

      <section
        style={{
          background: "#14141f",
          border: "1px solid #27272a",
          borderRadius: 14,
          padding: 24,
        }}
      >
        <h2 style={{ fontSize: 18, marginTop: 0 }}>Things to say in Google Chat</h2>
        <ul style={{ lineHeight: 1.9, paddingLeft: 20, margin: 0 }}>
          <li><code>brief me</code> — inbox briefing with summaries + important emails</li>
          <li><code>important</code> — check important unread emails now</li>
          <li><code>draft a reply to &lt;sender or email&gt;</code> — saved to Gmail drafts</li>
          <li><code>draft a reply to latest about &lt;instructions&gt;</code></li>
          <li><code>draft an email to &lt;address&gt; about &lt;topic&gt;</code></li>
          <li><code>status</code> — see what&apos;s connected</li>
        </ul>
      </section>

      <p style={{ color: "#71717a", fontSize: 13, marginTop: 32 }}>
        Daily briefing runs automatically on Vercel Cron. Webhook:{" "}
        <code>/api/webhooks/gchat</code>
      </p>
    </main>
  );
}
