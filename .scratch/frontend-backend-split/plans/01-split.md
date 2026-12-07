# 01: 前后端分离（Vite client + Koa server + Agent Engine 门面）

**Goal:** 把 Next.js 单体拆成 `client/`（React + Vite + TS）与 `server/`（Koa + Agent Engine），保持聊天、续流、会话、MCP 全部功能等价。

**Architecture:** `server/` 保留现有 engine 目录结构（`agent/`、`tools/`、`mcp/`、`skills/`、`sessions/`、`lib/`、`config.ts`、`context/`），新增 `server/engine.ts` 作为唯一门面（`runTurn`、`getStatus`、`sessionStream`、`abortSession`、会话 CRUD）。`server/http/` 只做 Web `Request`/`Response` 与 Koa `ctx` 的编解码。`client/` 由 Vite 构建，dev 时 proxy `/api` 到 Koa，生产由 Koa 同源托管 `client/dist`。

**Tech Stack:** Vite 7 + React 19 + TS、Koa + `@koa/router` + `koa-static`、`tsx` 运行 server、Node 24 `node:sqlite`、AI SDK 7（协议不变）。

**Spec:** 本会话 grill 结论（Q1–Q9，全部按推荐）。

**Ticket:** 无。

**Global Constraints:**

- 术语遵循 `CONTEXT.md`：Session、Message、userId、Agent Engine。
- 架构决策遵循 `docs/adr/0002-vite-client-koa-server.md`。
- 通信协议不变：AI SDK `UIMessageStream` SSE + `useChat`，engine 返回 `Response`。
- 身份不变：`x-user-id` 头 + localStorage，不引入认证。
- 同源：dev 走 Vite proxy，生产 Koa 托管静态；不做 CORS。
- 数据目录不迁移：`users/`、`mcp.json`、`skills/` 仍在仓库根，`extensions.baseDir` 改为由 `server/config.ts` 位置推导。
- 一次性迁移：最后一并删除 Next 依赖与 `app/` 目录。
- 动态路由参数行为与现在一致。

**Checks:**

- `npm run typecheck`（root + client 两个 tsconfig）
- `npm test`（4 项 engine/store 自测）
- `npx tsx --test server/http/app.test.ts`
- `npm run dev` 后 curl 与 Playwright 回归

## Task 1: 目录迁移与 TypeScript/Vite 脚手架

**Files:**

- Move: `src/` → `server/`（`git mv`，保持子目录结构）
- Create: `shared/types.ts`（`SessionMeta`、`Session`，从 `server/sessions/types.ts` 移出）
- Create: `server/tsconfig.json`
- Create: `client/tsconfig.json`
- Create: `client/index.html`
- Create: `client/src/main.tsx`
- Create: `scripts/dev.mjs`
- Modify: `tsconfig.json`、`package.json`、`.gitignore`

**Interfaces:**

- Produces: 根 `tsconfig.json` 的 `@/*` → `server/*`（tsx 与 server typecheck 共用）
- Produces: `@shared/*` → `shared/*`（两侧 tsconfig）
- Produces: `shared/types.ts` 的 `SessionMeta`、`Session`
- Produces: `npm run dev` 一条命令并发 Vite + tsx watch

**Checks:** `npm run typecheck`, `npm test`

- [ ] **Step 1: 移动目录并建 shared 类型**

```bash
git mv src server
mkdir -p shared client/src scripts
git mv server/sessions/types.ts shared/types.ts
```

`shared/types.ts` 内容不变（`import type { UIMessage } from 'ai'` 的 `SessionMeta` / `Session`）。`server/sessions/store.ts` 改为 `import type { Session, SessionMeta } from '@shared/types';`，并删除 `server/sessions/types.ts` 的引用。

