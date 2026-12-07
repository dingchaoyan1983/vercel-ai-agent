import { Readable } from 'node:stream';
import type { Context } from 'koa';

/** Adapt a Koa request into a Web-standard `Request`. */
export async function toWebRequest(ctx: Context): Promise<Request> {
  const url = new URL(ctx.url, `http://${ctx.host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(ctx.headers)) {
    if (Array.isArray(value)) headers.set(key, value.join(', '));
    else if (value !== undefined) headers.set(key, value);
  }
  const method = ctx.method.toUpperCase();
  let body: Buffer | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const chunks: Buffer[] = [];
    for await (const chunk of ctx.req) chunks.push(chunk as Buffer);
    body = chunks.length ? Buffer.concat(chunks) : undefined;
  }
  return new Request(url, { method, headers, body });
}

/** Write a Web-standard `Response` back through Koa. */
export function writeWebResponse(ctx: Context, response: Response): void {
  ctx.status = response.status;
  response.headers.forEach((value, key) => ctx.set(key, value));
  ctx.body = response.body
    ? Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream)
    : '';
}

export type RouteContext = { params: Promise<Record<string, string>> };

type WebHandler = (req: Request, ctx: RouteContext) => Promise<Response>;

/** Wrap a Web-standard handler as Koa middleware. */
export function bridge(handler: WebHandler) {
  return async (ctx: Context): Promise<void> => {
    const request = await toWebRequest(ctx);
    const response = await handler(request, {
      params: Promise.resolve(ctx.params as Record<string, string>),
    } satisfies RouteContext);
    writeWebResponse(ctx, response);
  };
}
