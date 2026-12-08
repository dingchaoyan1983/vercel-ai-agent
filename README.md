# Vercel Agent

An opencode-style autonomous coding agent built with the **Vercel AI SDK**.

It runs a multi-step agent loop (`streamText` + tools + `stopWhen(stepCountIs)`)
inside a **sandboxed workspace**, with tools for reading/editing files, searching
code, and running allow-listed shell commands. The frontend is a React + Vite
chat UI that renders tool calls as collapsible cards; the backend is a Koa
server around a transport-independent Agent Engine.

## Features

- **Agent loop** — model reasons, calls tools, observes results, repeats until done.
- **Tools**
  - `list_dir`, `glob`, `grep`, `read_file`, `write_file`, `edit_file`, `run_shell`
- **Sandbox** — every path is resolved and must stay inside the workspace root
  (`../` escapes rejected); `.git`, `.env`, `node_modules/.cache` blocked.
- **Shell safety** — allow-listed executables only; no pipes/chaining/redirection; timeout.
- **Streaming UI** — live text + tool call cards via `useChat`.

## Getting started

```bash
npm install
cp .env.example .env.local   # then set DEEPSEEK_API_KEY (or OPENAI_API_KEY)
npm run dev
```

Open http://localhost:5173. Vite serves the client and proxies `/api` to the Koa
server on `http://127.0.0.1:3001` (`npm run dev` starts both). The agent operates
inside `users/<userId>/workspace` under `AGENT_BASE_DIR`, which defaults to the
project root.

For a production build, run `npm run build` then `npm start`; Koa serves
`client/dist` and the API from the same origin on port 3001 (override with
`PORT`).

### LLM provider

Uses **DeepSeek** by default (`@ai-sdk/deepseek`, base URL `https://api.deepseek.com`).
Switch providers with env vars:

```bash
# DeepSeek (default)
AGENT_PROVIDER=deepseek
DEEPSEEK_API_KEY=sk-...
AGENT_MODEL=deepseek-chat         # or deepseek-reasoner

# OpenAI
AGENT_PROVIDER=openai
OPENAI_API_KEY=sk-...
AGENT_MODEL=gpt-4o-mini
```

## Scripts

| script | purpose |
| --- | --- |
| `npm run dev` | Vite client (5173) + Koa server (3001) |
| `npm run dev:client` / `npm run dev:server` | start one side only |
| `npm run build` | build the client into `client/dist` |
| `npm start` | serve `client/dist` + API from Koa (port 3001) |
| `npm run typecheck` | server and client TypeScript checks |
| `npm test` | sandbox, session store, history trim and stream buffer checks |
| `npm run test:http` | Koa bridge route tests |
| `node examples/mcp-server.mjs` | start the example MCP server (port 3002) |

## Subagents (`task` tool)

The parent agent can delegate a self-contained subtask to an isolated
**subagent** via the `task` tool, similar to opencode's delegation model.

