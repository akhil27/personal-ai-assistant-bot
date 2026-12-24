import { after } from "next/server";
import { getBot } from "@/lib/bot";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface Context {
  params: Promise<{ platform: string }>;
}

async function handleRequest(request: Request, context: Context) {
  const { platform } = await context.params;
  const bot = getBot();
  const handler = bot.webhooks[platform as keyof typeof bot.webhooks] as
    | ((
        request: Request,
        options: { waitUntil: (task: Promise<unknown>) => void },
      ) => Promise<Response>)
    | undefined;

  if (!handler) {
    return new Response(`Unknown platform: ${platform}`, { status: 404 });
  }

  return handler(request, {
    waitUntil: (task) => after(() => task),
  });
}

export const GET = handleRequest;
export const POST = handleRequest;
