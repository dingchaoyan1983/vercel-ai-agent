import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

const app = process.env.APP_URL ?? 'http://localhost:5173';
const user = `mcp-check-${randomUUID()}`;
const name = 'mock-oauth';
let origin;
let challenge;

const mock = createServer(async (request, response) => {
  const chunks = [];
  for await (const part of request) chunks.push(part);
  const body = Buffer.concat(chunks).toString();
  const send = (data) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  try {
    if (request.url === '/.well-known/oauth-authorization-server') {
      return send({
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        registration_endpoint: `${origin}/register`,
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (request.url === '/register') {
      assert.deepEqual(JSON.parse(body).redirect_uris, [`${app}/api/mcp/oauth/callback`]);
      return send({ client_id: 'local-test' });
    }
    if (request.url === '/token') {
      const form = new URLSearchParams(body);
      assert.equal(form.get('resource'), `${origin}/mcp`);
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), challenge);
      return send({ access_token: 'synthetic-test-token', expires_in: 3600 });
    }
    response.writeHead(404).end();
  } catch (error) {
    console.error(error.message);
    response.writeHead(400).end();
  }
});

await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${mock.address().port}`;

function api(path, method = 'GET', body, userId = user) {
  return fetch(`${app}${path}`, {
    method,
    headers: { Origin: app, 'x-user-id': userId, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(15000),
  });
}

async function expect(response, status) {
  if (response.status !== status) assert.equal(response.status, status, await response.text());
  return response;
}

try {
  const config = { type: 'http', url: `${origin}/mcp`, oauth: {} };
  const entry = { name, scope: 'user', config };
  const other = `${user}-other`;
  await expect(await api('/api/mcp', 'PUT', entry), 200);
  await expect(await api('/api/mcp', 'PUT', entry, other), 200);
  const started = await (await expect(await api('/api/mcp/oauth/start', 'POST', { name }), 200)).json();
  const params = new URL(started.authorizationUrl).searchParams;
  challenge = params.get('code_challenge');
  assert.equal(params.get('code_challenge_method'), 'S256');
  const callback = `/api/mcp/oauth/callback?code=mock&state=${params.get('state')}`;
  const done = await expect(await api(callback), 303);
  assert.equal(new URL(done.headers.get('location'), app).searchParams.get('userId'), user);
  await expect(await api(callback), 400);
  const token = `/api/mcp/oauth/token?name=${name}`;
  const tokenState = await (await api(token)).json();
  assert.equal(tokenState.exists, true);
  assert.doesNotMatch(JSON.stringify(tokenState), /synthetic-test-token/);
  assert.equal((await (await api(token, 'GET', undefined, other)).json()).exists, false);
  await expect(await api('/api/mcp', 'PUT', { ...entry, config: { ...config, url: `${origin}/new-mcp` }, editing: true }), 200);
  assert.equal((await (await api(token)).json()).exists, false);
  await expect(await api('/api/mcp', 'PATCH', { name, scope: 'user', enabled: false }), 200);
  await expect(await api('/api/mcp', 'DELETE', { name, scope: 'user' }), 200);
  console.log('MCP CRUD, DCR, S256 PKCE, callback, replay rejection, user isolation and token binding passed.');
} finally {
  await Promise.allSettled([user, `${user}-other`].map((id) => api('/api/mcp', 'DELETE', { name, scope: 'user' }, id)));
  mock.close();
}