- [ ] **Step 2: 根 tsconfig（server 视角）**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "types": ["node"],
    "baseUrl": ".",
    "paths": { "@/*": ["./server/*"], "@shared/*": ["./shared/*"] }
  },
  "include": ["server/**/*.ts", "shared/**/*.ts"]
}
```

- [ ] **Step 3: client tsconfig**

```json
{
  "extends": "../tsconfig.json",
  "compilerOptions": {
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "types": [],
    "baseUrl": ".",
    "paths": { "@shared/*": ["../shared/*"] }
  },
  "include": ["src/**/*.ts", "src/**/*.tsx"]
}
```

- [ ] **Step 4: package.json scripts 与依赖**

```json
{
  "scripts": {
    "dev": "node scripts/dev.mjs",
    "dev:server": "tsx watch server/index.ts",
    "dev:client": "vite --config client/vite.config.ts",
    "build": "vite build --config client/vite.config.ts",
    "start": "NODE_ENV=production tsx server/index.ts",
    "typecheck": "tsc --noEmit && tsc -p client --noEmit",
    "test": "tsx server/lib/sandbox.test.ts && tsx server/sessions/store.test.ts && tsx server/agent/history.test.ts && tsx server/agent/active-streams.test.ts",
    "test:http": "tsx --test server/http/app.test.ts"
  }
}
```

```bash
npm i koa @koa/router koa-static koa-send
npm i -D vite @vitejs/plugin-react @types/koa @types/koa__router @types/koa-static @types/koa-send
```

- [ ] **Step 5: 零依赖 dev 脚本**

```js
// scripts/dev.mjs
import { spawn } from 'node:child_process';

