import { extensions } from '@/config';
import { buildContext, sanitizeUserId } from '@/context/request-context';
import { listSessions } from '@/sessions/store';

export const dynamic = 'force-dynamic';

function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  const raw = req.headers.get('x-user-id') ?? url.searchParams.get('userId');
  return sanitizeUserId(raw);
}

/** GET /api/sessions — the caller's sessions, newest first. */
export async function GET(req: Request) {
  const ctx = buildContext(resolveUserId(req), extensions.baseDir);
  return Response.json({ sessions: listSessions(ctx.sessionsDbPath) });
}
