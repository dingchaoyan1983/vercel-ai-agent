import { z } from 'zod';
import type { RouteContext } from '../bridge';
import { isValidSessionId } from '@/sessions/store';
import { readSession, removeSession, renameSessionTitle } from '../../engine';
import { resolveUserId } from '../user';

export async function sessionGet(
  req: Request,
  { params }: RouteContext,
): Promise<Response> {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  const session = readSession(resolveUserId(req), id);
  if (!session) return Response.json({ error: 'Session not found.' }, { status: 404 });
  return Response.json({ session });
}

export async function sessionPatch(
  req: Request,
  { params }: RouteContext,
): Promise<Response> {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  const body = await req.json().catch(() => null);
  const parsed = z.object({ title: z.string().trim().min(1).max(200) }).safeParse(body);
  if (!parsed.success) return Response.json({ error: 'title is required.' }, { status: 400 });
  if (!renameSessionTitle(resolveUserId(req), id, parsed.data.title)) {
    return Response.json({ error: 'Session not found.' }, { status: 404 });
  }
  return Response.json({ ok: true });
}

export async function sessionDelete(
  req: Request,
  { params }: RouteContext,
): Promise<Response> {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  return Response.json({ ok: true, removed: removeSession(resolveUserId(req), id) });
}
