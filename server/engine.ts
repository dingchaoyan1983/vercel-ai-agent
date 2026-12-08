import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  toUIMessageStream,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import { runAgent } from './agent/loop';
import { runWithWriter } from './agent/stream-context';
import {
  RETENTION_FAILURE_MS,
  RETENTION_SUCCESS_MS,
  createStream,
  finishStream,
  getStream,
  pushChunk,
  subscribe,
} from './agent/active-streams';
import { trimHistory } from './agent/history';
import { inlineTextAttachments } from './agent/attachments';
import { config } from './config';
import { mcpPool } from './mcp/manager';
import { loadSkills } from './skills';
import { ensureContextDirs, runWithContext } from './context/request-context';
import { contextForUser } from './context/user-context';
import {
  deleteSession,
  getSession,
  isValidSessionId,
  listSessions,
  renameSession,
  saveSession,
  saveSessionIfExtends,
} from './sessions/store';
import type { Session, SessionMeta } from '@shared/types';

/**
 * Run one agent turn and return an SSE `Response`. Generation is detached from
 * the HTTP response: it is consumed in the background and buffered so
 * `sessionStreamResponse` can replay and resume it after a reload.
 */
export async function runTurn(
  userId: string,
  sessionId: string | null,
  messages: UIMessage[],
): Promise<Response> {
  const ctx = contextForUser(userId);
  await ensureContextDirs(ctx);

  // Persist the user's message immediately, so a refresh mid-reply still shows
  // it. Never overwrite newer stored messages with a stale client history.
  if (sessionId) {
    try {
      saveSessionIfExtends(ctx.sessionsDbPath, sessionId, messages);
    } catch (error) {
      console.error('[sessions] initial save failed:', error);
    }
  }

  const entry = sessionId ? createStream(sessionId, ctx.userId) : null;

  const stream = createUIMessageStream({
    originalMessages: messages,
    // Keep partially generated replies on disk so a refresh mid-turn (or a
    // reply too large to replay) still shows what was produced.
    onStepEnd: ({ messages: stepMessages }) => {
      if (!sessionId) return;
      try {
        saveSession(ctx.sessionsDbPath, sessionId, stepMessages);
      } catch (error) {
        console.error('[sessions] step save failed:', error);
      }
    },
    onEnd: ({ messages: finalMessages }) => {
      let saved = true;
      if (sessionId) {
        try {
          saveSession(ctx.sessionsDbPath, sessionId, finalMessages);
        } catch (error) {
          saved = false;
          console.error('[sessions] save failed:', error);
        }
      }
      // Drop the replay buffer quickly once the messages are on disk; keep it
      // longer when persistence failed and it is the only copy.
      if (entry) finishStream(entry, saved ? RETENTION_SUCCESS_MS : RETENTION_FAILURE_MS);
    },
    onError: (error) => {
      if (entry) finishStream(entry, RETENTION_FAILURE_MS);
      return error instanceof Error ? `Agent error: ${error.message}` : String(error);
    },
    execute: async ({ writer }) => {
      await runWithContext(ctx, () =>
        runWithWriter(writer, async () => {
          const result = await runAgent(
            inlineTextAttachments(trimHistory(messages)),
            entry?.abortController.signal,
          );
          writer.merge(toUIMessageStream({ stream: result.stream }));
        }),
      );
    },
  });

  const headers = { 'x-agent-workspace': ctx.workspaceRoot };

  if (!entry) {
    return createUIMessageStreamResponse({ stream, headers });
  }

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

/** Workspace root, MCP status and effective skills for a user. */
export async function getStatus(userId: string) {
  const ctx = contextForUser(userId);
  return runWithContext(ctx, async () => {
    const manager = mcpPool.forUser(ctx.userId, {
      globalConfigPath: ctx.globalMcpConfigPath,
      userConfigPath: ctx.userMcpConfigPath,
      authDir: ctx.mcpAuthDir,
    });
    const [mcpStatus, skills] = await Promise.all([manager.getStatus(), loadSkills()]);
    return {
      userId: ctx.userId,
      workspaceRoot: ctx.workspaceRoot,
      provider: config.provider,
      model: config.model,
      mcp: mcpStatus,
      skills: skills.map((s) => ({ name: s.name, description: s.description, source: s.source })),
    };
  });
}

/** Replay an in-flight (or recently finished) session stream, or null. */
export function sessionStreamResponse(userId: string, id: string): Response {
  if (!isValidSessionId(id)) return new Response(null, { status: 400 });
  const entry = getStream(id);
  if (!entry || entry.userId !== userId) return new Response(null, { status: 204 });
  // A truncated replay would overwrite the client's (complete) stored messages.
  if (entry.truncated) return new Response(null, { status: 204 });
  return createUIMessageStreamResponse({
    stream: subscribe(entry),
    headers: { 'Cache-Control': 'no-store' },
  });
}

/** Abort the generation running for a session, if the caller owns it. */
export function abortSession(userId: string, id: string): boolean {
  const entry = isValidSessionId(id) ? getStream(id) : undefined;
  const owned = Boolean(entry && entry.userId === userId);
  if (owned) entry!.abortController.abort();
  return owned;
}

export function listSessionMeta(userId: string): SessionMeta[] {
  return listSessions(contextForUser(userId).sessionsDbPath);
}

export function readSession(userId: string, id: string): Session | null {
  return isValidSessionId(id) ? getSession(contextForUser(userId).sessionsDbPath, id) : null;
}

export function renameSessionTitle(userId: string, id: string, title: string): boolean {
  return isValidSessionId(id) && renameSession(contextForUser(userId).sessionsDbPath, id, title);
}

export function removeSession(userId: string, id: string): boolean {
  return isValidSessionId(id) && deleteSession(contextForUser(userId).sessionsDbPath, id);
}
