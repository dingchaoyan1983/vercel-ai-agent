import { AsyncLocalStorage } from 'node:async_hooks';
import type { UIMessageStreamWriter } from 'ai';

/**
 * Request-scoped storage for the UI message stream writer.
 *
 * AI SDK's tool `execute` does NOT receive the stream writer, but tools such as
 * the `task` subagent need to push `data-*` parts into the same UI message
 * stream. We stash the writer here from the route handler and read it inside
 * the tool, keeping everything scoped per request via AsyncLocalStorage.
 */
const storage = new AsyncLocalStorage<UIMessageStreamWriter>();

export function runWithWriter<T>(
  writer: UIMessageStreamWriter,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(writer, fn);
}

export function getWriter(): UIMessageStreamWriter | undefined {
  return storage.getStore();
}
