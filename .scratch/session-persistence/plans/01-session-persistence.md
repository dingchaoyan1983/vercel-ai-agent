# 01: Session 与 Message 持久化

**Goal:** 把聊天消息持久化到 SQLite，支持刷新恢复、会话切换、新对话与删除；刷新时正在进行的一轮回答能自动续上。

**Architecture:** 每个用户一个 `users/<id>/sessions.db`，两张表：`sessions`（一行一个 Session）与 `messages`（一行一条 Message，按 seq 排序）。每轮在一事务内整体替换该会话的消息行。客户端首次发送时生成 UUID，经 `x-session-id` 头传输；服务端在开始与流结束各写一次库。生成任务与 HTTP 响应解耦：后台消费 UI 消息流，写入内存缓冲并向订阅者广播；`GET /api/chat/:id/stream` 重放并续订阅，刷新后接回同一条流。

**Tech Stack:** Next.js 16 route handlers、`node:sqlite`（Node 24 内置）、AI SDK v7（`createUIMessageStream` / `resumeStream`）、`tsx` + `node:assert`。

**Spec:** 本会话 grill 结论（Q1–Q14，全部按推荐）。

**Ticket:** 无（用户直接请求）。

**Global Constraints:**

- 术语遵循 `CONTEXT.md`：Session、Message、userId。
- 存储遵循 `docs/adr/0001-session-store-sqlite-two-tables.md`：`sessions` + `messages` 两表、每用户一个 db、整写替换。
- 不新增依赖；用 `node:sqlite`。
- 写库失败不得中断回复流（只记日志）。
- 流缓冲在进程内存：结束后保留 5 分钟可重放，单流最多缓冲 2 MB。
- dev 重启/热重载丢进行中的流，客户端回落 DB 内容。
- 多标签页最后写入者赢，不做乐观锁。
- 路由 `params` 是 `Promise`（Next 16）。
- 跨用户读取由 db 路径与不可猜的 UUID 隔离。

**Checks:**

- `npm run typecheck`
- `npx tsx src/sessions/store.test.ts`
- `npx tsx src/agent/history.test.ts`
- `npx tsx src/agent/active-streams.test.ts`
- 全量：`npm test`

## Task 1: 会话存储层与测试

**Files:**

- Create: `src/sessions/types.ts`
- Create: `src/sessions/store.ts`
- Create: `src/sessions/store.test.ts`
- Modify: `src/context/request-context.ts:18-32,50-62`

**Interfaces:**

- Produces: `SessionMeta`, `Session`（`src/sessions/types.ts`）
- Produces: `listSessions(dbPath, limit?)`, `getSession(dbPath, id)`, `saveSession(dbPath, id, messages)`, `renameSession(dbPath, id, title)`, `deleteSession(dbPath, id)`, `isValidSessionId(raw)`
- Produces: `RequestContext.sessionsDbPath`

**Checks:** `npm run typecheck`, `npx tsx src/sessions/store.test.ts`

- [ ] **Step 1: 写失败的存储测试**

覆盖：UUID 校验、默认标题、整写替换、重名不新增、`metadata` 往返、改名、删除级联、两表行数。测试用 `DatabaseSync` 直接断言 `sessions` 与 `messages` 的行数（整写后不残留旧行）。

Expected: `./store` 不存在，测试报错。

- [ ] **Step 2: 创建类型文件**

```ts
// src/sessions/types.ts
import type { UIMessage } from 'ai';

export interface SessionMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface Session extends SessionMeta {
  messages: UIMessage[];
}
```

- [ ] **Step 3: 实现两表存储层**

```sql
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE messages (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  id TEXT NOT NULL,
  role TEXT NOT NULL,
  parts TEXT NOT NULL,
  metadata TEXT,
  PRIMARY KEY (session_id, seq)
);
```

`openDb` 每次连接设置 `PRAGMA busy_timeout = 2000` 与 `PRAGMA foreign_keys = ON`（外键级联依赖它）。`saveSession` 在 `BEGIN IMMEDIATE` 事务里 upsert session、`DELETE FROM messages WHERE session_id = ?`、逐条 INSERT（`seq` 从 0），失败 ROLLBACK。`getSession` 按 `seq` 读回并 `JSON.parse` parts/metadata。标题只在创建时由首条用户文本派生。

