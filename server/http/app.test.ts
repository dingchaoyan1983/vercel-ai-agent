import assert from 'node:assert';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

// Use a throwaway data root so the test never touches the real users/ directory.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-test-'));
process.env.AGENT_BASE_DIR = dataDir;
const { createApp } = await import('./app');

test('api routes answer through the Koa bridge', async () => {
  const server = createApp().listen(0);
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    const list = await fetch(`${base}/api/sessions`, { headers: { 'x-user-id': 'http-test' } });
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), { sessions: [] });

    const bad = await fetch(`${base}/api/sessions/not-a-uuid`, {
      method: 'DELETE',
      headers: { 'x-user-id': 'http-test' },
    });
    assert.equal(bad.status, 400);

    const missing = await fetch(`${base}/api/does-not-exist`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