const children = [
  spawn('npm', ['run', 'dev:server'], { stdio: 'inherit' }),
  spawn('npm', ['run', 'dev:client'], { stdio: 'inherit' }),
];

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', stop);
```

- [ ] **Step 6: 跑 typecheck 与 engine 自测**

```bash
npm run typecheck
npm test
```

Expected: typecheck 通过（此时 `app/` 尚未在新 tsconfig 范围，Next 相关文件不被检查），4 项自测通过。

## Task 2: Agent Engine 门面与 Koa HTTP 层

**Files:**

- Create: `server/engine.ts`
- Create: `server/http/bridge.ts`
- Create: `server/http/routes.ts`
- Create: `server/http/handlers/{chat,stream,sessions,mcp,oauth}.ts`（从 `app/api/**/route.ts` 搬逻辑，签名改为函数）
- Create: `server/http/app.ts`
- Create: `server/index.ts`
- Modify: `server/config.ts`（`process.cwd()` → 由文件位置推导仓库根）

**Interfaces:**

- Produces: `runTurn(userId, sessionId, messages) => Promise<Response>`
- Produces: `getStatus(userId) => Promise<{ workspaceRoot, provider, model, mcp, skills }>`
- Produces: `sessionStreamResponse(userId, sessionId) => Response | null`
- Produces: `abortSession(userId, sessionId) => boolean`
- Produces: `listSessionMeta(userId)`, `readSession(userId, id)`, `renameSessionTitle(userId, id, title)`, `removeSession(userId, id)`
- Produces: `createApp({ staticDir? }) => Koa`
- Consumes: Task 1 的目录迁移与 `@shared/types`

**Checks:** `npm run typecheck`, `curl` 冒烟

- [ ] **Step 1: engine 门面**

```ts
// server/engine.ts
import { createUIMessageStream, createUIMessageStreamResponse, toUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai';
import { runAgent } from './agent/loop';
import { runWithWriter } from './agent/stream-context';
import { createStream, finishStream, getStream, pushChunk, subscribe } from './agent/active-streams';
import { trimHistory } from './agent/history';
import { config, extensions } from './config';
import { mcpPool } from './mcp/manager';
import { loadSkills } from './skills';
import { buildContext, ensureContextDirs, runWithContext, type RequestContext } from './context/request-context';
import { deleteSession, getSession, isValidSessionId, listSessions, renameSession, saveSession } from './sessions/store';
import type { Session, SessionMeta } from '@shared/types';

function contextFor(userId: string): RequestContext {
  return buildContext(userId, extensions.baseDir);
}

export async function runTurn(userId: string, sessionId: string | null, messages: UIMessage[]): Promise<Response> {
  const ctx = contextFor(userId);
  await ensureContextDirs(ctx);
  // ...以下函数体直接搬 app/api/chat/route.ts 的 POST 主体：
  // 开始时 saveSession、createStream、createUIMessageStream(+onEnd/onError)、
  // pipeTo 后台消费 + 广播、返回 createUIMessageStreamResponse({ stream: subscribe(entry) })。
}

export async function getStatus(userId: string) { /* 搬 app/api/chat/route.ts 的 GET */ }

export function sessionStreamResponse(userId: string, id: string): Response | null {
  if (!isValidSessionId(id)) return new Response(null, { status: 400 });
  const entry = getStream(id);
  if (!entry || entry.userId !== userId) return new Response(null, { status: 204 });
  return createUIMessageStreamResponse({ stream: subscribe(entry), headers: { 'Cache-Control': 'no-store' } });
}

export function abortSession(userId: string, id: string): boolean {
  const entry = isValidSessionId(id) ? getStream(id) : undefined;
  const owned = Boolean(entry && entry.userId === userId);
  if (owned) entry!.abortController.abort();
  return owned;
}

export function listSessionMeta(userId: string): SessionMeta[] {
  return listSessions(contextFor(userId).sessionsDbPath);
}

export function readSession(userId: string, id: string): Session | null {
  return isValidSessionId(id) ? getSession(contextFor(userId).sessionsDbPath, id) : null;
}

export function renameSessionTitle(userId: string, id: string, title: string): boolean {
  return isValidSessionId(id) && renameSession(contextFor(userId).sessionsDbPath, id, title);
}

export function removeSession(userId: string, id: string): boolean {
  return isValidSessionId(id) && deleteSession(contextFor(userId).sessionsDbPath, id);
}
```

- [ ] **Step 2: config 数据根改为推导**

```ts
// server/config.ts
const serverDir = import.meta.dirname;          // <repo>/server
const repoRoot = path.resolve(serverDir, '..');

// 原有 process.cwd() 全部替换为 repoRoot：
baseDir: path.resolve(process.env.AGENT_BASE_DIR ?? repoRoot),
mcpConfigPath: path.resolve(process.env.AGENT_MCP_CONFIG ?? path.join(repoRoot, 'mcp.json')),
skillsDir: path.resolve(process.env.AGENT_SKILLS_DIR ?? path.join(repoRoot, 'skills')),
workspaceRoot: path.resolve(process.env.AGENT_WORKSPACE_ROOT ?? path.join(repoRoot, 'agent-workspace')),
```

Expected: 迁移后 `users/`、`mcp.json`、`skills/` 仍解析到仓库根，不受启动目录影响。

- [ ] **Step 3: Koa ↔ Web Request/Response 桥**

```ts
// server/http/bridge.ts
import { Readable } from 'node:stream';
import type { Context } from 'koa';

export async function toWebRequest(ctx: Context): Promise<Request> {
  const url = new URL(ctx.url, `http://${ctx.host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(ctx.headers)) {
    if (Array.isArray(value)) headers.set(key, value.join(', '));
    else if (value !== undefined) headers.set(key, value);
  }
  const method = ctx.method.toUpperCase();
  let body: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks: Buffer[] = [];
    for await (const chunk of ctx.req) chunks.push(chunk as Buffer);
    body = chunks.length ? Buffer.concat(chunks) : undefined;
  }
  return new Request(url, { method, headers, body });
}

export function writeWebResponse(ctx: Context, response: Response): void {
  ctx.status = response.status;
  response.headers.forEach((value, key) => ctx.set(key, value));
  ctx.body = response.body
    ? Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream)
    : '';
}

type WebHandler = (
  req: Request,
  ctx: { params: Promise<Record<string, string>> },
) => Promise<Response>;

export function bridge(handler: WebHandler) {
  return async (ctx: Context): Promise<void> => {
    const request = await toWebRequest(ctx);
    const response = await handler(request, {
      params: Promise.resolve(ctx.params as Record<string, string>),
    });
    writeWebResponse(ctx, response);
  };
}
```

- [ ] **Step 4: 路由表与 handler 迁移**

```ts
// server/http/routes.ts
import Router from '@koa/router';
import { bridge } from './bridge';
import { chatGet, chatPost } from './handlers/chat';
import { streamDelete, streamGet } from './handlers/stream';
import { sessionDelete, sessionGet, sessionPatch, sessionsGet } from './handlers/sessions';
import { mcpDelete, mcpGet, mcpPatch, mcpPost, mcpPut } from './handlers/mcp';
import { oauthCallback, oauthStart, oauthTokenDelete, oauthTokenGet, oauthTokenPut } from './handlers/oauth';

export function createApiRouter(): Router {
  const router = new Router();
  router.get('/api/chat', bridge(chatGet));
  router.post('/api/chat', bridge(chatPost));
  router.get('/api/chat/:id/stream', bridge(streamGet));
  router.delete('/api/chat/:id/stream', bridge(streamDelete));
  router.get('/api/sessions', bridge(sessionsGet));
  router.get('/api/sessions/:id', bridge(sessionGet));
  router.patch('/api/sessions/:id', bridge(sessionPatch));
  router.delete('/api/sessions/:id', bridge(sessionDelete));
  router.get('/api/mcp', bridge(mcpGet));
  router.post('/api/mcp', bridge(mcpPost));
  router.put('/api/mcp', bridge(mcpPut));
  router.patch('/api/mcp', bridge(mcpPatch));
  router.delete('/api/mcp', bridge(mcpDelete));
  router.post('/api/mcp/oauth/start', bridge(oauthStart));
  router.get('/api/mcp/oauth/callback', bridge(oauthCallback));
  router.get('/api/mcp/oauth/token', bridge(oauthTokenGet));
  router.put('/api/mcp/oauth/token', bridge(oauthTokenPut));
  router.delete('/api/mcp/oauth/token', bridge(oauthTokenDelete));
  return router;
}
```

`server/http/handlers/*.ts`：把 `app/api/**/route.ts` 的 handler 主体原样搬来，改为命名导出（`export async function chatPost(req: Request)`）。会话与流 handler 改为调用 engine 门面；MCP/OAuth handler 直接调用 `server/mcp/*`。`resolveUserId` 抽到 `server/http/user.ts` 供所有 handler 共用。

- [ ] **Step 5: Koa app 与入口**

```ts
// server/http/app.ts
import Koa from 'koa';
import serve from 'koa-static';
import send from 'koa-send';
import { createApiRouter } from './routes';

export function createApp(options: { staticDir?: string } = {}): Koa {
  const app = new Koa();
  app.use(async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      console.error('[http] unhandled error:', error);
      ctx.status = 500;
      ctx.body = 'Internal server error';
    }
  });
  const router = createApiRouter();
  app.use(router.routes());
  app.use(router.allowedMethods());
  if (options.staticDir) {
    app.use(serve(options.staticDir));
    app.use(async (ctx) => {
      if (ctx.method === 'GET' && !ctx.path.startsWith('/api/')) {
        await send(ctx, 'index.html', { root: options.staticDir! });
      }
    });
  }
  return app;
}
```

```ts
// server/index.ts
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './http/app';

const port = Number(process.env.PORT ?? 3001);
const dist = path.resolve(import.meta.dirname, '../client/dist');
const app = createApp({ staticDir: fs.existsSync(dist) ? dist : undefined });
app.listen(port, '127.0.0.1', () => {
  console.log(`[server] http://127.0.0.1:${port}`);
});
```

- [ ] **Step 6: 起 server 并 curl 冒烟**

```bash
npm run dev:server > /tmp/koa.log 2>&1 &
sleep 4
curl -sS 'http://127.0.0.1:3001/api/sessions' -H 'x-user-id: split-check'; echo
curl -sS -o /dev/null -w '%{http_code}\n' 'http://127.0.0.1:3001/api/chat' -H 'x-user-id: split-check'
```

Expected: `{"sessions":[]}`；`/api/chat` 返回 200 且 JSON 含 `workspaceRoot`/`mcp`/`skills`。

## Task 3: 前端迁移到 Vite

**Files:**

- Move: `app/Chat.tsx` → `client/src/Chat.tsx`
- Move: `app/McpSettings.tsx` → `client/src/McpSettings.tsx`
- Move: `app/globals.css` → `client/src/globals.css`
- Create: `client/vite.config.ts`
- Create: `client/src/main.tsx`

**Interfaces:**

- Consumes: `/api/*` 经 Vite proxy 到 `127.0.0.1:3001`
- Consumes: `@shared/types` 的 `SessionMeta`
- Produces: dev URL `http://localhost:5173`

**Checks:** `npm run typecheck`, `npm run dev` 后浏览器冒烟

- [ ] **Step 1: 移动组件并去掉 Next 痕迹**

```bash
git mv app/Chat.tsx client/src/Chat.tsx
git mv app/McpSettings.tsx client/src/McpSettings.tsx
git mv app/globals.css client/src/globals.css
```

`client/src/Chat.tsx`：
- 删除首行 `'use client';`
- 删除未使用的 `import type { AgentTools } from '@/tools';`（它会唯一地把前端类型图绑到 server）
- `import type { SessionMeta } from '@/sessions/types';` → `import type { SessionMeta } from '@shared/types';`

其余逻辑与 API 路径（`/api/chat` 等）保持不变。

- [ ] **Step 2: Vite 配置（同源 proxy 是关键）**

```ts
// client/vite.config.ts
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const clientDir = import.meta.dirname;

export default defineConfig({
  root: clientDir,
  plugins: [react()],
  resolve: {
    alias: { '@shared': path.resolve(clientDir, '../shared') },
  },
  server: {
    port: 5173,
    // Keep Host as localhost:5173 so allowLocalManagement sees a same-origin
    // request from the proxied browser.
    proxy: { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } },
  },
  build: { outDir: path.resolve(clientDir, 'dist'), emptyOutDir: true },
});
```

- [ ] **Step 3: 入口 HTML 与 main**

```html
<!-- client/index.html -->
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Vercel Agent</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

```tsx
// client/src/main.tsx
import { createRoot } from 'react-dom/client';
import Chat from './Chat';
import './globals.css';

// No StrictMode: the chat effects must run once, matching the previous app.
createRoot(document.getElementById('root')!).render(<Chat />);
```

- [ ] **Step 4: 两进程联调**

```bash
npm run dev > /tmp/split-dev.log 2>&1 &
sleep 8
curl -sS -o /dev/null -w 'vite:%{http_code}\n' http://localhost:5173/
curl -sS http://localhost:5173/api/sessions -H 'x-user-id: split-check'; echo
```

Expected: `vite:200`；proxy 返回 `{"sessions":[]}`。

- [ ] **Step 5: 类型检查**

```bash
npm run typecheck
```

Expected: root 与 client 两套 tsconfig 均通过。

## Task 4: 删除 Next 与文档更新

**Files:**

- Delete: `app/`、`next.config.ts`、`next-env.d.ts`
- Modify: `package.json`、`tsconfig.json`、`.gitignore`、`AGENTS.md`、`README.md`、`.env.example`

**Interfaces:**

- Produces: 无 Next 依赖；`npm run build` / `npm start` 完全由 Vite + Koa 承担
- Produces: 文档中的端口、目录、数据根与新架构一致

**Checks:** `npm run typecheck`, `npm test`, `npm run build`

- [ ] **Step 1: 删除 Next 资产**

```bash
git rm -r app next.config.ts next-env.d.ts
```

`package.json`：删除 `next`、`@types/react-dom` 之外的 Next 相关脚本 `"lint": "next lint"`。
`tsconfig.json`：删除 `plugins: [{ "name": "next" }]`。
`.gitignore`：删除 `.next/` 与 `next-env.d.ts` 两行。

- [ ] **Step 2: AGENTS.md 去掉 Next 规则块**

删除 `<!-- BEGIN:nextjs-agent-rules -->…<!-- END:nextjs-agent-rules -->` 与 `<!-- BEGIN:nextjs-agent-upgrade -->…<!-- END -->` 两段（它们由 `next dev` 自动写入，Next 已移除）。

- [ ] **Step 3: README 与 .env.example**

README 更新：
- 架构段：`client/`（Vite + React + TS）↔ `server/`（Koa + Agent Engine），dev 两进程、生产单进程托管静态。
- Getting started：`npm i`、`npm run dev`（5173）、`npm run build && npm start`（3001）。
- 目录树：`client/src`、`server/{agent,tools,mcp,skills,sessions,http}`、`shared/`。
- MCP OAuth：回调 URL 开发是 `http://localhost:5173/api/mcp/oauth/callback`（经 proxy），生产是 `http://localhost:3001/...`。
- Sessions：数据仍在 `users/<id>/sessions.db`。

`.env.example` 增加：

```bash
# HTTP port for the Koa server (dev client proxies here).
# PORT=3001
```

并把 `AGENT_BASE_DIR` 注释改为"默认是仓库根（由 server/ 位置推导）"。

- [ ] **Step 4: 构建与全量自测**

```bash
npm run typecheck
npm test
npm run build
```

Expected: 三者均通过，`client/dist` 生成。

## Task 5: HTTP 测试与浏览器等价回归

**Files:**

- Create: `server/http/app.test.ts`
- Verify: 全链路

**Interfaces:**

- Consumes: `createApp()`（Task 2）
- Produces: `npm run test:http` 覆盖适配器与无需模型的路由

**Checks:** `npm test`, `npm run test:http`, Playwright 清单

- [ ] **Step 1: HTTP 适配器测试**

```ts
// server/http/app.test.ts
import assert from 'node:assert';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApp } from './app';

test('api routes answer through the Koa bridge', async () => {
  const server = createApp().listen(0);
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    const list = await fetch(`${base}/api/sessions`, { headers: { 'x-user-id': 'http-test' } });
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), { sessions: [] });

    const bad = await fetch(`${base}/api/sessions/not-a-uuid`, {
      method: 'DELETE',
      headers: { 'x-user-id': 'http-test' },
    });
    assert.equal(bad.status, 400);

    const missing = await fetch(`${base}/api/does-not-exist`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});
```

```bash
npx tsx --test server/http/app.test.ts
```

Expected: 1 test passed。

- [ ] **Step 2: Playwright 等价清单**

用 Playwright MCP 工具，`?userId=split-e2e`：

1. 打开 `http://localhost:5173/?userId=split-e2e`，页面空态正常，顶栏会话下拉存在。
2. 发一条短消息，助手流式回复出现。
3. 生成中途刷新，断言回复继续增长且只有 1 条 assistant（续流）。
4. 会话下拉出现该会话标题；点「新对话」清空；切回后恢复。
5. 发送长文本后点 Stop，断言停止增长；刷新后已生成部分仍在。
6. 打开「⚙ 管理」，MCP 列表渲染、可关闭（管理 API 经 proxy 且同源校验通过）。

Expected: 六项全过，无 CORS/403 错误。

- [ ] **Step 3: 清理并跑最终检查**

```bash
rm -rf users/split-e2e users/split-check users/http-test
npm run typecheck
npm test
npm run test:http
git diff --check
```

Expected: 全部通过，无空白错误。
