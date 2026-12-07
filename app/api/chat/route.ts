import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  toUIMessageStream,
  type UIMessage,
} from 'ai';
import { runAgent } from '@/agent/loop';
import { runWithWriter } from '@/agent/stream-context';
import { config } from '@/config';
import { mcpManager } from '@/mcp/manager';
import { loadSkills } from '@/skills';

// Allow long-running agent turns.
export const maxDuration = 120;

export async function POST(req: Request) {
  if (
    config.provider === 'openai'
      ? !process.env.OPENAI_API_KEY
      : !process.env.DEEPSEEK_API_KEY
  ) {
    const keyVar =
      config.provider === 'openai' ? 'OPENAI_API_KEY' : 'DEEPSEEK_API_KEY';
    return Response.json(
      { error: `${keyVar} is not set. Copy .env.example to .env.local.` },
      { status: 500 },
    );
  }

  const { messages }: { messages: UIMessage[] } = await req.json();
  if (!Array.isArray(messages) || messages.length === 0) {
    return Response.json({ error: 'messages is required.' }, { status: 400 });
  }

  // Wrap the agent run in a UI message stream so tools (like the `task`
  // subagent tool) can write data parts (e.g. `data-subagent`) into the stream.
  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      await runWithWriter(writer, async () => {
        const result = await runAgent(messages);
        writer.merge(toUIMessageStream({ stream: result.stream }));
      });
    },
    onError: (error) =>
      error instanceof Error ? `Agent error: ${error.message}` : String(error),
  });

  return createUIMessageStreamResponse({
    stream,
    headers: {
      'x-agent-workspace': config.workspaceRoot,
    },
  });
}

// Expose the sandbox root, MCP status and skills so the UI can show them.
export async function GET() {
  const [mcpStatus, skills] = await Promise.all([
    mcpManager.getStatus(),
    loadSkills(),
  ]);
  return Response.json({
    workspaceRoot: config.workspaceRoot,
    provider: config.provider,
    model: config.model,
    mcp: mcpStatus,
    skills: skills.map((s) => ({ name: s.name, description: s.description })),
  });
}
