import { runCronTask } from "@/lib/assistant";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return process.env.NODE_ENV !== "production";
  const header = request.headers.get("authorization");
  if (header === `Bearer ${secret}`) return true;
  const url = new URL(request.url);
  return url.searchParams.get("secret") === secret;
}

async function handle(request: Request) {
  if (!isAuthorized(request)) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const url = new URL(request.url);
  const task = url.searchParams.get("task") === "important" ? "important" : "brief";
  try {
    const result = await runCronTask(task);
    return Response.json({
      ok: true,
      task,
      notified: result.notified,
      preview: result.text.slice(0, 1200),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Cron task failed:", error);
    return Response.json({ ok: false, task, error: message }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
