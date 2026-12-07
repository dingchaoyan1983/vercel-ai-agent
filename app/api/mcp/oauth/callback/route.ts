import { mcpPool } from '@/mcp/manager';
import { completeAuth } from '@/mcp/oauth';

export const dynamic = 'force-dynamic';

const callbackHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

/**
 * GET /api/mcp/oauth/callback?code=...&state=...
 * OAuth redirect target: exchanges the code for tokens, then closes the popup.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');

  if (error) {
    return new Response('Authorization declined.', { status: 400, headers: callbackHeaders });
  }
  if (!code || !state) {
    return new Response('Missing code or state.', {
      status: 400,
      headers: callbackHeaders,
    });
  }

  try {
    const { userId } = await completeAuth({ state, code, origin: url.origin });
    // Reconnect the affected user so the new token takes effect immediately.
    await mcpPool.reloadUser(userId);
    const query = new URLSearchParams({ userId, mcp: 'authorized' });
    return new Response(null, { status: 303, headers: { ...callbackHeaders, Location: `/?${query}` } });
  } catch {
    return new Response('Authorization failed. Restart from MCP settings.', { status: 400, headers: callbackHeaders });
  }
}
