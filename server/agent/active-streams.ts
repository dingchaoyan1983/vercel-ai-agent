import type { UIMessageChunk } from 'ai';

// Keep finished streams briefly for refresh/tab-switch races. If persisting the
// final messages failed, keep them much longer as the only recovery source.
export const RETENTION_SUCCESS_MS = 30_000;
export const RETENTION_FAILURE_MS = 5 * 60_000;
// Subagent snapshots are re-sent in full on every tool call, so a long task can
// produce megabytes of stream. 8 MB keeps normal sessions replayable.
// shortcut: full-snapshot data parts mean huge buffers; switch to deltas when
// replay needs to cover multi-MB task runs.
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;

interface Subscriber {
  push: (chunk: UIMessageChunk) => void;
  close: () => void;
}

export interface ActiveStream {
  id: string;
  userId: string;
  chunks: UIMessageChunk[];
  bytes: number;
  /** True once chunks were dropped past the buffer budget (replay is partial). */
  truncated: boolean;
  done: boolean;
  subscribers: Set<Subscriber>;
  abortController: AbortController;
  timer?: ReturnType<typeof setTimeout>;
}

const streams = new Map<string, ActiveStream>();

/** Start (or restart) the stream for a session; the old one is aborted. */
export function createStream(id: string, userId: string): ActiveStream {
  const previous = streams.get(id);
  if (previous) {
    previous.abortController.abort();
    if (previous.timer) clearTimeout(previous.timer);
  }
  const entry: ActiveStream = {
    id,
    userId,
    chunks: [],
    bytes: 0,
    truncated: false,
    done: false,
    subscribers: new Set(),
    abortController: new AbortController(),
  };
  streams.set(id, entry);
  return entry;
}

export function getStream(id: string): ActiveStream | undefined {
  return streams.get(id);
}

/**
 * Buffer a chunk for replay and push it to live subscribers. Once the buffer is
 * full nothing more is retained, so replayed chunks are always a clean prefix;
 * `truncated` tells callers a replay would be incomplete.
 */
export function pushChunk(entry: ActiveStream, chunk: UIMessageChunk): void {
  const size = JSON.stringify(chunk).length;
  if (!entry.truncated && entry.bytes + size <= MAX_BUFFER_BYTES) {
    entry.chunks.push(chunk);
    entry.bytes += size;
  } else {
    entry.truncated = true;
  }
  for (const subscriber of entry.subscribers) subscriber.push(chunk);
}

/** Mark the stream finished, close subscribers, and keep a replay window. */
export function finishStream(entry: ActiveStream, retentionMs = RETENTION_SUCCESS_MS): void {
  if (entry.done) return;
  entry.done = true;
  for (const subscriber of entry.subscribers) subscriber.close();
  entry.subscribers.clear();
  entry.timer = setTimeout(() => {
    if (streams.get(entry.id) === entry) streams.delete(entry.id);
  }, retentionMs);
  (entry.timer as { unref?: () => void }).unref?.();
}

/** Replay everything buffered so far, then follow live chunks. */
export function subscribe(entry: ActiveStream): ReadableStream<UIMessageChunk> {
  let subscriber: Subscriber | null = null;
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of entry.chunks) controller.enqueue(chunk);
      if (entry.done) {
        controller.close();
        return;
      }
      const self: Subscriber = {
        push: (chunk) => {
          try {
            controller.enqueue(chunk);
          } catch {
            entry.subscribers.delete(self);
          }
        },
        close: () => {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        },
      };
      subscriber = self;
      entry.subscribers.add(self);
    },
    cancel() {
      if (subscriber) entry.subscribers.delete(subscriber);
    },
  });
}
