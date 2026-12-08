import assert from 'node:assert';
import { test } from 'node:test';
import { toolDisplayName, toolPartView } from './tool-part';

test('static tool part takes its name after the tool- prefix', () => {
  const view = toolPartView({
    type: 'tool-read_file',
    toolCallId: 'a',
    state: 'output-available',
    input: { path: 'x.md' },
    output: 'ok',
  });
  assert.equal(view?.toolName, 'read_file');
  assert.equal(view?.state, 'output-available');
  assert.deepStrictEqual(view?.input, { path: 'x.md' });
  assert.equal(view?.output, 'ok');
});

test('dynamic MCP part takes its name from toolName', () => {
  const view = toolPartView({
    type: 'dynamic-tool',
    toolName: 'gitlab__list_projects',
    toolCallId: 'b',
    state: 'input-available',
    input: {},
  });
  assert.equal(view?.toolName, 'gitlab__list_projects');
  assert.equal(view?.state, 'input-available');
});

test('error text is passed through', () => {
  const view = toolPartView({
    type: 'dynamic-tool',
    toolName: 'demo__get_time',
    toolCallId: 'c',
    state: 'output-error',
    input: {},
    errorText: 'boom',
  });
  assert.equal(view?.errorText, 'boom');
});

test('non-tool parts are ignored', () => {
  assert.equal(toolPartView({ type: 'text', text: 'hi' }), null);
  assert.equal(toolPartView(null), null);
});

test('toolDisplayName joins server and tool with a dot', () => {
  assert.equal(toolDisplayName('gitlab__list_projects'), 'gitlab · list_projects');
  assert.equal(toolDisplayName('read_file'), 'read_file');
});
