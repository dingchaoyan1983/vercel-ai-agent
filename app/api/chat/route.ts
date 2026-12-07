import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  toUIMessageStream,
  type UIMessage,
} from 'ai';
import { runAgent } from '@/agent/loop';
import { runWithWriter } from '@/agent/stream-context';
import { config, extensions } from '@/config';
import { mcpPool } from '@/mcp/manager';
import { loadSkills } from '@/skills';
import {
  buildContext,
  ensureContextDirs,
  runWithContext,
  sanitizeUserId,
  type RequestContext,
} from '@/context/request-context';

// Allow long-running agent turns.
export const maxDuration = 120;

/**
 * Resolve the caller's userId from the `x-user-id` header or `?userId=` query,
 * falling back to AGENT_DEFAULT_USER. Sanitized to prevent path traversal.
 */
function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  const raw = req.headers.get('x-user-id') ?? url.searchParams.get('userId');
  return sanitizeUserId(raw);
}

function contextFor(userId: string): RequestContext {
  return buildContext(userId, extensions.baseDir);
}

function missingKeyVar(): string | null {
  if (config.provider === 'openai') {
    return process.env.OPENAI_API_KEY ? null : 'OPENAI_API_KEY';
  }
  return process.env.DEEPSEEK_API_KEY ? null : 'DEEPSEEK_API_KEY';
}

export async function POST(req: Request) {
  const missingKey = missingKeyVar();
  if (missingKey) {
    return Response.json(
      { error: `${missingKey} is not set. Copy .env.example to .env.local.` },
      { status: 500 },
    );
  }

  const { messages }: { messages: UIMessage[] } = await req.json();
  if (!Array.isArray(messages) || messages.length === 0) {
    return Response.json({ error: 'messages is required.' }, { status: 400 });
  }

  const ctx = contextFor(resolveUserId(req));
  await ensureContextDirs(ctx);

  // Wrap the agent run in a UI message stream so tools (like the `task`
  // subagent tool) can write data parts (e.g. `data-subagent`) into the stream.
  // Everything runs inside the per-user request context (workspace, skills,
  // MCP config/tokens).
  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      await runWithContext(ctx, () =>
        runWithWriter(writer, async () => {
          const result = await runAgent(messages);
          writer.merge(toUIMessageStream({ stream: result.stream }));
        }),
      );
    },
    onError: (error) =>
      error instanceof Error ? `Agent error: ${error.message}` : String(error),
  });

  return createUIMessageStreamResponse({
    stream,
    headers: {
      'x-agent-workspace': ctx.workspaceRoot,
    },
  });
}

// Expose this user's workspace root, MCP status and effective skills.
export async function GET(req: Request) {
  const ctx = contextFor(resolveUserId(req));
  return runWithContext(ctx, async () => {
    const manager = mcpPool.forUser(ctx.userId, {
      globalConfigPath: ctx.globalMcpConfigPath,
      userConfigPath: ctx.userMcpConfigPath,
      authDir: ctx.mcpAuthDir,
    });
    const [mcpStatus, skills] = await Promise.all([
      manager.getStatus(),
      loadSkills(),
    ]);
    return Response.json({
      userId: ctx.userId,
      workspaceRoot: ctx.workspaceRoot,
      provider: config.provider,
      model: config.model,
      mcp: mcpStatus,
      skills: skills.map((s) => ({
        name: s.name,
        description: s.description,
        source: s.source,
      })),
    });
  });
}
