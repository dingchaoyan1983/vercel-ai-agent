import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { isMcpUrl } from './management';
import type {
  McpOAuthToken,
  McpRemoteServerConfig,
  McpServerConfig,
  OAuthServerMetadata,
} from './types';

/**
 * Minimal MCP OAuth 2.1 client: authorization-code + PKCE (S256) with dynamic
 * client registration (RFC 7591).
 *
 * Flow:
 *  1. Discover the authorization server from the MCP resource metadata
 *     (`/.well-known/oauth-protected-resource`) or the well-known
 *     authorization-server document (RFC 8414 / OIDC).
 *  2. Register a client dynamically if the config has no clientId.
 *  3. Redirect the user to the authorization endpoint with a PKCE challenge.
 *  4. On callback, exchange the code (+verifier) for tokens and persist them
 *     per user under `users/<id>/mcp-auth/<server>.json`.
 *
 * Tokens are refreshed lazily by the manager when they are near expiry.
 */

/** In-flight authorization attempts, keyed by the OAuth `state` value. */
interface PendingAuth {
  userId: string;
  serverName: string;
  authDir: string;
  codeVerifier: string;
  tokenUrl: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  scope?: string;
  createdAt: number;
  binding: string;
  resource: string;
}

const pending = new Map<string, PendingAuth>();

function oauthFetch(url: string, init?: RequestInit): Promise<Response> {
  if (!isMcpUrl(url)) throw new Error('Invalid OAuth endpoint.');
  return fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8_000), cache: 'no-store' });
}

export function tokenBinding(server: McpServerConfig): string {
  const oauth = server.oauth;
  return crypto.createHash('sha256').update(JSON.stringify([
    server.type, server.url, oauth?.authorizationUrl, oauth?.tokenUrl,
    oauth?.clientId, oauth?.clientSecret, oauth?.scopes,
  ])).digest('hex');
}

/** Drop attempts older than 10 minutes so the map can't grow unbounded. */
function sweepPending(): void {
  const cutoff = Date.now() - 10 * 60_000;
  for (const [state, entry] of pending) {
    if (entry.createdAt < cutoff) pending.delete(state);
  }
}

function b64url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function randomToken(bytes = 32): string {
  return b64url(crypto.randomBytes(bytes));
}

function pkceChallenge(verifier: string): string {
  return b64url(crypto.createHash('sha256').update(verifier).digest());
}

/** Absolute path of a server's stored token file. */
export function tokenPath(authDir: string, serverName: string): string {
  // Server names come from config keys; keep them filesystem-safe.
  const safe = serverName.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(authDir, `${safe}.json`);
}

/** Read a stored token bundle, or null. */
export async function readToken(
  authDir: string,
  serverName: string,
  server: McpServerConfig,
): Promise<McpOAuthToken | null> {
  try {
    const raw = await fs.readFile(tokenPath(authDir, serverName), 'utf8');
    const token = JSON.parse(raw) as McpOAuthToken;
    return token?.binding === tokenBinding(server) && typeof token.access_token === 'string' && token.access_token ? token : null;
  } catch {
    return null;
  }
}

