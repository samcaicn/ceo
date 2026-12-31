/**
 * Per-capability conversation threads, kept on the device only.
 *
 * The cloud session endpoint is not wired yet, so these messages are a local convenience:
 * leaving and returning to a capability keeps the demo conversation instead of starting over.
 * Threads live under their own storage keys, outside the hot-update state (user data).
 */
import type { ChatMessage } from "@/types";

/** Enough history to be useful, small enough that a full thread never pressures storage. */
export const THREAD_LIMIT = 100;

function key(capabilityId: string): string {
  return `ceobuddy.chat.${capabilityId}`;
}

/** Drops malformed turns, de-duplicates ids and trims to the most recent `limit`. */
export function normalizeMessages(raw: unknown, limit = THREAD_LIMIT): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: ChatMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { id, role, text } = item as Partial<ChatMessage>;
    if (typeof id !== "number" || seen.has(id)) continue;
    if (role !== "user" && role !== "assistant") continue;
    seen.add(id);
    out.push({ id, role, text: typeof text === "string" ? text : "" });
  }
  return out.slice(-limit);
}

function read(keyName: string): unknown {
  try {
    return uni.getStorageSync(keyName);
  } catch {
    return null;
  }
}

function write(keyName: string, value: unknown): void {
  try {
    uni.setStorageSync(keyName, value);
  } catch {
    // Storage pressure must never break a conversation.
  }
}

export function loadThread(capabilityId: string): ChatMessage[] {
  if (!capabilityId) return [];
  return normalizeMessages(read(key(capabilityId)));
}

export function saveThread(capabilityId: string, messages: ChatMessage[]): void {
  if (!capabilityId) return;
  write(key(capabilityId), messages.slice(-THREAD_LIMIT));
}

export function clearThread(capabilityId: string): void {
  if (!capabilityId) return;
  write(key(capabilityId), []);
}
