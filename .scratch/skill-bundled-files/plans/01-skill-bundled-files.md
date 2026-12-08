# 01: 支持带 reference/scripts 的 Skill

**Goal:** `load_skill` 除了返回 SKILL.md 正文，还把该 skill 目录落盘到 workspace 的 `.skills/<folder>/`，让模型能用现有的 `read_file` / `glob` / `list_dir` 读取随附的 reference 和 scripts。

**Architecture:** 在 `server/skills/index.ts` 新增 `materializeSkill()`：把有效 skill 的目录递归复制到 `<workspaceRoot>/.skills/<folder>/`，排除 `agents/`、跳过符号链接，返回副本相对路径和文件清单。`load_skill` 调它并把清单拼进返回值。不新增工具、不改沙箱、不改 shell 白名单。

**Tech Stack:** Node 22+ / TypeScript / tsx 自检脚本。

**Spec:** 本次对话确认的决定（Q1=A 落盘、Q2=A 不执行脚本、Q3-Q5 按推荐）。

**Ticket:** 无（用户直接提出的改动）。

**Global Constraints:**

- 不新增工具；附件访问复用 `read_file` / `glob` / `list_dir`。
- 不执行 `.sh`；`config.shellAllowlist` 保持原样。
- 副本位置 `<workspaceRoot>/.skills/<folder>/`，每次 `load_skill` 覆盖。
- 复制时排除 `agents/`、跳过符号链接；清单最多列 200 个文件。
- skill 目录仍在 workspace 之外，仅通过副本暴露。

**Checks:**

- `npm test`
- `npm run typecheck`

## Task 1: 落盘 skill 附件

**Files:**

- Modify: `server/skills/index.ts`
- Modify: `CONTEXT.md`
- Test: `server/skills/materialize.test.ts`（新建）
- Modify: `package.json:13`（test 脚本追加新自检）

**Interfaces:**

- Consumes: `Skill`（`{ name, description, content, filePath, source }`）与 `workspaceRoot(): string`（`@/lib/sandbox`）。
- Produces: `materializeSkill(skill: Skill): Promise<{ root: string; files: string[] }>`，`root` 形如 `.skills/demo`，`files` 为副本内 POSIX 相对路径（不含 `root` 前缀）。

- [ ] **Step 1: 写失败的自检**

```ts
import assert from 'node:assert';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildContext, runWithContext } from '@/context/request-context';
import { loadSkills, materializeSkill } from '@/skills';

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

// 再次加载覆盖副本
await fs.writeFile(path.join(src, 'reference', 'a.md'), 'ref2');
await runWithContext(ctx, async () => {
  const skill = (await loadSkills()).find((s) => s.name === 'demo');
  assert.ok(skill);
  await materializeSkill(skill);
});
assert.equal(await fs.readFile(path.join(dest, 'reference', 'a.md'), 'utf8'), 'ref2');

console.log('✓ skill bundle checks passed');
await fs.rm(base, { recursive: true, force: true });
```

Expected: `tsx server/skills/materialize.test.ts` 因 `materializeSkill` 未导出而失败。

- [ ] **Step 2: 实现 materializeSkill**

```ts
import { workspaceRoot } from '@/lib/sandbox';

export interface MaterializedSkill {
  /** Workspace-relative copy root, e.g. `.skills/demo`. */
  root: string;
  /** POSIX paths relative to `root`. */
  files: string[];
}

const copying = new Map<string, Promise<MaterializedSkill>>();

async function copyTree(src: string, dest: string, rel = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    if (entry.name === 'agents') continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await fs.mkdir(to, { recursive: true });
      files.push(...(await copyTree(from, to, relPath)));
    } else if (entry.isFile()) {
      await fs.copyFile(from, to);
      files.push(relPath);
    }
  }
  return files;
}

/** Copy a skill's bundled files into the workspace so normal file tools can read them. */
export function materializeSkill(skill: Skill): Promise<MaterializedSkill> {
  const folder = path.basename(path.dirname(skill.filePath));
  const dest = path.join(workspaceRoot(), '.skills', folder);
  const run = (copying.get(dest) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      await fs.rm(dest, { recursive: true, force: true });
      await fs.mkdir(dest, { recursive: true });
      return { root: `.skills/${folder}`, files: await copyTree(path.dirname(skill.filePath), dest) };
    });
  copying.set(dest, run);
  return run.finally(() => {
    if (copying.get(dest) === run) copying.delete(dest);
  });
}
```

Expected: 自检通过，且第二次加载后 `ref2` 生效。

- [ ] **Step 3: CONTEXT.md 增补 Skill 词条**

```markdown
**Skill**:
A named, on-demand instruction set that may bundle supporting reference
files and scripts for the agent to read.
_Avoid_: prompt, plugin, tool
```

Expected: 词条位于 Language 段，不包含实现细节。

- [ ] **Step 4: 注册自检并跑检查**

```bash
npm test
npm run typecheck
```

Expected: 5 个旧自检 + 新自检全过；typecheck 无输出。

## Task 2: load_skill 返回副本清单

**Files:**

- Modify: `server/tools/skills.ts`

**Interfaces:**

- Consumes: `materializeSkill(skill: Skill): Promise<{ root: string; files: string[] }>`（Task 1）。
- Produces: 工具返回文本末尾追加 `Bundled files` 段；模型据此用 `read_file` 读取。

- [ ] **Step 1: 修改 execute**

```ts
import { loadSkills, materializeSkill } from '@/skills';

// ...
const skill = skills.find((s) => s.name === name);
if (!skill) {
  const available = skills.map((s) => s.name).join(', ') || '(none)';
  return `Skill "${name}" not found. Available skills: ${available}`;
}

const { root, files } = await materializeSkill(skill);
const shown = files.slice(0, 200);
const more = files.length - shown.length;
const manifest = files.length
  ? `\n\nBundled files copied to \`${root}/\`:\n${shown
      .map((f) => `- \`${root}/${f}\``)
      .join('\n')}${more > 0 ? `\n- … ${more} more` : ''}`
  : '';

return `# Skill: ${skill.name}\n\n${skill.content}${manifest}`;
```

Expected: 返回文本包含正文、`Bundled files copied to \`.skills/demo/\`` 和每个文件路径。

- [ ] **Step 2: 检查**

```bash
npm test
npm run typecheck
```

Expected: 全部通过；返回文本人工确认格式。

## 浏览器验证

跳过：本改动只影响工具返回值与工作区文件，无 UI 或浏览器行为。
