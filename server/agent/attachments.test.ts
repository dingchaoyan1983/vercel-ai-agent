import assert from 'node:assert';
import { test } from 'node:test';
import type { UIMessage } from 'ai';
import { MAX_TEXT_BYTES } from '@shared/attachment';
import { inlineTextAttachments, validateAttachments } from './attachments';

const dataUrl = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString('base64')}`;
const file = (filename: string, mediaType: string, bytes: Buffer) => ({
  type: 'file' as const,
  filename,
  mediaType,
  url: dataUrl(mediaType, bytes),
});
const userMsg = (...parts: UIMessage['parts']): UIMessage => ({ id: 'm', role: 'user', parts });

test('valid text and image attachments pass', () => {
  const m = userMsg(
    file('a.txt', 'text/plain', Buffer.from('hello')),
    file('b.png', 'image/png', Buffer.from([1, 2, 3])),
    { type: 'text', text: 'see files' },
  );
  assert.equal(validateAttachments([m]), null);
});

test('more than four attachments are rejected', () => {
  const parts = Array.from({ length: 5 }, () => file('a.txt', 'text/plain', Buffer.from('x')));
  assert.match(validateAttachments([userMsg(...parts)])!, /At most 4/);
});

test('non-data URLs are rejected', () => {
  const m = userMsg({ type: 'file', filename: 'a.txt', mediaType: 'text/plain', url: 'http://evil.test/a.txt' });
  assert.match(validateAttachments([m])!, /data URL/);
});

test('unsupported types and oversized text are rejected', () => {
  assert.match(validateAttachments([userMsg(file('a.pdf', 'application/pdf', Buffer.from('x')))])!, /only images/);
  const big = Buffer.alloc(MAX_TEXT_BYTES + 1, 'a');
  assert.match(validateAttachments([userMsg(file('big.txt', 'text/plain', big))])!, /limit/);
});

test('text that is not valid UTF-8 is rejected', () => {
  const bad = file('a.txt', 'text/plain', Buffer.from([0xff, 0xfe, 0x00]));
  assert.match(validateAttachments([userMsg(bad)])!, /UTF-8/);
});

test('inlineTextAttachments turns text files into text parts and keeps images', () => {
  const image = file('b.png', 'image/png', Buffer.from([1, 2, 3]));
  const [out] = inlineTextAttachments([
    userMsg(file('notes.md', 'text/plain', Buffer.from('pineapple-42')), image, { type: 'text', text: 'hi' }),
  ]);
  assert.deepEqual(out.parts, [
    { type: 'text', text: '<attachment name="notes.md">\npineapple-42\n</attachment>' },
    image,
    { type: 'text', text: 'hi' },
  ]);
});

test('messages without files are unchanged', () => {
  const m = userMsg({ type: 'text', text: 'hi' });
  assert.deepEqual(inlineTextAttachments([m]), [m]);
});

test('malformed messages and attachments are rejected instead of throwing', () => {
  assert.match(validateAttachments([{ id: 'm', role: 'user' } as unknown as UIMessage])!, /parts array/);
  assert.equal(validateAttachments([{ id: 'm', role: 'user', parts: [null] } as unknown as UIMessage]), null);
  const noUrl = userMsg({ type: 'file', filename: 'a.txt', mediaType: 'text/plain' } as UIMessage['parts'][number]);
  assert.match(validateAttachments([noUrl])!, /Malformed/);
});

test('invalid base64 characters are rejected', () => {
  const m = userMsg({ type: 'file', filename: 'a.png', mediaType: 'image/png', url: 'data:image/png;base64,!!!!' });
  assert.match(validateAttachments([m])!, /data URL/);
});
