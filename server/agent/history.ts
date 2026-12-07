import type { UIMessage } from 'ai';

/** Tool results older than the recent window are dropped from model context. */
const KEEP_RECENT = 8;

/**
 * Keep the last `keepRecent` messages intact; older messages keep only their
 * text parts. A message with no text left is dropped. Persisted sessions still
 * hold the full parts — this only shapes what the model is asked to replay.
 */
export function trimHistory(messages: UIMessage[], keepRecent = KEEP_RECENT): UIMessage[] {
  const cut = Math.max(0, messages.length - keepRecent);
  return messages.flatMap((message, index) => {
    if (index >= cut) return [message];
    const parts = message.parts.filter((p) => p.type === 'text');
    return parts.length ? [{ ...message, parts }] : [];
  });
}
