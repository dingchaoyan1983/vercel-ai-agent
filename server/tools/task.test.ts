import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildContext, runWithContext } from '@/context/request-context';
import { mcpPool } from '@/mcp/manager';
import { subagentToolSet } from './task';

const BUILT_IN = [
  'edit_file',
  'glob',
  'grep',
  'list_dir',
  'load_skill',
  'read_file',
  'run_shell',
  'write_file',
];

// No request context (direct invocation in tests): built-ins only, no throw.
assert.deepEqual(Object.keys(await subagentToolSet()).sort(), BUILT_IN);

// With a request context and no MCP servers configured: still built-ins only.
const base = await fs.mkdtemp(path.join(os.tmpdir(), 'task-mcp-'));
const ctx = buildContext(`task-test-${process.pid}`, base);
try {
  const toolSet = await runWithContext(ctx, () => subagentToolSet());
  assert.deepEqual(Object.keys(toolSet).sort(), BUILT_IN);
} finally {
  await mcpPool.closeUser(ctx.userId);
  await fs.rm(base, { recursive: true, force: true });
}

console.log('✓ subagent tool set checks passed');
