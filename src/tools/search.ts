import { tool } from 'ai';
import { z } from 'zod';
import { config } from '@/config';
import { safePath, toRelative } from '@/lib/sandbox';
import { globFiles, grepFiles } from '@/lib/fs-utils';

export const globTool = tool({
  description:
    'Find files by glob pattern (e.g. "src/**/*.ts"). Returns workspace-relative paths. Use this to discover files before reading them.',
  inputSchema: z.object({
    pattern: z.string().describe('Glob pattern relative to the search root.'),
    path: z.string().default('.').describe('Workspace-relative search root.'),
  }),
  execute: async ({ pattern, path: searchRoot }) => {
    const cwd = safePath(searchRoot);
    const matches = await globFiles({ cwd, pattern });
    if (matches.length === 0) return 'No files matched.';
    const rel = matches.map((m) => toRelative(config.workspaceRoot, m));
    return rel.join('\n');
  },
});

export const grepTool = tool({
  description:
    'Search file contents for a literal string. Returns matching lines with file:line prefixes. Use include to restrict file types (e.g. "**/*.ts").',
  inputSchema: z.object({
    query: z.string().describe('Literal text to search for.'),
    include: z
      .string()
      .optional()
      .describe('Optional glob to restrict files, e.g. "**/*.{ts,tsx}".'),
    path: z.string().default('.').describe('Workspace-relative search root.'),
  }),
  execute: async ({ query, include, path: searchRoot }) => {
    const cwd = safePath(searchRoot);
    const matches = await grepFiles({ cwd, query, include });
    if (matches.length === 0) return 'No matches.';
    return matches
      .map(
        (m) => `${toRelative(config.workspaceRoot, m.file)}:${m.line}: ${m.text.trim()}`,
      )
      .join('\n');
  },
});
