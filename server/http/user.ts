import { sanitizeUserId } from '@/context/request-context';

/** Resolve the caller's userId from the `x-user-id` header or `?userId=`. */
export function resolveUserId(req: Request): string {
  const url = new URL(req.url);
  return sanitizeUserId(req.headers.get('x-user-id') ?? url.searchParams.get('userId'));
}