- [ ] **Step 4: 给 RequestContext 增加 db 路径**

```ts
  /** Per-user SQLite database holding Sessions: <base>/users/<id>/sessions.db */
  sessionsDbPath: string;
```

```ts
    sessionsDbPath: path.join(userRoot, 'sessions.db'),
```

- [ ] **Step 5: 跑存储测试与类型检查**

```bash
npx tsx src/sessions/store.test.ts
npm run typecheck
```

Expected: 输出 `✓ session store checks passed`，typecheck 通过。

## Task 2: 历史裁剪与测试

**Files:**

- Create: `src/agent/history.ts`
- Create: `src/agent/history.test.ts`

**Interfaces:**

- Produces: `trimHistory(messages: UIMessage[], keepRecent?: number): UIMessage[]`
- Consumed by Task 4 的 `POST /api/chat`

**Checks:** `npm run typecheck`, `npx tsx src/agent/history.test.ts`

- [ ] **Step 1: 写失败的裁剪测试**

```ts
// src/agent/history.test.ts
import assert from 'node:assert';
import type { UIMessage, UIMessagePart } from 'ai';
import { trimHistory } from './history';

function msg(i: number, role: 'user' | 'assistant', withTool: boolean): UIMessage {
  const parts: UIMessagePart[] = [{ type: 'text', text: `text-${i}` }];
  if (withTool) {
    parts.push({
      type: 'tool-read_file',
      toolCallId: `call-${i}`,
      state: 'output-available',
      input: { path: `f${i}.txt` },
      output: { content: 'x'.repeat(10_000) },
    } as UIMessagePart);
  }
  return { id: `m${i}`, role, parts };
}

const history = Array.from({ length: 12 }, (_, i) => msg(i, i % 2 ? 'assistant' : 'user', true));

// Older messages keep only text parts.
const trimmed = trimHistory(history, 8);
assert.deepEqual(trimmed.find((m) => m.id === 'm0')!.parts, [{ type: 'text', text: 'text-0' }]);

// Newest messages are untouched.
assert.deepEqual(trimmed.find((m) => m.id === 'm11')!.parts, history[11].parts);

// Tool-only messages in the old window are dropped entirely.
const toolOnly: UIMessage[] = [
  {
    id: 'old',
    role: 'assistant',
    parts: [
      { type: 'tool-read_file', toolCallId: 'c', state: 'output-available', input: {}, output: {} } as UIMessagePart,
    ],
  },
  ...history.slice(4),
];
assert.equal(trimHistory(toolOnly, 8).some((m) => m.id === 'old'), false);

console.log('✓ history trim checks passed');
```

Expected: `./history` 不存在，测试报错。

- [ ] **Step 2: 实现裁剪**

```ts
// src/agent/history.ts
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
```

- [ ] **Step 3: 跑裁剪测试**

```bash
npx tsx src/agent/history.test.ts
npm run typecheck
```

Expected: 输出 `✓ history trim checks passed`，typecheck 通过。

## Task 3: 会话 API 路由

**Files:**

- Create: `app/api/sessions/route.ts`
- Create: `app/api/sessions/[id]/route.ts`

**Interfaces:**

- Consumes: Task 1 的存储函数与 `isValidSessionId`
- Produces: `GET /api/sessions` → `{ sessions: SessionMeta[] }`
- Produces: `GET /api/sessions/:id` → `{ session: Session }`；`PATCH { title }`；`DELETE`
- 用户解析与 `app/api/mcp/route.ts` 一致：`x-user-id` 或 `?userId=`

**Checks:** `npm run typecheck`，curl 验证

- [ ] **Step 1: 列表路由**

```ts
// app/api/sessions/route.ts
import { extensions } from '@/config';
import { buildContext, sanitizeUserId } from '@/context/request-context';
import { listSessions } from '@/sessions/store';

export const dynamic = 'force-dynamic';

function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  const raw = req.headers.get('x-user-id') ?? url.searchParams.get('userId');
  return sanitizeUserId(raw);
}

/** GET /api/sessions — the caller's sessions, newest first. */
export async function GET(req: Request) {
  const ctx = buildContext(resolveUserId(req), extensions.baseDir);
  return Response.json({ sessions: listSessions(ctx.sessionsDbPath) });
}
```

