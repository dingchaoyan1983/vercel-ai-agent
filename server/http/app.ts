import Koa from 'koa';
import serve from 'koa-static';
import send from 'koa-send';
import { createApiRouter } from './routes';

export function createApp(options: { staticDir?: string } = {}): Koa {
  const app = new Koa();

  app.use(async (ctx, next) => {
    try {
      await next();
    } catch (error) {
      console.error('[http] unhandled error:', error);
      ctx.status = 500;
      ctx.body = { error: 'Internal server error' };
    }
  });

  const router = createApiRouter();
  app.use(router.routes());
  app.use(router.allowedMethods());

  const staticDir = options.staticDir;
  if (staticDir) {
    app.use(serve(staticDir));
    // SPA fallback: non-API GETs land on index.html.
    app.use(async (ctx) => {
      if (ctx.method === 'GET' && !ctx.path.startsWith('/api/')) {
        await send(ctx, 'index.html', { root: staticDir });
      }
    });
  }

  return app;
}
