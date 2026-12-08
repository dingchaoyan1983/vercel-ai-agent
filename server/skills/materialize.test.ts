import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildContext, runWithContext } from '@/context/request-context';
import { loadSkills, materializeSkill } from '@/skills';
import { loadSkillTool } from '@/tools/skills';

const base = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-bundle-'));
const ctx = buildContext(`skill-test-${process.pid}`, base);
const src = path.join(ctx.userSkillsDir, 'demo');
await fs.mkdir(path.join(src, 'reference'), { recursive: true });
await fs.mkdir(path.join(src, 'scripts'), { recursive: true });
await fs.mkdir(path.join(src, 'agents'), { recursive: true });
await fs.writeFile(path.join(src, 'SKILL.md'), '---\nname: demo\ndescription: d\n---\n\n# Demo\n');
await fs.writeFile(path.join(src, 'reference', 'a.md'), 'ref');
await fs.writeFile(path.join(src, 'scripts', 'x.sh'), 'echo hi');
await fs.writeFile(path.join(src, 'agents', 'openai.yaml'), 'x');
await fs.symlink('/etc/passwd', path.join(src, 'leak'));

const result = await runWithContext(ctx, async () => {
  const skill = (await loadSkills()).find((s) => s.name === 'demo');
  assert.ok(skill);
  return materializeSkill(skill);
});

assert.deepEqual(result.files.sort(), ['SKILL.md', 'reference/a.md', 'scripts/x.sh']);
assert.equal(result.root, '.skills/demo');
const dest = path.join(ctx.workspaceRoot, '.skills', 'demo');
assert.equal(await fs.readFile(path.join(dest, 'reference', 'a.md'), 'utf8'), 'ref');
await assert.rejects(fs.access(path.join(dest, 'agents')));
await assert.rejects(fs.access(path.join(dest, 'leak')));

// A second load overwrites the copy.
await fs.writeFile(path.join(src, 'reference', 'a.md'), 'ref2');
await runWithContext(ctx, async () => {
  const skill = (await loadSkills()).find((s) => s.name === 'demo');
  assert.ok(skill);
  await materializeSkill(skill);
});
assert.equal(await fs.readFile(path.join(dest, 'reference', 'a.md'), 'utf8'), 'ref2');

// The tool returns the body plus the copy path and its file list.
const reply = await runWithContext(ctx, async () =>
  String(await loadSkillTool.execute!({ name: 'demo' }, {} as never)),
);
assert.ok(reply.includes('Bundled files copied to `.skills/demo/`'));
assert.ok(reply.includes('`.skills/demo/reference/a.md`'));

console.log('✓ skill bundle checks passed');
await fs.rm(base, { recursive: true, force: true });
