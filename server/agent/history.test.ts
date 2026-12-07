import assert from 'node:assert';
import type { UIMessage } from 'ai';
import { trimHistory } from './history';

function msg(i: number, role: 'user' | 'assistant', withTool: boolean): UIMessage {
  const parts: UIMessage['parts'][number][] = [{ type: 'text', text: `text-${i}` }];
  if (withTool) {
    parts.push({
      type: 'tool-read_file',
      toolCallId: `call-${i}`,
      state: 'output-available',
      input: { path: `f${i}.txt` },
      output: { content: 'x'.repeat(10_000) },
    } as UIMessage['parts'][number]);
  }
  return { id: `m${i}`, role, parts };
}

const history = Array.from({ length: 12 }, (_, i) => msg(i, i % 2 ? 'assistant' : 'user', true));

const trimmed = trimHistory(history, 8);
assert.deepEqual(trimmed.find((m) => m.id === 'm0')!.parts, [{ type: 'text', text: 'text-0' }]);
assert.deepEqual(trimmed.find((m) => m.id === 'm11')!.parts, history[11].parts);

const toolOnly: UIMessage[] = [
  {
    id: 'old',
    role: 'assistant',
    parts: [
      { type: 'tool-read_file', toolCallId: 'c', state: 'output-available', input: {}, output: {} } as UIMessage['parts'][number],
    ],
  },
  ...history.slice(4),
];
assert.equal(trimHistory(toolOnly, 8).some((m) => m.id === 'old'), false);

console.log('✓ history trim checks passed');
