import { createGoogleChatAdapter } from "@chat-adapter/gchat";
import { Chat, type Message, type Thread } from "chat";
import { handleAssistantMessage } from "@/lib/assistant";
import { appUrl, config } from "@/lib/config";
import { getState } from "@/lib/state";

const OWNER_USER_KEY = "assistant:owner_chat_user_id";

async function isOwner(message: Message): Promise<boolean> {
  const email = message.author.email?.toLowerCase();
  if (email) return email === config.ownerEmail;
  if (process.env.ALLOW_UNVERIFIED_SENDERS === "true") return true;
  // Some Google Chat payloads omit sender email. Bind the first sender as owner
  // so the bot still works for a private, single-user Chat app.
  try {
    const state = getState();
    await state.connect();
    const saved = await state.get<string>(OWNER_USER_KEY);
    if (saved && saved === message.author.userId) return true;
    if (!saved && message.author.userId && message.author.userId !== "unknown") {
      await state.set(OWNER_USER_KEY, message.author.userId);
      console.warn(
        "Sender email missing; bound first Chat user as owner. Restrict app visibility to your account.",
      );
      return true;
    }
  } catch (error) {
    console.error("Owner check failed:", error);
  }
  return false;
}

let botInstance: Chat | null = null;

export function getBot(): Chat {
  if (botInstance) return botInstance;

  const gchat = createGoogleChatAdapter({
    endpointUrl: `${appUrl()}/api/webhooks/gchat`,
    disableSignatureVerification:
      process.env.GOOGLE_CHAT_DISABLE_SIGNATURE_VERIFICATION === "true",
  });

  const bot = new Chat({
    userName: config.botUserName,
    adapters: { gchat },
    state: getState(),
    concurrency: { strategy: "queue", maxQueueSize: 5 },
  });

  const respond = async (thread: Thread, message: Message) => {
    const allowed = await isOwner(message);
    if (!allowed) {
      await thread.post(
        "Sorry, this personal email assistant is private. Ask the owner for access.",
      );
      return;
    }
    try {
      await thread.startTyping?.("Working on your inbox…");
    } catch {
      // typing indicator is best-effort
    }
    const reply = await handleAssistantMessage(message.text, thread.channelId);
    await thread.post(reply);
  };

  bot.onDirectMessage(async (thread, message) => {
    await respond(thread, message);
  });

  bot.onNewMention(async (thread, message) => {
    await respond(thread, message);
  });

  bot.onSubscribedMessage(async (thread, message) => {
    await respond(thread, message);
  });

  botInstance = bot;
  return bot;
}