- **Isolated context** — the subagent gets a fresh conversation (it cannot see
  the parent's history), only the task description. It returns a concise
  summary to the parent.
- **Full working tools** — the subagent has all base tools (read/write/edit/
  search/shell/load_skill) but NOT `task` (no recursion) or `ask_user`.
- **Live, streamed UI** — the subagent's activity is streamed to the client as
  `data-subagent` snapshots and rendered as a `🤖 <title>` card showing the task,
  tools used, and output.

Implementation notes:

- `server/tools/task.ts` runs a nested `streamText` loop and writes full snapshots
  via `writer.write({ type: 'data-subagent', ... })`.
- The stream writer is provided out-of-band via `AsyncLocalStorage`
  (`server/agent/stream-context.ts`) because AI SDK 7's tool `execute` does not
  receive the writer directly.
- The route wraps the agent in `createUIMessageStream` so the stream supports
  custom data parts.

## Attachments

Use the 📎 button, drag files onto the input area, or paste from the clipboard. Supported:

- Images (png, jpeg, gif, webp, up to 4 MB). They are sent to the model as-is, so the configured model must accept image input. Models without vision either ignore the image or return a provider error, which shows in the error banner (the default `deepseek-chat` silently ignores it).
- Text files (common code/config/log extensions or `text/*`, up to 200 KB). The server inlines their content into the prompt, so any model works.

At most 4 attachments per message; they are stored with the session as data URLs. Only the most recent messages (see `trimHistory`) are replayed to the model. If an image makes the provider fail, start a new session or switch to a vision-capable model.

## Ask-user tool (interactive questions)

The agent can pause and ask the user a clarifying question mid-run, like
opencode's `question` tool. `ask_user` is a **client-side tool**: it has no
server `execute`. When the model calls it, the call is streamed to the UI,
which renders an interactive card with the question, optional option buttons,
and a free-text answer box.

- The user's answer is sent back via `useChat().addToolOutput`.
- `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls` resumes
  the agent loop automatically once the answer is provided.
- Supports single-select options, multi-select (`allowMultiple`), and custom
  typed answers.

## MCP (Model Context Protocol)

The agent can use tools from external [MCP](https://modelcontextprotocol.io) servers.
Configure them in `mcp.json` at the project root:

```json
{
  "mcpServers": {
    "demo": {
      "type": "http",
      "url": "http://localhost:3002/mcp",
      "enabled": true
    }
  }
}
```

- `type`: `http` (Streamable HTTP) or `sse`.
- `headers`: optional, e.g. `{ "Authorization": "Bearer ..." }`.
- `enabled`: set to `true` to connect (default `true`; the sample ships disabled).

Local (stdio) servers are spawned by the app as child processes:

```json
{
  "mcpServers": {
    "demo-stdio": {
      "type": "stdio",
      "command": "node",
      "args": ["examples/mcp-stdio-server.mjs"],
      "env": { "API_KEY": "..." },
      "cwd": "."
    }
  }
}
```

- `command` (required), `args`, `cwd`, `env`: passed to the child process. `env` is
  merged with a small set of inherited system variables (e.g. `PATH`).
- stdio entries have no OAuth or `headers`. The management panel cannot create
  them yet, so edit `mcp.json` directly.
- Anyone who can edit `mcp.json` can run arbitrary commands, so only add servers you trust.

Remote tools are exposed to the model namespaced as `<server>__<tool>`
(e.g. `demo__roll_dice`) to avoid collisions. Connections are established once
and reused across turns; a failing server is skipped without breaking the rest.

### Manage servers and OAuth locally

Open **MCP > 管理** in the chat header to add, edit, enable, disable or remove
servers, reconnect and inspect their tools. Personal entries are stored in
`users/<userId>/mcp.json` and override global entries of the same name.

Enable OAuth on a server and select **授权**. In development the callback is
`http://localhost:5173/api/mcp/oauth/callback` (Vite proxies it to Koa); in
production it is `http://localhost:3001/api/mcp/oauth/callback`. The flow uses authorization code with S256 PKCE and dynamic client
registration when no client ID is configured. The provider must support the
configured loopback callback. Tokens are stored separately per user, and the
panel can show expiration and remove a locally saved token. Older token files
without an endpoint binding require reauthorization.

Management is available only in local development. User switching is for a
trusted local operator and is not login or tenant authentication; do not expose
the dev server on a public interface. For a local OAuth smoke test, run
`node examples/mcp-oauth-smoke.mjs` while the app is running (it targets port 5173).

### Try the example server

```bash
node examples/mcp-server.mjs        # terminal 1: starts MCP server on :3002
# set "enabled": true for "demo" in mcp.json, then:
npm run dev                         # terminal 2
```

Ask the agent: *"Roll 3 dice for me"* — it will call `demo__roll_dice`.

## Sessions

Chat history is persisted per user in `users/<userId>/sessions.db` (SQLite):
a `sessions` table and a `messages` table. A turn replaces that Session's
message rows in one transaction; the server writes when a reply starts and again
when the stream ends, so a refresh mid-reply keeps both the question and
everything generated so far.

Generation is decoupled from the HTTP response: the server buffers the stream in
memory and `GET /api/chat/<sessionId>/stream` replays it and follows along, so
reloading the page resumes an in-flight reply (`useChat().resumeStream()`).

Limits, by design: the buffer lives in process memory (the first 8 MB of a
reply, dropped 30 seconds after the messages are saved — or after 5 minutes if
saving failed — and lost on dev restart). A reply bigger than that is not
replayed at all: `GET /api/chat/<id>/stream` answers 204 so a reload falls back
to the stored messages instead of truncating them. `Stop` sends
`DELETE /api/chat/<sessionId>/stream` to abort the server-side run. Two tabs on
the same Session are last-write-wins.

Only the last 8 messages keep their tool results when sent back to the model;
older tool calls are shown in the UI but not replayed.

## Skills

Skills are reusable instruction packs, à la Claude Skills. Each skill is a
folder under `skills/` containing a `SKILL.md` with YAML frontmatter:

```
skills/
  commit-messages/
    SKILL.md
```

```markdown
---
name: commit-messages
description: Write a Conventional Commits style commit message from a git diff
---

# Instructions...
```

- Skill **name + description** are listed in the system prompt.
- The **full body** is loaded on demand when the model calls the `load_skill`
  tool — keeping context small until a skill is actually needed.
- Add a folder with a `SKILL.md` and it is picked up automatically on restart.

Bundled examples: `commit-messages`, `code-review`.

## Project structure

```
client/
  index.html
  vite.config.ts        # root, @shared alias, /api proxy to :3001
  src/
    main.tsx            # React entry
    Chat.tsx            # chat UI with tool cards + session switcher
    McpSettings.tsx     # MCP servers / OAuth management modal
    globals.css
server/
  index.ts              # Koa entry (loads client/dist in production)
  engine.ts             # Agent Engine facade (runTurn, session stream, CRUD)
  http/
    app.ts              # Koa app + static serving + SPA fallback
    bridge.ts           # Koa ctx <-> Web Request/Response
    routes.ts           # /api route table
    handlers/           # thin adapters over the engine
  agent/
    loop.ts             # core streamText agent loop (+ MCP tool merge)
    prompt.ts           # system prompt (+ skills index, MCP tools)
    history.ts          # drop old tool results before sending history
    active-streams.ts   # in-memory stream buffer + subscribers for resume
  sessions/
    store.ts            # SQLite persistence (node:sqlite)
  tools/                # fs, search, shell, skills, ask_user, task
  mcp/                  # config store, manager, OAuth client
  skills/index.ts       # SKILL.md scan + frontmatter parse
  lib/                  # sandbox path checks + fs helpers
shared/
  types.ts              # Session / SessionMeta
examples/
  mcp-server.mjs        # example HTTP MCP server (get_time, roll_dice)
mcp.json                # MCP server config
skills/*/SKILL.md       # bundled skills
```

## How the loop works

The agent is built with the AI SDK's **`ToolLoopAgent`** (a typed wrapper around
the streamText agent loop). A fresh agent is constructed per request because the
system prompt (MCP status, skills index) and tools (MCP tools) are resolved
dynamically each turn.

```
user message
  → convertToModelMessages
  → merge built-in tools + MCP tools, build system prompt (+ skills index)
  → new ToolLoopAgent({ model, instructions, tools, stopWhen: stepCountIs(N) })
  → agent.stream({ messages })
      ├─ model returns text           → stream to client, done
      ├─ model calls built-in tool     → execute → feed result back → next step
      ├─ model calls MCP tool          → MCP server executes → next step
      ├─ model calls load_skill        → skill body injected → next step
      ├─ model calls ask_user          → pause, wait for user, resume
      └─ model calls task (subagent)   → isolated nested loop → summary → next step
```

## Security notes

This demo is intentionally simple. Before exposing it publicly, also consider:

- running the agent in a **container/VM** instead of the host filesystem,
- per-session workspace isolation and auth,
- stricter shell policy (or a real sandbox like `nsjail` / Firecracker).
