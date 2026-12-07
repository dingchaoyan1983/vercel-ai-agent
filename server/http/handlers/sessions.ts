import { listSessionMeta } from '../../engine';
import { resolveUserId } from '../user';

/** GET /api/sessions — the caller's sessions, newest first. */
export async function sessionsGet(req: Request): Promise<Response> {
  return Response.json({ sessions: listSessionMeta(resolveUserId(req)) });
}
