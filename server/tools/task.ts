import { tool, streamText, stepCountIs } from 'ai';
import type { ToolSet } from 'ai';
import { z } from 'zod';
import { config } from '@/config';
import { getModel } from '@/agent/model';
import { getWriter } from '@/agent/stream-context';
import { getContext } from '@/context/request-context';
import { mcpManagerFor } from '@/mcp/manager';
import {
  readFileTool,
  writeFileTool,
  editFileTool,
  listDirTool,
} from './fs';
import { globTool, grepTool } from './search';
import { shellTool } from './shell';
import { loadSkillTool } from './skills';

/**
 * Tools a subagent is always allowed to use.
 *
 * Includes every base tool EXCEPT `task` (no recursive subagents) and
 * `ask_user` (subagents must not block on the user). Defined here directly from
 * the leaf tool modules to avoid a circular import with tools/index.ts.
 */
const subagentTools = {
  read_file: readFileTool,
  write_file: writeFileTool,
  edit_file: editFileTool,
  list_dir: listDirTool,
  glob: globTool,
  grep: grepTool,
  run_shell: shellTool,
  load_skill: loadSkillTool,
};

/**
 * The subagent tool set for the current request: built-in tools plus this
 * user's MCP tools. MCP is optional — without a request context (tests) or if
 * a connection fails, the subagent still gets the built-in tools.
 */
export async function subagentToolSet(): Promise<ToolSet> {
  const base: ToolSet = { ...subagentTools };
  try {
    return { ...base, ...(await mcpManagerFor(getContext()).getTools()) };
  } catch {
    return base;
  }
}

const SUBAGENT_SYSTEM_PROMPT = `You are a focused sub-agent. You were spawned by a parent agent to complete ONE specific task.

# Environment
- You operate inside a sandboxed workspace. All paths are relative to the workspace root.
- You are isolated: you cannot see the parent conversation. Work only from the task description below.

# Tools
Use list_dir, glob, grep, read_file, write_file, edit_file, run_shell to accomplish the task.
MCP tools (names prefixed with \`<server>__\`) may also be available; use them like any other tool.
You cannot spawn other sub-agents and you cannot ask the user questions.

# Rules
- Be efficient and focused. Do the work, then STOP.
- Do not ask questions; make reasonable assumptions and state them.
- Your final message is returned to the parent agent as the result — make it a concise, complete summary of what you did and found, including any file paths or key outputs the parent needs.`;

/**
 * `task` is a subagent tool: it spins up an isolated agent loop to complete a
 * self-contained subtask, streaming the subagent's activity to the client as
 * `data-subagent` parts, and returns only the final summary to the parent.
 */
export const taskTool = tool({
  description:
    'Delegate a self-contained subtask to an isolated sub-agent. The sub-agent has its own fresh context (it cannot see this conversation) and all coding tools, and returns a concise summary when done. Use this for large, independent chunks of work (e.g. "explore the auth module and report how login works", "write unit tests for src/utils.ts") to keep your own context small. Give it a complete, self-contained instruction.',
  inputSchema: z.object({
    description: z
      .string()
      .describe(
        'A complete, self-contained description of the subtask. The sub-agent cannot see your conversation, so include all needed context, file paths, and the expected output.',
      ),
    title: z
      .string()
      .optional()
      .describe('Short human-readable title for this subtask (shown in the UI).'),
  }),
  execute: async ({ description, title }, { toolCallId }) => {
    const subtaskId = toolCallId;
    let finalText = '';

    // useChat coalesces same-id data parts into one, so every write replaces the
    // previous one. Running updates stay tiny (no transcript); the final write
    // is the only full snapshot. This keeps the stream linear, not quadratic.
    const toolsUsed: { name: string; done: boolean }[] = [];
    let status: 'running' | 'done' | 'error' = 'running';
    let errorMsg: string | undefined;

    const writer = getWriter();
    const titleText = title ?? 'Subtask';

    // The description can be long; send it on the first frame and again in the
    // final one, not on every progress update.
    const writeRunning = (withDescription = false) => {
      if (!writer) return; // No stream context (e.g. tests) — skip UI parts.
      writer.write({
        type: 'data-subagent',
        id: subtaskId,
        data: {
          subtaskId,
          title: titleText,
          status: 'running',
          toolCount: toolsUsed.length,
          lastTool: toolsUsed.at(-1)?.name,
          ...(withDescription ? { description } : {}),
        },
      });
    };

    const writeFinal = () => {
      if (!writer) return;
      writer.write({
        type: 'data-subagent',
        id: subtaskId,
        data: {
          subtaskId,
          title: titleText,
          description,
          status,
          error: errorMsg,
          transcript: finalText,
          tools: toolsUsed,
        },
      });
    };

    writeRunning(true);

    const result = streamText({
      model: getModel(),
      system: SUBAGENT_SYSTEM_PROMPT,
      prompt: description,
      tools: await subagentToolSet(),
      stopWhen: stepCountIs(config.maxSteps),
      temperature: 0.2,
    });

    for await (const part of result.fullStream) {
      switch (part.type) {
        case 'text-delta':
          // Not streamed live; it is included once in the final snapshot.
          finalText += part.text;
          break;
        case 'tool-call':
          toolsUsed.push({ name: part.toolName, done: false });
          writeRunning();
          break;
        case 'tool-result':
          // Mark the most recent matching call as done.
          for (let i = toolsUsed.length - 1; i >= 0; i--) {
            if (toolsUsed[i].name === part.toolName && !toolsUsed[i].done) {
              toolsUsed[i].done = true;
              break;
            }
          }
          break;
        case 'error':
          status = 'error';
          errorMsg =
            part.error instanceof Error
              ? part.error.message
              : String(part.error);
          writeFinal();
          break;
        default:
          break;
      }
    }

    status = errorMsg ? 'error' : 'done';
    writeFinal();

    return (
      finalText.trim() ||
      'Sub-agent finished but produced no textual result.'
    );
  },
});
