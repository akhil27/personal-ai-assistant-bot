import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { google } from "googleapis";
import { appUrl } from "@/lib/config";
import { createOAuthClient, storeRefreshToken } from "@/lib/google";

export const dynamic = "force-dynamic";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  if (error) {
    return new NextResponse(`Google authorization failed: ${escapeHtml(error)}`, {
      status: 400,
    });
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieStore = await cookies();
  const expectedState = cookieStore.get("google_oauth_state")?.value;
  if (!code || !state || (expectedState && expectedState !== state)) {
    return new NextResponse("Invalid OAuth callback (missing code or state mismatch).", {
      status: 400,
    });
  }

  try {
    const redirectUri = new URL("/api/auth/google/callback", appUrl()).toString();
    const client = createOAuthClient(redirectUri);
    const { tokens } = await client.getToken(code);
    client.setCredentials(tokens);
    if (!tokens.refresh_token) {
      return new NextResponse(
        "Google did not return a refresh token. Remove the app's access at myaccount.google.com/permissions and try again.",
        { status: 400 },
      );
    }
    await storeRefreshToken(tokens.refresh_token);
    let email = "";
    try {
      const info = await google.oauth2({ version: "v2", auth: client }).userinfo.get();
      email = info.data.email ?? "";
    } catch {
      // email is only informational
    }
    const response = new NextResponse(
      `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Gmail connected</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:720px;margin:48px auto;padding:0 20px;line-height:1.5;color:#111}
code,pre{background:#f3f4f6;border-radius:6px;padding:2px 6px;word-break:break-all;white-space:pre-wrap}
.card{border:1px solid #ddd;border-radius:12px;padding:20px;margin-top:16px}button{padding:8px 14px;border-radius:8px;border:1px solid #ccc;background:#111;color:#fff;cursor:pointer}</style>
</head>
<body>
<h1>✅ Gmail connected${email ? ` as ${escapeHtml(email)}` : ""}</h1>
<p>Access was granted for Gmail (read + drafts). You can close this tab and message your Google Chat bot: <strong>brief me</strong>.</p>
<div class="card">
<p><strong>Refresh token</strong> (stored in shared state; add to Vercel env as <code>GOOGLE_REFRESH_TOKEN</code> if you want a fallback):</p>
<pre id="refresh-token">${escapeHtml(tokens.refresh_token)}</pre>
<button onclick="navigator.clipboard.writeText(document.getElementById('refresh-token').innerText)">Copy token</button>
</div>
</body></html>`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
    response.cookies.delete("google_oauth_state");
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("OAuth callback failed:", err);
    return new NextResponse(`Token exchange failed: ${escapeHtml(message)}`, {
      status: 500,
    });
  }
}
