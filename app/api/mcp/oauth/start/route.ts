import { z } from 'zod';
import { extensions } from '@/config';
import { listServers } from '@/mcp/config-store';
import { allowLocalManagement, mcpName } from '@/mcp/management';
import { startAuth } from '@/mcp/oauth';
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

/** Public base URL for building the OAuth redirect_uri. */
function publicBaseUrl(req: Request): string {
  const url = new URL(req.url);
  return `${url.protocol}//${url.host}`;
}

/**
 * POST /api/mcp/oauth/start
 * Begin the authorization-code + PKCE flow for a server. Body: { name }
 * Returns { authorizationUrl } for the browser to navigate to.
 */
export async function POST(req: Request) {
  if (!allowLocalManagement(req)) return new Response(null, { status: 403 });
  const ctx = buildContext(resolveUserId(req), extensions.baseDir);
  return runWithContext(ctx, async () => {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }
    const parsed = z.object({ name: mcpName }).safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: 'name is required.' }, { status: 400 });
    }

    const entries = await listServers({
      globalConfigPath: ctx.globalMcpConfigPath,
      userConfigPath: ctx.userMcpConfigPath,
    });
    const entry = entries.find((e) => e.name === parsed.data.name && !(e.scope === 'global' && e.overrides));
    if (!entry) {
      return Response.json({ error: 'Server not found.' }, { status: 404 });
    }
    if (!entry.config.oauth || entry.config.enabled === false) {
      return Response.json(
        { error: 'This server is not configured for OAuth.' },
        { status: 400 },
      );
    }

    try {
      const { authorizationUrl } = await startAuth({
        userId: ctx.userId,
        serverName: entry.name,
        server: entry.config,
        authDir: ctx.mcpAuthDir,
        publicBaseUrl: publicBaseUrl(req),
      });
      return Response.json({ authorizationUrl });
    } catch (error) {
      return Response.json(
        { error: error instanceof Error ? error.message : 'OAuth discovery or registration failed.' },
        { status: 502 },
      );
    }
  });
}