- [ ] **Step 2: 单会话路由**

```ts
// app/api/sessions/[id]/route.ts
import { z } from 'zod';
import { extensions } from '@/config';
import { buildContext, sanitizeUserId } from '@/context/request-context';
import { deleteSession, getSession, isValidSessionId, renameSession } from '@/sessions/store';

export const dynamic = 'force-dynamic';

function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  const raw = req.headers.get('x-user-id') ?? url.searchParams.get('userId');
  return sanitizeUserId(raw);
}

function dbPath(req: Request): string {
  return buildContext(resolveUserId(req), extensions.baseDir).sessionsDbPath;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  const session = getSession(dbPath(req), id);
  if (!session) return Response.json({ error: 'Session not found.' }, { status: 404 });
  return Response.json({ session });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  const parsed = z.object({ title: z.string().trim().min(1).max(200) }).safeParse(body);
  if (!parsed.success) return Response.json({ error: 'title is required.' }, { status: 400 });
  if (!renameSession(dbPath(req), id, parsed.data.title)) {
    return Response.json({ error: 'Session not found.' }, { status: 404 });
  }
  return Response.json({ ok: true });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  return Response.json({ ok: true, removed: deleteSession(dbPath(req), id) });
}
```

- [ ] **Step 3: curl 验证路由**

```bash
npm run dev > /tmp/dev-sessions.log 2>&1 &
sleep 10
curl -sS http://localhost:3000/api/sessions -H 'x-user-id: route-check'; echo
curl -sS -X DELETE http://localhost:3000/api/sessions/not-a-uuid -H 'x-user-id: route-check'; echo
```

Expected: 依次为 `{"sessions":[]}` 和 `{"error":"Invalid session id."}`。

## Task 4: 可恢复流与持久化接线

**Files:**

- Create: `src/agent/active-streams.ts`
- Create: `src/agent/active-streams.test.ts`
- Create: `app/api/chat/[id]/stream/route.ts`
- Modify: `app/api/chat/route.ts:1-18,53-84`
- Modify: `src/agent/loop.ts:34-57`（`runAgent` 接受 `abortSignal`）

**Interfaces:**

- Produces: `createStream(id)`, `getStream(id)`, `pushChunk(entry, chunk)`, `finishStream(entry)`, `subscribe(entry)`（`src/agent/active-streams.ts`）
- Produces: `GET /api/chat/:id/stream` → 重放 + 续订阅，无活动流返回 204；`DELETE /api/chat/:id/stream` → abort 后台任务
- Produces: `runAgent(messages, abortSignal?)`
- Consumes: `isValidSessionId`, `saveSession`（Task 1）、`trimHistory`（Task 2）

**Checks:** `npm run typecheck`, `npx tsx src/agent/active-streams.test.ts`

- [ ] **Step 1: 写失败的缓冲测试**

```ts
// src/agent/active-streams.test.ts
import assert from 'node:assert';
import type { UIMessageChunk } from 'ai';
import {
  createStream,
  finishStream,
  getStream,
  pushChunk,
  subscribe,
} from './active-streams';

const id = '11111111-2222-3333-4444-555555555555';
const delta = (text: string): UIMessageChunk => ({ type: 'text-delta', id: 't', delta: text });

const entry = createStream(id);
assert.equal(getStream(id), entry);

const reader = subscribe(entry).getReader();
pushChunk(entry, delta('hi'));
assert.equal(((await reader.read()).value as { delta?: string }).delta, 'hi');

// A new stream for the same id aborts the previous generation.
const second = createStream(id);
assert.ok(entry.abortController.signal.aborted);
assert.equal(getStream(id), second);

// Replay: a finished stream can be read from the beginning again.
pushChunk(second, delta('done'));
finishStream(second);
const replay = subscribe(second).getReader();
assert.equal(((await replay.read()).value as { delta?: string }).delta, 'done');
assert.equal((await replay.read()).done, true);

// Budget: buffered bytes stay under 2 MB.
const big = createStream('22222222-2222-3333-4444-555555555555');
for (let i = 0; i < 40; i += 1) pushChunk(big, delta('x'.repeat(100_000)));
assert.ok(big.bytes <= 2 * 1024 * 1024);

console.log('✓ active stream checks passed');
```

