import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/config";
import { getGmailAuthUrl } from "@/lib/google";

export const dynamic = "force-dynamic";

export async function GET() {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    return NextResponse.json(
      { error: "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET first." },
      { status: 500 },
    );
  }
  const state = crypto.randomBytes(16).toString("hex");
  const redirectUri = new URL("/api/auth/google/callback", appUrl()).toString();
  const url = getGmailAuthUrl(redirectUri, state);
  const res = NextResponse.redirect(url);
  res.cookies.set("google_oauth_state", state, {
    httpOnly: true,
    sameSite: "lax",
    secure: redirectUri.startsWith("https://"),
    maxAge: 600,
    path: "/",
  });
  return res;
}
