import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import fs from 'node:fs/promises';

/**
 * Per-request isolation context.
 *
 * Every request is scoped to a `userId`, which deterministically derives:
 * - the user's private workspace root (sandbox)
 * - where to look for global vs. per-user skills (merged, person overrides global)
 * - global vs. per-user MCP config (merged, person overrides global by server name)
 * - where to persist per-user MCP OAuth tokens (so the same-named MCP server
 *   can be authorized independently per user)
 *
 * Carried via AsyncLocalStorage so deep tool code can read it without threading
 * params through every function.
 */
export interface RequestContext {
  userId: string;
  /** Root the agent is sandboxed to: <base>/users/<userId>/workspace */
  workspaceRoot: string;
  /** Global, shared skills directory: <base>/skills */
  globalSkillsDir: string;
  /** Per-user skills directory (overrides global by name): <base>/users/<id>/skills */
  userSkillsDir: string;
  /** Global MCP config file: <base>/mcp.json */
  globalMcpConfigPath: string;
  /** Per-user MCP config file: <base>/users/<id>/mcp.json */
  userMcpConfigPath: string;
  /** Per-user MCP OAuth token directory: <base>/users/<id>/mcp-auth */
  mcpAuthDir: string;
  /** Per-user SQLite database holding Sessions: <base>/users/<id>/sessions.db */
  sessionsDbPath: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

const USER_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** Resolve a raw user id to a safe one (rejects traversal, falls back to default). */
export function sanitizeUserId(raw: string | null | undefined): string {
  const candidate = (raw ?? '').trim();
  if (USER_ID_RE.test(candidate)) return candidate;
  const fallback = process.env.AGENT_DEFAULT_USER ?? 'default';
  return USER_ID_RE.test(fallback) ? fallback : 'default';
}

/**
 * Build a RequestContext for a user id. All paths are derived from a single
 * base directory so isolation is consistent.
 */
export function buildContext(userId: string, baseDir: string): RequestContext {
  const base = path.resolve(baseDir);
  const userRoot = path.join(base, 'users', userId);
  return {
    userId,
    workspaceRoot: path.join(userRoot, 'workspace'),
    globalSkillsDir: path.join(base, 'skills'),
    userSkillsDir: path.join(userRoot, 'skills'),
    globalMcpConfigPath: path.join(base, 'mcp.json'),
    userMcpConfigPath: path.join(userRoot, 'mcp.json'),
    mcpAuthDir: path.join(userRoot, 'mcp-auth'),
    sessionsDbPath: path.join(userRoot, 'sessions.db'),
  };
}

export function runWithContext<T>(ctx: RequestContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(ctx, fn);
}

export function getContext(): RequestContext {
  const ctx = storage.getStore();
  if (!ctx) {
    throw new Error(
      'No request context. Wrap the entry point with runWithContext().',
    );
  }
  return ctx;
}

/** Ensure the user's directories exist (workspace, skills, mcp-auth). */
export async function ensureContextDirs(ctx: RequestContext): Promise<void> {
  await Promise.all([
    fs.mkdir(ctx.workspaceRoot, { recursive: true }),
    fs.mkdir(ctx.userSkillsDir, { recursive: true }),
    fs.mkdir(ctx.mcpAuthDir, { recursive: true }),
  ]);
}