/** Persist a token bundle, stamping `expires_at` from `expires_in`. */
export async function writeToken(
  authDir: string,
  serverName: string,
  token: McpOAuthToken,
): Promise<void> {
  await fs.mkdir(authDir, { recursive: true });
  const stored: McpOAuthToken = { ...token };
  if (token.expires_in && !token.expires_at) {
    stored.expires_at = Date.now() + token.expires_in * 1000;
  }
  await fs.writeFile(
    tokenPath(authDir, serverName),
    `${JSON.stringify(stored, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
}

/** Delete a stored token. Returns whether a file was removed. */
export async function deleteToken(
  authDir: string,
  serverName: string,
): Promise<boolean> {
  try {
    await fs.unlink(tokenPath(authDir, serverName));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** True when the token is missing, or expires within `skewMs`. */
export function isExpired(token: McpOAuthToken, skewMs = 60_000): boolean {
  if (!token.expires_at) return false;
  return Date.now() + skewMs >= token.expires_at;
}

/**
 * Discover the authorization server metadata for an MCP resource URL.
 * Tries protected-resource metadata first (RFC 9728), then falls back to
 * treating the origin as the issuer (RFC 8414 / OIDC well-known docs).
 */
export async function discoverMetadata(
  resourceUrl: string,
  explicit?: string,
): Promise<OAuthServerMetadata> {
  const resource = new URL(resourceUrl);
  const candidates: string[] = [];
  const addIssuer = (raw: string) => {
    if (!isMcpUrl(raw)) return;
    const issuer = new URL(raw);
    const issuerPath = issuer.pathname.replace(/\/$/, '');
    candidates.push(
      `${issuer.origin}/.well-known/oauth-authorization-server${issuerPath}`,
      // Some servers (and WAF configs) only serve the well-known doc under the
      // issuer path rather than before it.
      `${issuer.origin}${issuerPath}/.well-known/oauth-authorization-server`,
      `${issuer.origin}${issuerPath}/.well-known/openid-configuration`,
    );
  };

  if (explicit) {
    addIssuer(explicit);
  } else {
    // Protected-resource metadata advertises the authorization server(s).
    // RFC 9728 allows the well-known segment before or after the path.
    const prmBase = `${resource.origin}/.well-known/oauth-protected-resource`;
    const resourcePath = resource.pathname.replace(/\/$/, '');
    for (const prmUrl of new Set([
      `${prmBase}${resourcePath}`,
      `${resource.origin}${resourcePath}/.well-known/oauth-protected-resource`,
      prmBase,
    ])) {
      try {
        const response = await oauthFetch(prmUrl, { headers: { Accept: 'application/json' } });
        if (!response.ok) continue;
        const data = (await response.json()) as { authorization_servers?: unknown };
        if (Array.isArray(data.authorization_servers)) {
          for (const issuer of data.authorization_servers.slice(0, 3)) {
            if (typeof issuer === 'string') addIssuer(issuer);
          }
        }
        if (candidates.length) break;
      } catch {
        continue;
      }
    }
    addIssuer(resource.origin);
  }

  for (const url of candidates) {
    try {
      const res = await oauthFetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      const data = (await res.json()) as Partial<OAuthServerMetadata>;
      if (data.authorization_endpoint && data.token_endpoint) {
        return {
          issuer: data.issuer,
          authorization_endpoint: data.authorization_endpoint,
          token_endpoint: data.token_endpoint,
          registration_endpoint: data.registration_endpoint,
          scopes_supported: data.scopes_supported,
          code_challenge_methods_supported:
            data.code_challenge_methods_supported,
          token_endpoint_auth_methods_supported:
            data.token_endpoint_auth_methods_supported,
        };
      }
    } catch {
      /* try next candidate */
    }
  }

  throw new Error(
    `Could not discover OAuth metadata for ${resourceUrl}. ` +
      `Provide oauth.authorizationUrl / oauth.tokenUrl explicitly.`,
  );
}

/** Dynamically register a client (RFC 7591) and return its credentials. */
async function registerClient(
  metadata: OAuthServerMetadata,
  redirectUri: string,
  scopes?: string[],
): Promise<{ clientId: string; clientSecret?: string }> {
  if (!metadata.registration_endpoint) {
    throw new Error(
      'Authorization server does not support dynamic client registration; ' +
        'set oauth.clientId in mcp.json.',
    );
  }
  const res = await oauthFetch(metadata.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'vercel-agent',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(scopes?.length ? { scope: scopes.join(' ') } : {}),
    }),
  });
  if (!res.ok) {
    // A proxy/WAF may answer with HTML; don't dump a full page into the UI.
    const isJson = /json/i.test(res.headers.get('content-type') ?? '');
    const detail = isJson
      ? (await res.text()).slice(0, 300)
      : 'non-JSON response (likely blocked by a WAF or proxy, or the redirect_uri was rejected)';
    throw new Error(`Dynamic client registration failed (${res.status}): ${detail}`);
  }
  const data = (await res.json()) as {
    client_id?: string;
    client_secret?: string;
  };
  if (!data.client_id) {
    throw new Error('Dynamic client registration returned no client_id.');
  }
  return { clientId: data.client_id, clientSecret: data.client_secret };
}

export interface StartAuthParams {
  userId: string;
  serverName: string;
  server: McpRemoteServerConfig;
  authDir: string;
  /** Public base URL of this app, e.g. http://localhost:3000 */
  publicBaseUrl: string;
}

export interface StartAuthResult {
  /** URL to redirect the user's browser to. */
  authorizationUrl: string;
}

/**
 * Begin the authorization-code flow. Returns the URL to send the user to.
 * The code verifier is held in memory keyed by `state` until the callback.
 */
export async function startAuth(
  params: StartAuthParams,
): Promise<StartAuthResult> {
  sweepPending();
  const { userId, serverName, server, authDir, publicBaseUrl } = params;
  if (!isMcpUrl(server.url)) throw new Error('Invalid MCP URL.');
  const oauth = server.oauth ?? {};

  const metadata = await discoverMetadata(server.url, oauth.authorizationUrl);
  const tokenUrl = oauth.tokenUrl ?? metadata.token_endpoint;
  if (!isMcpUrl(tokenUrl) || !isMcpUrl(metadata.authorization_endpoint)) throw new Error('Invalid OAuth endpoint.');
  if (metadata.code_challenge_methods_supported && !metadata.code_challenge_methods_supported.includes('S256')) {
    throw new Error('OAuth server does not support S256 PKCE.');
  }

  const redirectUri = `${publicBaseUrl.replace(/\/$/, '')}/api/mcp/oauth/callback`;

  let clientId = oauth.clientId;
  let clientSecret = oauth.clientSecret;
  if (!clientId) {
    const registered = await registerClient(
      metadata,
      redirectUri,
      oauth.scopes,
    );
    clientId = registered.clientId;
    clientSecret = registered.clientSecret;
  }

  const state = randomToken(24);
  const codeVerifier = randomToken(48);

  pending.set(state, {
    userId,
    serverName,
    authDir,
    codeVerifier,
    tokenUrl,
    clientId,
    clientSecret,
    redirectUri,
    scope: oauth.scopes?.join(' '),
    createdAt: Date.now(),
    binding: tokenBinding(server),
    resource: server.url,
  });

  const authUrl = new URL(metadata.authorization_endpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('resource', server.url);
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', pkceChallenge(codeVerifier));
  authUrl.searchParams.set('code_challenge_method', 'S256');
  if (oauth.scopes?.length) {
    authUrl.searchParams.set('scope', oauth.scopes.join(' '));
  }

  return { authorizationUrl: authUrl.toString() };
}

export interface CompleteAuthParams {
  state: string;
  code: string;
  origin: string;
}

/**
 * Finish the flow: exchange the authorization code for tokens and persist
 * them for the originating user. Returns the userId/server it applied to.
 */
export async function completeAuth(
  params: CompleteAuthParams,
): Promise<{ userId: string; serverName: string }> {
  sweepPending();
  const entry = pending.get(params.state);
  if (!entry || new URL(entry.redirectUri).origin !== params.origin) {
    throw new Error('Unknown or expired OAuth state. Restart the authorization.');
  }
  pending.delete(params.state);

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: entry.redirectUri,
    client_id: entry.clientId,
    code_verifier: entry.codeVerifier,
    resource: entry.resource,
  });
  if (entry.clientSecret) body.set('client_secret', entry.clientSecret);

  const res = await oauthFetch(entry.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    throw new Error(
      `Token exchange failed (${res.status}): ${await res.text()}`,
    );
  }
  const data = (await res.json()) as Omit<McpOAuthToken, 'expires_at'>;
  if (!data.access_token) {
    throw new Error('Token endpoint returned no access_token.');
  }

  await writeToken(entry.authDir, entry.serverName, {
    ...data,
    client_id: entry.clientId,
    client_secret: entry.clientSecret,
    binding: entry.binding,
    token_endpoint: entry.tokenUrl,
    resource: entry.resource,
  });

  return { userId: entry.userId, serverName: entry.serverName };
}

/** Refresh an expired token using its refresh_token, if present. */
export async function refreshToken(
  authDir: string,
  serverName: string,
  tokenUrl: string,
  token: McpOAuthToken,
): Promise<McpOAuthToken | null> {
  if (!token.refresh_token || !token.client_id) return null;

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: token.refresh_token,
    client_id: token.client_id,
  });
  if (token.client_secret) body.set('client_secret', token.client_secret);
  if (token.resource) body.set('resource', token.resource);

  try {
    const res = await oauthFetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Omit<McpOAuthToken, 'expires_at'>;
    if (!data.access_token) return null;
    const next: McpOAuthToken = {
      ...data,
      expires_at: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined,
      // Preserve the refresh token / client creds when the server omits them.
      refresh_token: data.refresh_token ?? token.refresh_token,
      client_id: token.client_id,
      client_secret: token.client_secret,
      binding: token.binding,
      token_endpoint: tokenUrl,
      resource: token.resource,
    };
    await writeToken(authDir, serverName, next);
    return next;
  } catch {
    return null;
  }
}
