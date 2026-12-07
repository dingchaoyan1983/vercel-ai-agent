import assert from 'node:assert';
import type { UIMessageChunk } from 'ai';
import { createStream, finishStream, getStream, pushChunk, subscribe } from './active-streams';

const id = '11111111-2222-3333-4444-555555555555';
const delta = (text: string): UIMessageChunk => ({ type: 'text-delta', id: 't', delta: text });

const entry = createStream(id, 'u');
assert.equal(getStream(id), entry);

const reader = subscribe(entry).getReader();
pushChunk(entry, delta('hi'));
assert.equal(((await reader.read()).value as { delta?: string }).delta, 'hi');

// A new stream for the same id aborts the previous generation.
const second = createStream(id, 'u');
assert.ok(entry.abortController.signal.aborted);
assert.equal(getStream(id), second);

// Replay: a finished stream can be read from the beginning again.
pushChunk(second, delta('done'));
finishStream(second);
const replay = subscribe(second).getReader();
assert.equal(((await replay.read()).value as { delta?: string }).delta, 'done');
assert.equal((await replay.read()).done, true);

// Budget: buffered bytes stay under 2 MB.
const big = createStream('22222222-2222-3333-4444-555555555555', 'u');
for (let i = 0; i < 40; i += 1) pushChunk(big, delta('x'.repeat(100_000)));
assert.ok(big.bytes <= 2 * 1024 * 1024);

console.log('✓ active stream checks passed');
