import type { UIMessage } from 'ai';
import { validateAttachments } from '@/agent/attachments';
import { config } from '@/config';
import { isValidSessionId } from '@/sessions/store';
import { getStatus, runTurn } from '../../engine';
import { resolveUserId } from '../user';

function missingKeyVar(): string | null {
  if (config.provider === 'openai') {
    return process.env.OPENAI_API_KEY ? null : 'OPENAI_API_KEY';
  }
  return process.env.DEEPSEEK_API_KEY ? null : 'DEEPSEEK_API_KEY';
}

export async function chatPost(req: Request): Promise<Response> {
  const missingKey = missingKeyVar();
  if (missingKey) {
    return Response.json(
      { error: `${missingKey} is not set. Copy .env.example to .env.local.` },
      { status: 500 },
    );
  }

  const body = (await req.json().catch(() => null)) as { messages?: unknown } | null;
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return Response.json({ error: 'messages is required.' }, { status: 400 });
  }

  const invalid = validateAttachments(messages as UIMessage[]);
  if (invalid) return Response.json({ error: invalid }, { status: 400 });

  const sessionHeader = req.headers.get('x-session-id');
  const sessionId = isValidSessionId(sessionHeader) ? sessionHeader : null;
  return runTurn(resolveUserId(req), sessionId, messages as UIMessage[]);
}

export async function chatGet(req: Request): Promise<Response> {
  return Response.json(await getStatus(resolveUserId(req)));
}
