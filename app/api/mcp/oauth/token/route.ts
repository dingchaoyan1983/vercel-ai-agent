import { z } from 'zod';
import { extensions } from '@/config';
import { mcpPool } from '@/mcp/manager';
import { deleteToken, readToken, tokenBinding, writeToken } from '@/mcp/oauth';
import { mergeMcpConfig } from '@/mcp/config-store';
import { allowLocalManagement, mcpName } from '@/mcp/management';
import {
  buildContext,
  runWithContext,
  sanitizeUserId,
} from '@/context/request-context';

export const dynamic = 'force-dynamic';

function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  const raw = req.headers.get('x-user-id') ?? url.searchParams.get('userId');
  return sanitizeUserId(raw);
}

/**
 * GET /api/mcp/oauth/token?name=...
 * Report whether a token exists for the current user, plus a masked preview.
 */
export async function GET(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  const ctx = buildContext(resolveUserId(req), extensions.baseDir);
  return runWithContext(ctx, async () => {
    const name = new URL(req.url).searchParams.get('name');
    if (!name || !mcpName.safeParse(name).success) {
      return Response.json({ error: 'name is required.' }, { status: 400 });
    }
    const servers = await mergeMcpConfig(ctx.globalMcpConfigPath, ctx.userMcpConfigPath);
    const server = servers[name];
    const token = server?.oauth ? await readToken(ctx.mcpAuthDir, name, server) : null;
    if (!token) {
      return Response.json({ exists: false });
    }
    return Response.json({
      exists: true,
      hasRefreshToken: Boolean(token.refresh_token),
      scope: token.scope ?? null,
      expiresAt: token.expires_at ?? null,
    });
  });
}

/**
 * PUT /api/mcp/oauth/token
 * Manually store a token. Body: { name, accessToken, refreshToken?, expiresIn? }
 */
export async function PUT(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  const ctx = buildContext(resolveUserId(req), extensions.baseDir);
  return runWithContext(ctx, async () => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }
    const parsed = z
      .object({
        name: mcpName,
        accessToken: z.string().min(1),
        refreshToken: z.string().optional(),
        expiresIn: z.number().positive().optional(),
      })
      .safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: 'Invalid body.' }, { status: 400 });
    }

    const { name, accessToken, refreshToken, expiresIn } = parsed.data;
    const servers = await mergeMcpConfig(ctx.globalMcpConfigPath, ctx.userMcpConfigPath);
    const server = servers[name];
    if (!server?.oauth) return Response.json({ error: 'OAuth server not found.' }, { status: 404 });
    await writeToken(ctx.mcpAuthDir, name, {
      access_token: accessToken,
      binding: tokenBinding(server),
      token_type: 'Bearer',
      refresh_token: refreshToken || undefined,
      expires_in: expiresIn,
    });
    await mcpPool.reloadUser(ctx.userId);
    return Response.json({ ok: true });
  });
}

/**
 * DELETE /api/mcp/oauth/token?name=...
 * Remove the current user's stored token for a server.
 */
export async function DELETE(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  const ctx = buildContext(resolveUserId(req), extensions.baseDir);
  return runWithContext(ctx, async () => {
    const name = new URL(req.url).searchParams.get('name');
    if (!name || !mcpName.safeParse(name).success) {
      return Response.json({ error: 'name is required.' }, { status: 400 });
    }
    const removed = await deleteToken(ctx.mcpAuthDir, name);
    await mcpPool.reloadUser(ctx.userId);
    return Response.json({ ok: true, removed });
  });
}
