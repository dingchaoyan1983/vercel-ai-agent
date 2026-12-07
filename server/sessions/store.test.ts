import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { UIMessage } from 'ai';
import {
  deleteSession,
  getSession,
  isValidSessionId,
  listSessions,
  renameSession,
  saveSession,
  saveSessionIfExtends,
} from './store';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-test-'));
const dbPath = path.join(dir, 'sessions.db');
const id = '11111111-2222-3333-4444-555555555555';
const messages: UIMessage[] = [
  {
    id: 'm1',
    role: 'user',
    parts: [{ type: 'text', text: 'hello there\nworld' }],
    metadata: { client: 'test' },
  },
  { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: 'hi' }] },
];

function counts(): { sessions: number; messages: number } {
  const db = new DatabaseSync(dbPath);
  try {
    return {
      sessions: Number((db.prepare('SELECT COUNT(*) AS c FROM sessions').get() as { c: number }).c),
      messages: Number((db.prepare('SELECT COUNT(*) AS c FROM messages').get() as { c: number }).c),
    };
  } finally {
    db.close();
  }
}

assert.ok(isValidSessionId(id));
assert.ok(!isValidSessionId('../etc/passwd'));

const saved = saveSession(dbPath, id, messages);
assert.equal(saved.title, 'hello there world');
assert.deepEqual(getSession(dbPath, id)?.messages, messages);
assert.equal(listSessions(dbPath).length, 1);
assert.deepEqual(counts(), { sessions: 1, messages: 2 });

saveSession(dbPath, id, [
  ...messages,
  { id: 'm3', role: 'user', parts: [{ type: 'text', text: 'again' }] },
]);
assert.equal(listSessions(dbPath).length, 1);
assert.equal(getSession(dbPath, id)?.messages.length, 3);
assert.equal(getSession(dbPath, id)?.title, 'hello there world');
// Replacing must not leave stale rows behind.
assert.deepEqual(counts(), { sessions: 1, messages: 3 });

renameSession(dbPath, id, 'renamed');
assert.equal(getSession(dbPath, id)?.title, 'renamed');

// A stale history (missing the assistant reply) must not delete stored messages.
assert.equal(saveSessionIfExtends(dbPath, id, messages.slice(0, 1)), null);
assert.equal(getSession(dbPath, id)?.messages.length, 3);

// Extending the stored messages is allowed.
const extended = [
  ...getSession(dbPath, id)!.messages,
  { id: 'm4', role: 'user' as const, parts: [{ type: 'text' as const, text: 'next' }] },
];
saveSessionIfExtends(dbPath, id, extended);
assert.equal(getSession(dbPath, id)?.messages.length, 4);

assert.equal(deleteSession(dbPath, id), true);
assert.equal(getSession(dbPath, id), null);
assert.equal(listSessions(dbPath).length, 0);
// Foreign-key cascade removes the messages too.
assert.deepEqual(counts(), { sessions: 0, messages: 0 });
assert.equal(deleteSession(dbPath, id), false);

fs.rmSync(dir, { recursive: true, force: true });
console.log('✓ session store checks passed');