Expected: `./active-streams` 不存在，测试报错。

- [ ] **Step 2: 实现缓冲与广播**

```ts
// src/agent/active-streams.ts
import type { UIMessageChunk } from 'ai';

const RETENTION_MS = 5 * 60_000;
const MAX_BUFFER_BYTES = 2 * 1024 * 1024;

interface Subscriber {
  push: (chunk: UIMessageChunk) => void;
  close: () => void;
}

export interface ActiveStream {
  id: string;
  chunks: UIMessageChunk[];
  bytes: number;
  done: boolean;
  subscribers: Set<Subscriber>;
  abortController: AbortController;
  timer?: ReturnType<typeof setTimeout>;
}

const streams = new Map<string, ActiveStream>();

/** Start (or restart) the stream for a session; the old one is aborted. */
export function createStream(id: string): ActiveStream {
  const previous = streams.get(id);
  if (previous) {
    previous.abortController.abort();
    if (previous.timer) clearTimeout(previous.timer);
  }
  const entry: ActiveStream = {
    id,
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
 * budget chunks are still delivered live, but not retained for replay.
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
```

- [ ] **Step 3: 让 runAgent 接受中止信号**

```ts
// src/agent/loop.ts
export async function runAgent(messages: UIMessage[], abortSignal?: AbortSignal) {
  // ...unchanged until the stream call
  return agent.stream({ messages: modelMessages, abortSignal });
}
```

- [ ] **Step 4: 流路由**

```ts
// app/api/chat/[id]/stream/route.ts
import { createUIMessageStreamResponse } from 'ai';
import { getStream, subscribe } from '@/agent/active-streams';
import { isValidSessionId } from '@/sessions/store';

export const dynamic = 'force-dynamic';

/** GET — replay a session's in-flight (or recently finished) stream. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidSessionId(id)) return new Response(null, { status: 400 });
  const entry = getStream(id);
  if (!entry) return new Response(null, { status: 204 });
  return createUIMessageStreamResponse({
    stream: subscribe(entry),
    headers: { 'Cache-Control': 'no-store' },
  });
}

/** DELETE — abort the generation running for this session. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const entry = isValidSessionId(id) ? getStream(id) : undefined;
  entry?.abortController.abort();
  return Response.json({ ok: true, aborted: Boolean(entry) });
}
```

- [ ] **Step 5: 重写 POST，让生成脱离 HTTP 响应**

```ts
// app/api/chat/route.ts — imports
import { createStream, finishStream, pushChunk, subscribe } from '@/agent/active-streams';
import { trimHistory } from '@/agent/history';
import { isValidSessionId, saveSession } from '@/sessions/store';
```

```ts
// 在 `const { messages } = await req.json();` 校验之后
  const sessionHeader = req.headers.get('x-session-id');
  const sessionId = isValidSessionId(sessionHeader) ? sessionHeader : null;

  // Persist the user's message immediately, so a refresh mid-reply still shows it.
  if (sessionId) {
    try {
      saveSession(ctx.sessionsDbPath, sessionId, messages);
    } catch (error) {
      console.error('[sessions] initial save failed:', error);
    }
  }

  const entry = sessionId ? createStream(sessionId) : null;

  const stream = createUIMessageStream({
    originalMessages: messages,
    onEnd: ({ messages: finalMessages }) => {
      if (sessionId) {
        try {
          saveSession(ctx.sessionsDbPath, sessionId, finalMessages);
        } catch (error) {
          console.error('[sessions] save failed:', error);
        }
      }
      if (entry) finishStream(entry);
    },
    onError: (error) => {
      if (entry) finishStream(entry);
      return error instanceof Error ? `Agent error: ${error.message}` : String(error);
    },
    execute: async ({ writer }) => {
      await runWithContext(ctx, () =>
        runWithWriter(writer, async () => {
          const result = await runAgent(trimHistory(messages), entry?.abortController.signal);
          writer.merge(toUIMessageStream({ stream: result.stream }));
        }),
      );
    },
  });

  const headers = { 'x-agent-workspace': ctx.workspaceRoot };

  if (!entry) {
    return createUIMessageStreamResponse({ stream, headers });
  }

  // Detach generation from the response: consume in the background, buffer and
  // broadcast. The HTTP response is just the first subscriber.
  void stream
    .pipeTo(
      new WritableStream<UIMessageChunk>({
        write: (chunk) => pushChunk(entry, chunk),
        close: () => finishStream(entry),
        abort: () => finishStream(entry),
      }),
    )
    .catch((error) => {
      console.error('[streams] background consume failed:', error);
      finishStream(entry);
    });

  return createUIMessageStreamResponse({ stream: subscribe(entry), headers });
```

