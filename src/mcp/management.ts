import { z } from 'zod';

export const mcpName = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
  .refine((name) => !Object.hasOwn(Object.prototype, name));

export function isMcpUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return !url.username && !url.password && !url.hash && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
  } catch {
    return false;
  }
}

export function allowLocalManagement(req: Request): boolean {
  const host = req.headers.get('host');
  if (process.env.NODE_ENV !== 'development' || !host || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return false;
  const origin = req.headers.get('origin');
  return req.method === 'GET' ? !origin || origin === `http://${host}` : origin === `http://${host}`;
}