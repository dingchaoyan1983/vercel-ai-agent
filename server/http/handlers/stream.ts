import { abortSession, sessionStreamResponse } from '../../engine';
import type { RouteContext } from '../bridge';
import { resolveUserId } from '../user';

export async function streamGet(
  req: Request,
  { params }: RouteContext,
): Promise<Response> {
  const { id } = await params;
  return sessionStreamResponse(resolveUserId(req), id);
}

export async function streamDelete(
  req: Request,
  { params }: RouteContext,
): Promise<Response> {
  const { id } = await params;
  return Response.json({ ok: true, aborted: abortSession(resolveUserId(req), id) });
}
