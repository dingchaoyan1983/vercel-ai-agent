import fg from 'fast-glob';
import { config } from '@/config';

/**
 * Shared ignore globs so file tools skip noise directories consistently.
 */
export function ignoreGlobs(): string[] {
  return config.ignoredDirs.map((dir) => `**/${dir}/**`);
}

export interface GlobOptions {
  /** Directory (absolute, already sandbox-checked) to search under. */
  cwd: string;
  /** Glob pattern, e.g. "src/**\/*.ts". */
  pattern: string;
  /** Max number of matches. */
  limit?: number;
}

/**
 * Find files matching a glob pattern, returning workspace-relative POSIX paths.
 */
export async function globFiles(opts: GlobOptions): Promise<string[]> {
  const matches = await fg(opts.pattern, {
    cwd: opts.cwd,
    ignore: ignoreGlobs(),
    onlyFiles: true,
    dot: false,
    followSymbolicLinks: false,
    absolute: true,
    suppressErrors: true,
  });
  const limit = opts.limit ?? 200;
  return matches.slice(0, limit);
}

/**
 * Very small grep implementation built on fast-glob + String matching.
 * Good enough for code search; swap for ripgrep if performance matters.
 */
export interface GrepMatch {
  file: string;
  line: number;
  text: string;
}

export interface GrepOptions {
  cwd: string;
  query: string;
  include?: string;
  limit?: number;
}

export async function grepFiles(opts: GrepOptions): Promise<GrepMatch[]> {
  const files = await globFiles({
    cwd: opts.cwd,
    pattern: opts.include ?? '**/*',
    limit: 2000,
  });

  const needle = opts.query;
  const max = opts.limit ?? 100;
  const results: GrepMatch[] = [];

  for (const file of files) {
    let content: string;
    try {
      const { readFile } = await import('node:fs/promises');
      const stat = await import('node:fs/promises').then((m) => m.stat(file));
      // Skip very large / binary-looking files.
      if (stat.size > 1_000_000) continue;
      content = await readFile(file, 'utf8');
      // Heuristic binary check.
      if (content.includes('\u0000')) continue;
    } catch {
      continue;
    }

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(needle)) {
        results.push({ file, line: i + 1, text: lines[i] });
        if (results.length >= max) return results;
      }
    }
  }
  return results;
}
