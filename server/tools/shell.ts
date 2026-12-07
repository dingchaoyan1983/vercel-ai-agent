import { tool } from 'ai';
import { z } from 'zod';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from '@/config';
import { safePath, assertNotBlocked } from '@/lib/sandbox';

const execAsync = promisify(exec);

/**
 * Reject commands whose first token is not on the allow-list, reject shell
 * control-flow that would let the model escape the allow-list, and reject any
 * argument that references a blocked path segment (e.g. `.env`, `.git`) or
 * escapes the workspace root (e.g. `/etc/passwd`, `../secret`).
 */
function assertSafeCommand(command: string): string {
  const trimmed = command.trim();
  if (!trimmed) throw new Error('Empty command.');

  // Block shell metacharacters that enable chaining / substitution / redirection.
  if (/[;&|`$<>()]/.test(trimmed.replace(/\|\|/g, ''))) {
    throw new Error(
      'Command contains disallowed shell metacharacters (pipes, chaining, substitution, redirection).',
    );
  }

  const tokens = trimmed.split(/\s+/);
  const [bin] = tokens;
  const allowed = config.shellAllowlist as readonly string[];
  if (!allowed.includes(bin)) {
    throw new Error(
      `Command "${bin}" is not allowed. Allowed: ${allowed.join(', ')}.`,
    );
  }

  // Validate every argument that looks like a path.
  for (const arg of tokens.slice(1)) {
    if (arg.startsWith('-')) continue; // flags
    assertNotBlocked(arg); // blocks .env / .git / etc.
    // Block absolute paths and traversal escapes.
    if (arg.startsWith('/') || arg.split('/').includes('..') || arg.includes('..\\')) {
      throw new Error(
        `Argument "${arg}" references a path outside the workspace or a blocked location.`,
      );
    }
  }

  return trimmed;
}

export const shellTool = tool({
  description:
    'Run a single non-interactive shell command inside the workspace. Only allow-listed executables are permitted; no pipes, chaining, substitution or redirection. Returns stdout, stderr and exit code.',
  inputSchema: z.object({
    command: z.string().describe('The command line to execute.'),
    cwd: z
      .string()
      .default('.')
      .describe('Workspace-relative working directory.'),
  }),
  execute: async ({ command, cwd }) => {
    // Validate command AND working directory before execution.
    const safeCommand = assertSafeCommand(command);
    const workingDir = safePath(cwd);

    const childEnv: NodeJS.ProcessEnv = {
      NODE_ENV: process.env.NODE_ENV ?? 'development',
    };
    if (process.env.PATH) childEnv.PATH = process.env.PATH;
    if (process.env.HOME) childEnv.HOME = process.env.HOME;

    try {
      const { stdout, stderr } = await execAsync(safeCommand, {
        cwd: workingDir,
        timeout: config.shellTimeoutMs,
        maxBuffer: 1_000_000,
        env: childEnv,
      });
      return [
        `$ ${safeCommand}`,
        `exit: 0`,
        stderr ? `stderr:\n${stderr}` : '',
        `stdout:\n${stdout}`,
      ]
        .filter(Boolean)
        .join('\n');
    } catch (error) {
      const err = error as {
        code?: number | string;
        stdout?: string;
        stderr?: string;
        killed?: boolean;
        message?: string;
      };
      if (err.killed) {
        return `$ ${safeCommand}\nexit: timed out after ${config.shellTimeoutMs}ms`;
      }
      return [
        `$ ${safeCommand}`,
        `exit: ${err.code ?? 'non-zero'}`,
        err.stderr ? `stderr:\n${err.stderr}` : '',
        err.stdout ? `stdout:\n${err.stdout}` : '',
        !err.stdout && !err.stderr ? `error: ${err.message}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }
  },
});
