import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  toUIMessageStream,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import { runAgent } from '@/agent/loop';
import { runWithWriter } from '@/agent/stream-context';
import { createStream, finishStream, pushChunk, subscribe } from '@/agent/active-streams';
import { trimHistory } from '@/agent/history';
import { isValidSessionId, saveSession } from '@/sessions/store';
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

  const sessionHeader = req.headers.get('x-session-id');
  const sessionId = isValidSessionId(sessionHeader) ? sessionHeader : null;

  // Persist the user's message immediately, so a refresh mid-reply still shows it.
  if (sessionId) {
    try {
      saveSession(ctx.sessionsDbPath, sessionId, messages);
    } catch (error) {
      console.error('[sessions] initial save failed:', error);
    }
  }

  const entry = sessionId ? createStream(sessionId, ctx.userId) : null;

  const stream = createUIMessageStream({
    originalMessages: messages,
    onEnd: ({ messages: finalMessages }) => {
      if (sessionId) {
        try {
          saveSession(ctx.sessionsDbPath, sessionId, finalMessages);
        } catch (error) {
          console.error('[sessions] save failed:', error);
        }
      }
      if (entry) finishStream(entry);
    },
    onError: (error) => {
      if (entry) finishStream(entry);
      return error instanceof Error ? `Agent error: ${error.message}` : String(error);
    },
    execute: async ({ writer }) => {
      await runWithContext(ctx, () =>
        runWithWriter(writer, async () => {
          const result = await runAgent(trimHistory(messages), entry?.abortController.signal);
          writer.merge(toUIMessageStream({ stream: result.stream }));
        }),
      );
    },
  });

  const headers = { 'x-agent-workspace': ctx.workspaceRoot };

  if (!entry) {
    return createUIMessageStreamResponse({ stream, headers });
  }

  // Detach generation from the response: consume in the background, buffer and
  // broadcast. The HTTP response is just the first subscriber.
  void stream
    .pipeTo(
      new WritableStream<UIMessageChunk>({
        write: (chunk) => pushChunk(entry, chunk),
        close: () => finishStream(entry),
        abort: () => finishStream(entry),
      }),
    )
    .catch((error) => {
      console.error('[streams] background consume failed:', error);
      finishStream(entry);
    });

  return createUIMessageStreamResponse({ stream: subscribe(entry), headers });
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
