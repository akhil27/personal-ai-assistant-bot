import { createMemoryState } from "@chat-adapter/state-memory";
import { createRedisState } from "@chat-adapter/state-redis";
import type { StateAdapter } from "chat";

let state: StateAdapter | null = null;

/**
 * Shared state adapter. Uses Upstash/Redis when REDIS_URL is configured
 * (required in production on Vercel) and falls back to in-memory state for
 * local development and tests.
 */
export function getState(): StateAdapter {
  if (!state) {
    state = process.env.REDIS_URL
      ? createRedisState({ keyPrefix: "email-assistant", url: process.env.REDIS_URL })
      : createMemoryState();
  }
  return state;
}

/** Reset the cached adapter (used by tests). */
export function resetState(): void {
  state = null;
}

export async function stateGet<T = unknown>(key: string): Promise<T | null> {
  const adapter = getState();
  await adapter.connect();
  return adapter.get<T>(key);
}

export async function stateSet(
  key: string,
  value: unknown,
  ttlMs?: number,
): Promise<void> {
  const adapter = getState();
  await adapter.connect();
  await adapter.set(key, value, ttlMs);
}
