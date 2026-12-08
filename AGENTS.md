# AGENTS.md

## Layout

- `client/` — React + Vite + TypeScript UI (port 5173 in dev).
- `server/` — Koa HTTP layer + Agent Engine (port 3001).
- `shared/` — types and small pure helpers used by both sides (Session, SessionMeta, tool-part and attachment rules).
- Data roots stay at the repository root: `users/`, `mcp.json`, `skills/`.

## Commands

- `npm run dev` — Vite (5173, proxies `/api`) and `tsx watch server/index.ts` (3001).
- `npm run typecheck` — server tsconfig, then `client/tsconfig.json`.
- `npm test` — engine/store self-checks.
- `npm run test:http` — Koa bridge route tests.

## Rules

- Keep the Agent Engine (`server/engine.ts`) free of HTTP-framework concerns. It
  may return standard `Response` objects for the SSE stream, but must not import
  Koa or read its context; the Koa layer only encodes requests and responses.
- Keep the AI SDK `UIMessageStream` protocol and `/api` paths unchanged unless a
  plan says otherwise.
