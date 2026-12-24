import {
  config,
  isAiConfigured,
  isCalendarConfigured,
  isChatConfigured,
  isDriveConfigured,
  isGmailConfigured,
} from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({
    ok: true,
    service: "personal-ai-email-assistant",
    time: new Date().toISOString(),
    configured: {
      chat: isChatConfigured(),
      gmail: isGmailConfigured(),
      calendar: isCalendarConfigured(),
      drive: isDriveConfigured(),
      ai: isAiConfigured(),
      aiModel: config.geminiModel,
      redis: Boolean(process.env.REDIS_URL),
      cron: Boolean(process.env.CRON_SECRET),
    },
  });
}