导入 `UIMessageChunk` 类型：`import { createUIMessageStream, createUIMessageStreamResponse, toUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai';`

- [ ] **Step 6: 类型检查与单元测试**

```bash
npx tsx src/agent/active-streams.test.ts
npm run typecheck
```

Expected: `✓ active stream checks passed`，typecheck 通过。

- [ ] **Step 7: 端到端验证缓冲、重放与中止**

```bash
SID=$(uuidgen | tr 'A-Z' 'a-z')
curl -sS -N -X POST http://localhost:3000/api/chat \
  -H 'content-type: application/json' \
  -H 'x-user-id: route-check' \
  -H "x-session-id: $SID" \
  -d '{"messages":[{"id":"u1","role":"user","parts":[{"type":"text","text":"Count from 1 to 20 slowly, one number per line."}]}]}' \
  > /tmp/chat-a.txt &
sleep 2
curl -sS -N "http://localhost:3000/api/chat/$SID/stream" -H 'x-user-id: route-check' > /tmp/chat-b.txt
head -c 200 /tmp/chat-a.txt; echo; head -c 200 /tmp/chat-b.txt; echo
```

Expected: 两个文件都包含 `text-delta` 事件，且 `chat-b` 从流的开头重放。

```bash
curl -sS -X DELETE "http://localhost:3000/api/chat/$SID/stream" -H 'x-user-id: route-check'; echo
curl -sS -o /dev/null -w '%{http_code}\n' "http://localhost:3000/api/chat/$SID/stream"
```

Expected: `{"ok":true,"aborted":true}`；随后 GET 返回 `200`（已结束的流仍可重放）或 `204`（已超过 5 分钟）。

## Task 5: 前端会话切换、恢复与续流

**Files:**

- Modify: `app/Chat.tsx:1-12,516-620,629-690,710-800`
- Modify: `app/globals.css`（末尾追加）

**Interfaces:**

- Consumes: `SessionMeta`（`@/sessions/types`）、`/api/sessions`、`/api/sessions/:id`、`/api/chat/:id/stream`
- Produces: `x-session-id` 请求头、会话下拉、新对话、删除、刷新续流、Stop 同时中止服务端

**Checks:** `npm run typecheck`，浏览器验证（Task 6）

- [ ] **Step 1: 导入、state 与 refs**

```ts
// app/Chat.tsx — react 导入加入 useCallback
import { useCallback, useEffect, useRef, useState } from 'react';
```

```ts
// app/Chat.tsx — 类型导入
import type { SessionMeta } from '@/sessions/types';
```

```ts
// 在 `const [workspace, setWorkspace] = useState<string>('');` 之后
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const loadedFor = useRef<string | null>(null);
```

- [ ] **Step 2: transport 头与重连地址**

```ts
      headers: () => {
        const headers: Record<string, string> = {};
        if (userId) headers['x-user-id'] = userId;
        const sid = sessionIdRef.current;
        if (sid) headers['x-session-id'] = sid;
        return headers;
      },
      prepareReconnectToStreamRequest: ({ headers }) => {
        const sid = sessionIdRef.current;
        return sid ? { api: `/api/chat/${sid}/stream`, headers } : { api: '/api/chat/none/stream', headers };
      },
```

- [ ] **Step 3: 会话操作 helper**

