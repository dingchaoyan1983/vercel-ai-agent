import { tool } from 'ai';
import { z } from 'zod';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '@/config';
import { safePath, toRelative } from '@/lib/sandbox';
import { ignoreGlobs } from '@/lib/fs-utils';

export const readFileTool = tool({
  description:
    'Read a UTF-8 text file from the workspace. Returns content with 1-based line numbers. Use offset/limit for large files.',
  inputSchema: z.object({
    path: z.string().describe('Workspace-relative file path.'),
    offset: z.number().int().min(1).optional().describe('1-based start line.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(2000)
      .optional()
      .describe('Max number of lines to return.'),
  }),
  execute: async ({ path: filePath, offset = 1, limit = 500 }) => {
    const abs = safePath(filePath);
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error(`"${filePath}" is not a file.`);
    if (stat.size > config.maxReadBytes) {
      throw new Error(
        `File is too large (${stat.size} bytes > ${config.maxReadBytes}). Use offset/limit.`,
      );
    }

    const raw = await fs.readFile(abs, 'utf8');
    const lines = raw.split(/\r?\n/);
    const start = offset - 1;
    const slice = lines.slice(start, start + limit);

    const numbered = slice
      .map((line, i) => `${String(start + i + 1).padStart(5, ' ')}  ${line}`)
      .join('\n');

    const truncated = start + limit < lines.length;
    return [
      `File: ${toRelative(config.workspaceRoot, abs)} (${lines.length} lines)`,
      truncated ? `(showing lines ${offset}-${start + limit})` : '',
      numbered,
    ]
      .filter(Boolean)
      .join('\n');
  },
});

export const writeFileTool = tool({
  description:
    'Create a new file or overwrite an existing file with the given UTF-8 content. Parent directories are created automatically.',
  inputSchema: z.object({
    path: z.string().describe('Workspace-relative file path.'),
    content: z.string().describe('Full file content to write.'),
  }),
  execute: async ({ path: filePath, content }) => {
    const abs = safePath(filePath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
    return `Wrote ${Buffer.byteLength(content)} bytes to ${toRelative(
      config.workspaceRoot,
      abs,
    )}.`;
  },
});

export const editFileTool = tool({
  description:
    'Replace an exact, unique string in an existing file. Use this for targeted edits instead of rewriting the whole file. The oldString must appear exactly once.',
  inputSchema: z.object({
    path: z.string().describe('Workspace-relative file path.'),
    oldString: z
      .string()
      .describe('Exact text to replace (must be unique in the file).'),
    newString: z.string().describe('Replacement text.'),
  }),
  execute: async ({ path: filePath, oldString, newString }) => {
    const abs = safePath(filePath);
    const original = await fs.readFile(abs, 'utf8');

    const first = original.indexOf(oldString);
    if (first === -1) throw new Error('oldString not found in file.');
    if (original.indexOf(oldString, first + oldString.length) !== -1) {
      throw new Error(
        'oldString is not unique. Include more surrounding context to disambiguate.',
      );
    }

    const updated = original.replace(oldString, newString);
    await fs.writeFile(abs, updated, 'utf8');
    return `Edited ${toRelative(config.workspaceRoot, abs)} (${
      Buffer.byteLength(updated) - Buffer.byteLength(original)
    } bytes delta).`;
  },
});

export const listDirTool = tool({
  description:
    'List the entries of a directory in the workspace. Noise directories like node_modules and .git are skipped.',
  inputSchema: z.object({
    path: z.string().default('.').describe('Workspace-relative directory path.'),
  }),
  execute: async ({ path: dirPath }) => {
    const abs = safePath(dirPath);
    const stat = await fs.stat(abs);
    if (!stat.isDirectory()) throw new Error(`"${dirPath}" is not a directory.`);

    const entries = await fs.readdir(abs, { withFileTypes: true });
    const ignored = new Set<string>(config.ignoredDirs);

    const lines = entries
      .filter((e) => !ignored.has(e.name))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));

    const rel = toRelative(config.workspaceRoot, abs);
    return `Directory: ${rel}\n${lines.join('\n') || '(empty)'}`;
  },
});
