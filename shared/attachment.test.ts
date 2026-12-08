import assert from 'node:assert';
import { test } from 'node:test';
import { classifyAttachment, MAX_IMAGE_BYTES, MAX_TEXT_BYTES } from './attachment';

test('png under the limit is an image', () => {
  assert.deepEqual(classifyAttachment({ name: 'a.png', type: 'image/png', size: 1024 }), {
    ok: true,
    kind: 'image',
  });
});

test('a known text extension wins over a misleading type', () => {
  // Windows reports .ts as video/mp2t and .csv may have an empty type.
  assert.deepEqual(classifyAttachment({ name: 'main.ts', type: 'video/mp2t', size: 10 }), {
    ok: true,
    kind: 'text',
  });
  assert.deepEqual(classifyAttachment({ name: 'data.csv', type: '', size: 10 }), {
    ok: true,
    kind: 'text',
  });
});

test('a text/* type is text even without a known extension', () => {
  assert.deepEqual(classifyAttachment({ name: 'notes', type: 'text/plain', size: 10 }), {
    ok: true,
    kind: 'text',
  });
});

test('svg, pdf and archives are rejected', () => {
  for (const [name, type] of [
    ['a.svg', 'image/svg+xml'],
    ['a.pdf', 'application/pdf'],
    ['a.zip', 'application/zip'],
  ]) {
    const result = classifyAttachment({ name, type, size: 10 });
    assert.equal(result.ok, false, name);
  }
});

test('size limits differ for images and text', () => {
  assert.equal(classifyAttachment({ name: 'a.png', type: 'image/png', size: MAX_IMAGE_BYTES }).ok, true);
  assert.equal(classifyAttachment({ name: 'a.png', type: 'image/png', size: MAX_IMAGE_BYTES + 1 }).ok, false);
  assert.equal(classifyAttachment({ name: 'a.txt', type: 'text/plain', size: MAX_TEXT_BYTES }).ok, true);
  assert.equal(classifyAttachment({ name: 'a.txt', type: 'text/plain', size: MAX_TEXT_BYTES + 1 }).ok, false);
});
