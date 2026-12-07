import Router from '@koa/router';
import { bridge } from './bridge';
import { chatGet, chatPost } from './handlers/chat';
import { streamDelete, streamGet } from './handlers/stream';
import { sessionsGet } from './handlers/sessions';
import { sessionDelete, sessionGet, sessionPatch } from './handlers/session';
import { mcpDelete, mcpGet, mcpPatch, mcpPost, mcpPut } from './handlers/mcp';
import { oauthStart } from './handlers/oauth-start';
import { oauthCallback } from './handlers/oauth-callback';
import { oauthTokenDelete, oauthTokenGet, oauthTokenPut } from './handlers/oauth-token';

export function createApiRouter(): Router {
  const router = new Router();
  router.get('/api/chat', bridge(chatGet));
  router.post('/api/chat', bridge(chatPost));
  router.get('/api/chat/:id/stream', bridge(streamGet));
  router.delete('/api/chat/:id/stream', bridge(streamDelete));
  router.get('/api/sessions', bridge(sessionsGet));
  router.get('/api/sessions/:id', bridge(sessionGet));
  router.patch('/api/sessions/:id', bridge(sessionPatch));
  router.delete('/api/sessions/:id', bridge(sessionDelete));
  router.get('/api/mcp', bridge(mcpGet));
  router.post('/api/mcp', bridge(mcpPost));
  router.put('/api/mcp', bridge(mcpPut));
  router.patch('/api/mcp', bridge(mcpPatch));
  router.delete('/api/mcp', bridge(mcpDelete));
  router.post('/api/mcp/oauth/start', bridge(oauthStart));
  router.get('/api/mcp/oauth/callback', bridge(oauthCallback));
  router.get('/api/mcp/oauth/token', bridge(oauthTokenGet));
  router.put('/api/mcp/oauth/token', bridge(oauthTokenPut));
  router.delete('/api/mcp/oauth/token', bridge(oauthTokenDelete));
  return router;
}
