import path from 'node:path';
import { config } from '@/config';
import { getContext } from '@/context/request-context';

export class SandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SandboxError';
  }
}

/**
 * Resolve a user/agent supplied path against the workspace root and guarantee
 * that the result stays inside the root. Prevents `../` traversal and absolute
 * path escapes.
 */
export function resolveInside(root: string, unsafePath: string): string {
  const resolved = path.resolve(root, unsafePath);
  const relative = path.relative(root, resolved);
  const escapes =
    relative === '' ? false : relative.startsWith('..') || path.isAbsolute(relative);

  if (escapes || resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new SandboxError(
      `Path "${unsafePath}" resolves outside the workspace root.`,
    );
  }
  return resolved;
}

/**
 * Ensure a path does not point at a blocked segment (e.g. `.git`, `.env`).
 */
export function assertNotBlocked(unsafePath: string): void {
  const segments = unsafePath.split(/[\\/]+/);
  for (const blocked of config.blockedSegments) {
    // Support multi-segment blockers like "node_modules/.cache".
    const parts = blocked.split('/');
    for (let i = 0; i <= segments.length - parts.length; i++) {
      const window = segments.slice(i, i + parts.length).join('/');
      if (window === blocked) {
        throw new SandboxError(`Access to "${blocked}" is blocked by policy.`);
      }
    }
  }
}

/**
 * Turn an absolute path back into a workspace-relative POSIX path for display.
 */
export function toRelative(root: string, absolute: string): string {
  const rel = path.relative(root, absolute);
  return rel === '' ? '.' : rel.split(path.sep).join('/');
}

/**
 * Convenience wrapper: resolve + check blocked segments in one call.
 * Uses the CURRENT REQUEST's workspace root (per-user isolation).
 */
export function safePath(unsafePath: string): string {
  assertNotBlocked(unsafePath);
  return resolveInside(getContext().workspaceRoot, unsafePath);
}

/** The current request's workspace root (per-user). */
export function workspaceRoot(): string {
  return getContext().workspaceRoot;
}

export function isSandboxError(error: unknown): error is SandboxError {
  return error instanceof SandboxError;
}
