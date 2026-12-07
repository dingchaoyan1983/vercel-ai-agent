/**
 * Quick sanity checks for the sandbox layer. Run with:
 *   npx tsx src/lib/sandbox.test.ts   (or node --experimental-strip-types)
 */
import assert from 'node:assert';
import { resolveInside, assertNotBlocked, SandboxError } from '@/lib/sandbox';

const ROOT = '/tmp/workspace';

// Valid paths stay inside.
assert.equal(resolveInside(ROOT, 'src/index.ts'), '/tmp/workspace/src/index.ts');
assert.equal(resolveInside(ROOT, './a/../b.txt'), '/tmp/workspace/b.txt');
assert.equal(resolveInside(ROOT, '.'), '/tmp/workspace');

// Traversal is rejected.
assert.throws(() => resolveInside(ROOT, '../etc/passwd'), SandboxError);
assert.throws(() => resolveInside(ROOT, 'a/../../x'), SandboxError);
assert.throws(() => resolveInside(ROOT, '/etc/passwd'), SandboxError);

// Blocked segments are rejected.
assert.throws(() => assertNotBlocked('.env'), SandboxError);
assert.throws(() => assertNotBlocked('sub/.git/config'), SandboxError);
assert.throws(() => assertNotBlocked('node_modules/.cache/x'), SandboxError);
assert.doesNotThrow(() => assertNotBlocked('src/config.ts'));

console.log('✓ sandbox checks passed');
