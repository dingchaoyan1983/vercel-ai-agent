import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const { mcpManagerFor } = await import('./manager');

test('stdio MCP server is spawned and its tools are exposed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stdio-'));
  const globalConfigPath = path.join(dir, 'mcp.json');
  fs.writeFileSync(globalConfigPath, JSON.stringify({
    mcpServers: {
      demo: { type: 'stdio', command: process.execPath, args: [path.resolve('examples/mcp-stdio-server.mjs')] },
    },
  }));

  const manager = mcpManagerFor({
    userId: 'stdio-test',
    globalMcpConfigPath: globalConfigPath,
    userMcpConfigPath: path.join(dir, 'user-mcp.json'),
    mcpAuthDir: dir,
  });
  try {
    const [status] = await manager.getStatus();
    assert.equal(status.connected, true, status.error);
    assert.ok('demo__get_time' in await manager.getTools());
  } finally {
    await manager.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
