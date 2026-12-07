import { createUIMessageStreamResponse } from 'ai';
import { getStream, subscribe } from '@/agent/active-streams';
import { sanitizeUserId } from '@/context/request-context';
import { isValidSessionId } from '@/sessions/store';

export const dynamic = 'force-dynamic';

/** Resolve the caller's userId from the `x-user-id` header or `?userId=`. */
function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  return sanitizeUserId(req.headers.get('x-user-id') ?? url.searchParams.get('userId'));
}

/** GET — replay a session's in-flight (or recently finished) stream. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidSessionId(id)) return new Response(null, { status: 400 });
  const entry = getStream(id);
  // Unknown or another user's stream: report "nothing in flight".
  if (!entry || entry.userId !== resolveUserId(req)) return new Response(null, { status: 204 });
  return createUIMessageStreamResponse({
    stream: subscribe(entry),
    headers: { 'Cache-Control': 'no-store' },
  });
}

/** DELETE — abort the generation running for this session. */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const entry = isValidSessionId(id) ? getStream(id) : undefined;
  const owned = entry && entry.userId === resolveUserId(req);
  if (owned) entry.abortController.abort();
  return Response.json({ ok: true, aborted: Boolean(owned) });
}
