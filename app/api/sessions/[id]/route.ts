import { z } from 'zod';
import { extensions } from '@/config';
import { buildContext, sanitizeUserId } from '@/context/request-context';
import { deleteSession, getSession, isValidSessionId, renameSession } from '@/sessions/store';

export const dynamic = 'force-dynamic';

function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  const raw = req.headers.get('x-user-id') ?? url.searchParams.get('userId');
  return sanitizeUserId(raw);
}

function dbPath(req: Request): string {
  return buildContext(resolveUserId(req), extensions.baseDir).sessionsDbPath;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  const session = getSession(dbPath(req), id);
  if (!session) return Response.json({ error: 'Session not found.' }, { status: 404 });
  return Response.json({ session });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  const parsed = z.object({ title: z.string().trim().min(1).max(200) }).safeParse(body);
  if (!parsed.success) return Response.json({ error: 'title is required.' }, { status: 400 });
  if (!renameSession(dbPath(req), id, parsed.data.title)) {
    return Response.json({ error: 'Session not found.' }, { status: 404 });
  }
  return Response.json({ ok: true });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidSessionId(id)) return Response.json({ error: 'Invalid session id.' }, { status: 400 });
  return Response.json({ ok: true, removed: deleteSession(dbPath(req), id) });
}
