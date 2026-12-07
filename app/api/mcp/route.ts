import { z } from 'zod';
import { extensions } from '@/config';
import { mcpPool } from '@/mcp/manager';
import {
  deleteServer,
  listServers,
  readScope,
  setEnabled,
  upsertServer,
  type ConfigPaths,
} from '@/mcp/config-store';
import {
  buildContext,
  runWithContext,
  sanitizeUserId,
  type RequestContext,
} from '@/context/request-context';
import { deleteToken, readToken } from '@/mcp/oauth';
import { allowLocalManagement, isMcpUrl, mcpName } from '@/mcp/management';

export const dynamic = 'force-dynamic';

/** Resolve the caller's userId from the `x-user-id` header or `?userId=`. */
function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  const raw = req.headers.get('x-user-id') ?? url.searchParams.get('userId');
  return sanitizeUserId(raw);
}

function contextFor(userId: string): RequestContext {
  return buildContext(userId, extensions.baseDir);
}

function pathsFor(ctx: RequestContext): ConfigPaths {
  return {
    globalConfigPath: ctx.globalMcpConfigPath,
    userConfigPath: ctx.userMcpConfigPath,
  };
}

/** Zod schema for a single server payload from the management UI. */
const serverSchema = z.object({
  type: z.enum(['http', 'sse']),
  url: z.string().refine(isMcpUrl, 'Use HTTPS or a local HTTP URL.'),
  headers: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().optional(),
  oauth: z
    .object({
      scopes: z.array(z.string()).optional(),
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
      authorizationUrl: z.string().refine(isMcpUrl).optional().or(z.literal('')),
      tokenUrl: z.string().refine(isMcpUrl).optional().or(z.literal('')),
    })
    .optional(),
});

const nameSchema = mcpName;

const scopeSchema = z.enum(['global', 'user']);

export async function POST(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  await mcpPool.reloadUser(resolveUserId(req));
  return GET(new Request(req.url, { headers: req.headers }));
}

/**
 * GET /api/mcp
 * List the current user's effective MCP servers with status and OAuth state.
 * Query: ?userId= (or x-user-id header)
 */
export async function GET(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  const ctx = contextFor(resolveUserId(req));
  return runWithContext(ctx, async () => {
    const paths = pathsFor(ctx);
    const entries = await listServers(paths);
    const manager = mcpPool.forUser(ctx.userId, {
      globalConfigPath: ctx.globalMcpConfigPath,
      userConfigPath: ctx.userMcpConfigPath,
      authDir: ctx.mcpAuthDir,
    });
    const status = await manager.getStatus();

    const servers = await Promise.all(
      entries.map(async (entry) => {
        const shadowed = entry.scope === 'global' && entry.overrides;
        const st = shadowed ? undefined : status.find((s) => s.name === entry.name);
        const token = !shadowed && entry.config.oauth
          ? await readToken(ctx.mcpAuthDir, entry.name, entry.config)
          : null;
        return {
          ...entry,
          config: {
            type: entry.config.type,
            url: entry.config.url,
            enabled: entry.config.enabled,
            oauth: entry.config.oauth && {
              scopes: entry.config.oauth.scopes,
              clientId: entry.config.oauth.clientId,
              authorizationUrl: entry.config.oauth.authorizationUrl,
              tokenUrl: entry.config.oauth.tokenUrl,
            },
          },
          status: st ?? null,
          oauth: entry.config.oauth
            ? {
                required: true,
                authorized: Boolean(token),
                expiresAt: token?.expires_at ?? null,
              }
            : { required: false, authorized: false, expiresAt: null },
        };
      }),
    );

    return Response.json({ userId: ctx.userId, servers });
  });
}

/**
 * PUT /api/mcp
 * Create or update a server entry. Body: { name, scope, config }
 */
export async function PUT(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  const ctx = contextFor(resolveUserId(req));
  return runWithContext(ctx, async () => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }
    const parsed = z
      .object({
        name: nameSchema,
        scope: scopeSchema,
        config: serverSchema,
        editing: z.boolean().optional(),
      })
      .safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues.map((i) => i.message).join('; ') },
        { status: 400 },
      );
    }

    const { name, scope, config } = parsed.data;
    if (parsed.data.editing) {
      const entries = await readScope(pathsFor(ctx), scope);
      const existing = entries[name];
      if (!existing) return Response.json({ error: 'Server not found.' }, { status: 404 });
      if (existing.url === config.url && existing.type === config.type) {
        config.headers ??= existing.headers;
        if (config.oauth && existing.oauth?.clientId === config.oauth.clientId &&
            existing.oauth?.authorizationUrl === config.oauth.authorizationUrl &&
            existing.oauth?.tokenUrl === config.oauth.tokenUrl) {
          config.oauth.clientSecret ??= existing.oauth?.clientSecret;
        }
      }
    }
    // Drop empty-string oauth URL overrides (UI may send '').
    if (config.oauth) {
      if (!config.oauth.authorizationUrl) delete config.oauth.authorizationUrl;
      if (!config.oauth.tokenUrl) delete config.oauth.tokenUrl;
    }

    await upsertServer(pathsFor(ctx), scope, name, config);
    if (scope === 'global') await mcpPool.closeAll();
    else await mcpPool.reloadUser(ctx.userId);
    return Response.json({ ok: true, name, scope });
  });
}

/**
 * PATCH /api/mcp
 * Toggle a server's enabled flag. Body: { name, scope, enabled }
 */
export async function PATCH(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  const ctx = contextFor(resolveUserId(req));
  return runWithContext(ctx, async () => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }
    const parsed = z
      .object({
        name: nameSchema,
        scope: scopeSchema,
        enabled: z.boolean(),
      })
      .safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: 'Invalid body.' }, { status: 400 });
    }

    const ok = await setEnabled(
      pathsFor(ctx),
      parsed.data.scope,
      parsed.data.name,
      parsed.data.enabled,
    );
    if (!ok) {
      return Response.json({ error: 'Server not found in scope.' }, { status: 404 });
    }
    if (parsed.data.scope === 'global') await mcpPool.closeAll();
    else await mcpPool.reloadUser(ctx.userId);
    return Response.json({ ok: true });
  });
}

/**
 * DELETE /api/mcp
 * Remove a server entry (and its stored token). Body: { name, scope }
 */
export async function DELETE(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  const ctx = contextFor(resolveUserId(req));
  return runWithContext(ctx, async () => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }
    const parsed = z
      .object({ name: nameSchema, scope: scopeSchema })
      .safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: 'Invalid body.' }, { status: 400 });
    }

    const removed = await deleteServer(
      pathsFor(ctx),
      parsed.data.scope,
      parsed.data.name,
    );
    // Deleting a server invalidates any token tied to that name.
    if (removed) await deleteToken(ctx.mcpAuthDir, parsed.data.name);
    if (parsed.data.scope === 'global') await mcpPool.closeAll();
    else await mcpPool.reloadUser(ctx.userId);
    return Response.json({ ok: true, removed });
  });
}
