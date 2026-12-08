import fs from 'node:fs';
import path from 'node:path';

/** Repository root: the data root for users/, mcp.json and skills/. */
export const repoRoot = path.resolve(import.meta.dirname, '..');

// Load .env files for local development.
// `.env.local` wins over `.env`, matching Next's precedence.
for (const file of ['.env.local', '.env']) {
  const envPath = path.join(repoRoot, file);
  if (fs.existsSync(envPath)) process.loadEnvFile(envPath);
}

/**
 * Central configuration for the agent runtime.
 * Values can be overridden via environment variables (see .env.example).
 */
export const config = {
  /** LLM provider to use: "deepseek" (default) or "openai". */
  provider: (process.env.AGENT_PROVIDER ?? 'deepseek') as
    | 'deepseek'
    | 'openai',

  /**
   * Base URL for the "openai" provider. Unset = official OpenAI.
   * Set it to any OpenAI-compatible endpoint (e.g. a gateway).
   */
  baseUrl: process.env.AGENT_BASE_URL,

  /** Default model used by the agent (provider-specific id). */
  model:
    process.env.AGENT_MODEL ??
    (process.env.AGENT_PROVIDER === 'openai'
      ? 'gpt-4o-mini'
      : 'deepseek-chat'),

  /** Absolute root directory the agent is sandboxed to. */
  workspaceRoot: path.resolve(
    process.env.AGENT_WORKSPACE_ROOT ??
      path.join(repoRoot, 'agent-workspace'),
  ),

  /** Maximum number of agent steps (LLM -> tool -> LLM ...) before stopping. */
  maxSteps: Number(process.env.AGENT_MAX_STEPS ?? 20),

  /** Timeout for shell commands in ms. */
  shellTimeoutMs: Number(process.env.AGENT_SHELL_TIMEOUT ?? 30_000),

  /** Max bytes read from a single file by the read_file tool. */
  maxReadBytes: Number(process.env.AGENT_MAX_READ_BYTES ?? 200_000),

  /**
   * Path segments that may never be read or written, regardless of location.
   * Protects secrets and version-control internals.
   */
  blockedSegments: ['.git', '.env', '.env.local', 'node_modules/.cache'],

  /**
   * Glob-ish directory names that are ignored when listing / searching.
   */
  ignoredDirs: [
    'node_modules',
    '.git',
    '.next',
    'dist',
    'build',
    '.turbo',
    'coverage',
  ],

  /**
   * Allow-list of executables for the shell tool.
   * Use `*` to allow any executable name.
   */
  shellAllowlist: process.env.AGENT_SHELL_ALLOWLIST
    ?.split(',').map((name) => name.trim()).filter(Boolean) ?? [
    'ls',
    'cat',
    'echo',
    'pwd',
    'find',
    'grep',
    'rg',
    'head',
    'tail',
    'wc',
    'node',
    'npm',
    'pnpm',
    'yarn',
    'npx',
    'tsc',
    'git',
  ],
} as const;

/**
 * MCP & Skills configuration.
 *
 * Kept outside the `as const` block so they can be plain, mutable paths.
 */
export const extensions = {
  /**
   * Base directory for all agent storage. Under it live:
   *   skills/            (global skills)
   *   mcp.json           (global MCP config)
   *   users/<id>/        (per-user skills/, mcp.json, mcp-auth/, workspace/)
   */
  baseDir: path.resolve(
    process.env.AGENT_BASE_DIR ??
      repoRoot,
  ),

  /** Path to the GLOBAL MCP server config file (relative to base dir). */
  mcpConfigPath: path.resolve(
    process.env.AGENT_MCP_CONFIG ??
      path.join(repoRoot, 'mcp.json'),
  ),

  /** Directory scanned for GLOBAL `<name>/SKILL.md` files. */
  skillsDir: path.resolve(
    process.env.AGENT_SKILLS_DIR ??
      path.join(repoRoot, 'skills'),
  ),
} as const;