```ts
  const refreshSessions = useCallback(async () => {
    const res = await fetch('/api/sessions', { headers: userId ? { 'x-user-id': userId } : {} });
    if (!res.ok) return;
    const data = await res.json();
    setSessions(Array.isArray(data.sessions) ? data.sessions : []);
  }, [userId]);

  // 历史里已回答的 ask_user 不应触发自动续跑，否则刷新会多发一轮请求。
  const markAnsweredAsks = useCallback((history: UIMessage[]) => {
    for (const m of history) {
      for (const p of m.parts) {
        if (p.type === 'tool-ask_user' && p.toolCallId) handledAsks.current.add(p.toolCallId);
      }
    }
  }, []);

  const openSession = useCallback(async (id: string) => {
    const res = await fetch(`/api/sessions/${id}`, { headers: userId ? { 'x-user-id': userId } : {} });
    if (!res.ok) return;
    const data = await res.json();
    const loaded: UIMessage[] = Array.isArray(data.session?.messages) ? data.session.messages : [];
    sessionIdRef.current = id;
    setSessionId(id);
    handledAsks.current.clear();
    markAnsweredAsks(loaded);
    setMessages(loaded);
    // Resume silently: 204 means nothing is in flight and status returns to ready.
    try {
      await resumeStream();
    } catch {
      /* keep the saved messages */
    }
  }, [userId, setMessages, markAnsweredAsks, resumeStream]);

  const startNewSession = useCallback(() => {
    sessionIdRef.current = null;
    setSessionId(null);
    handledAsks.current.clear();
    setMessages([]);
  }, [setMessages]);

  const ensureSessionId = useCallback(() => {
    if (!sessionIdRef.current) {
      sessionIdRef.current = crypto.randomUUID();
      setSessionId(sessionIdRef.current);
    }
    return sessionIdRef.current;
  }, []);

  const removeSession = useCallback(async (id: string) => {
    await fetch(`/api/sessions/${id}`, {
      method: 'DELETE',
      headers: userId ? { 'x-user-id': userId } : {},
    });
    await refreshSessions();
    if (sessionIdRef.current === id) startNewSession();
  }, [userId, refreshSessions, startNewSession]);

  const stopAndAbort = useCallback(() => {
    stop();
    const sid = sessionIdRef.current;
    if (sid) {
      void fetch(`/api/chat/${sid}/stream`, {
        method: 'DELETE',
        headers: userId ? { 'x-user-id': userId } : {},
      });
    }
  }, [stop, userId]);
```

`resumeStream` 需要从 useChat 解构：

```ts
  const { messages, sendMessage, status, stop, error, addToolOutput, setMessages, resumeStream } = useChat({
```

- [ ] **Step 4: 切用户/首次加载恢复最近会话并接回流**

```ts
  useEffect(() => {
    const key = userId || 'default';
    if (loadedFor.current === key) return;
    loadedFor.current = key;
    sessionIdRef.current = null;
    setSessionId(null);
    setMessages([]);
    handledAsks.current.clear();
    let cancelled = false;
    void (async () => {
      const headers = userId ? { 'x-user-id': userId } : {};
      const res = await fetch('/api/sessions', { headers });
      if (!res.ok || cancelled) return;
      const data = await res.json();
      const list: SessionMeta[] = Array.isArray(data.sessions) ? data.sessions : [];
      if (cancelled) return;
      setSessions(list);
      if (!list[0]) return;
      const one = await fetch(`/api/sessions/${list[0].id}`, { headers });
      if (!one.ok || cancelled) return;
      const detail = await one.json();
      const loaded: UIMessage[] = Array.isArray(detail.session?.messages) ? detail.session.messages : [];
      sessionIdRef.current = list[0].id;
      setSessionId(list[0].id);
      for (const m of loaded) {
        for (const p of m.parts) {
          if (p.type === 'tool-ask_user' && p.toolCallId) handledAsks.current.add(p.toolCallId);
        }
      }
      setMessages(loaded);
      // Reattach to an in-flight reply; 204 leaves status ready.
      try {
        await resumeStream();
      } catch {
        /* offline or no active stream: keep saved messages */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, setMessages, resumeStream]);

  useEffect(() => {
    if (status === 'ready') void refreshSessions();
  }, [status, refreshSessions]);
```

- [ ] **Step 5: 发送前确保有 session id**

```ts
        onSubmit={(e) => {
          e.preventDefault();
          if (input.trim() && !busy) {
            ensureSessionId();
            sendMessage({ text: input });
            setInput('');
          }
        }}
```

