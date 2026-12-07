import type { UIMessageChunk } from 'ai';

const RETENTION_MS = 5 * 60_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;

interface Subscriber {
  push: (chunk: UIMessageChunk) => void;
  close: () => void;
}

export interface ActiveStream {
  id: string;
  userId: string;
  chunks: UIMessageChunk[];
  bytes: number;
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
 * Buffer a chunk for replay and push it to live subscribers. Past the buffer
 * budget chunks are still delivered live, but not retained: a later reconnect
 * replays only the buffered prefix (a deliberate, documented degradation).
 */
export function pushChunk(entry: ActiveStream, chunk: UIMessageChunk): void {
  const size = JSON.stringify(chunk).length;
  if (entry.bytes + size <= MAX_BUFFER_BYTES) {
    entry.chunks.push(chunk);
    entry.bytes += size;
  }
  for (const subscriber of entry.subscribers) subscriber.push(chunk);
}

/** Mark the stream finished, close subscribers, and keep a replay window. */
export function finishStream(entry: ActiveStream): void {
  if (entry.done) return;
  entry.done = true;
  for (const subscriber of entry.subscribers) subscriber.close();
  entry.subscribers.clear();
  entry.timer = setTimeout(() => {
    if (streams.get(entry.id) === entry) streams.delete(entry.id);
  }, RETENTION_MS);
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