```tsx
              {suggestions.map((s) => (
                <button
                  key={s}
                  className="suggestion"
                  onClick={() => {
                    ensureSessionId();
                    sendMessage({ text: s });
                  }}
                >
                  {s}
                </button>
              ))}
```

- [ ] **Step 6: 顶栏会话控件**

```tsx
        {/* 放在 workspace 之后、user-switcher 之前 */}
        <div className="session-bar">
          <select
            className="session-select"
            value={sessionId ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              if (id) void openSession(id);
            }}
            disabled={busy}
            title="切换会话"
          >
            <option value="">{sessions.length ? '（新对话）' : '（暂无会话）'}</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
          <button type="button" className="btn-secondary" onClick={startNewSession} disabled={busy}>
            新对话
          </button>
          {sessionId && (
            <button
              type="button"
              className="link-btn danger"
              onClick={() => {
                if (window.confirm('删除这个会话？此操作不可恢复。')) void removeSession(sessionId);
              }}
              disabled={busy}
            >
              删除
            </button>
          )}
        </div>
```

- [ ] **Step 7: Stop 同时中止服务端**

```tsx
        {busy ? (
          <button type="button" className="btn stop" onClick={stopAndAbort}>
            Stop
          </button>
        ) : (
```

- [ ] **Step 8: 样式**

```css
/* app/globals.css — 末尾追加 */
.session-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}

.session-select {
  font-size: 12px;
  max-width: 220px;
  padding: 3px 6px;
  color: var(--text);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: 6px;
}
```

- [ ] **Step 9: 类型检查**

```bash
npm run typecheck
```

Expected: 通过。

## Task 6: 测试脚本、文档与端到端验证

**Files:**

- Modify: `package.json:7`（test 脚本）
- Modify: `README.md`（Sessions 一节）
- Verify: 浏览器端到端

**Interfaces:**

- Consumes: Task 1–5 全部产出
- Produces: `npm test` 跑全部自测；README 说明持久化与续流限制

**Checks:** `npm run typecheck` + `npm test` + 浏览器验证

- [ ] **Step 1: test 脚本包含全部自测**

```json
// package.json
"test": "tsx src/lib/sandbox.test.ts && tsx src/sessions/store.test.ts && tsx src/agent/history.test.ts && tsx src/agent/active-streams.test.ts"
```

- [ ] **Step 2: README 增加 Sessions 一节**

```md
### Sessions

Chat history is persisted per user in `users/<userId>/sessions.db` (SQLite).
Each conversation is one row holding its messages as JSON; the server writes it
when a reply starts and again when the stream ends, so a refresh mid-reply keeps
both the question and everything generated so far.

Generation is decoupled from the HTTP response: the server buffers the stream in
memory and `GET /api/chat/<sessionId>/stream` replays it and follows along, so
reloading the page resumes an in-flight reply (`useChat().resumeStream()`).

Limits, by design: the buffer lives in process memory (5 minutes after a reply
ends, 2 MB per reply, lost on dev restart), and `Stop` sends
`DELETE /api/chat/<sessionId>/stream` to abort the server-side run. Two tabs on
the same conversation are last-write-wins.

Only the last 8 messages keep their tool results when sent back to the model;
older tool calls are shown in the UI but not replayed.
```

- [ ] **Step 3: 全量检查**

```bash
npm run typecheck
npm test
```

Expected: 四条 `✓ ...` 与 typecheck 全部通过。

- [ ] **Step 4: 浏览器验证刷新续流**

用 Playwright MCP 工具：

1. 打开 `http://localhost:3000/?userId=sessions-e2e`
2. 发 `Count from 1 to 30 slowly, one number per line.`
3. 等正文出现 `1` 后约 1 秒，重新加载页面
4. 断言刷新后正文已包含已生成的数字，且等待 5 秒后正文继续变长（同一 assistant 消息，不出现第二条）
5. 点「新对话」→ 断言消息区回到空态；从下拉切回该会话 → 断言数字仍在
6. 发第二条消息后点 Stop，等 2 秒刷新，断言已生成部分仍在且不再增长

Expected: 刷新后回复继续生成且不重复；新对话清空；切回恢复；Stop 中止后续增长。

- [ ] **Step 5: 清理验证数据**

```bash
rm -rf users/sessions-e2e users/route-check
```

Expected: 目录不存在。
