# 01: MCP 工具调用在聊天中显示

**Goal:** 让 MCP 工具（`<服务名>__<工具名>`）的调用在聊天里和普通工具一样显示卡片，包括实时对话和刷新后的历史会话。

**Architecture:** AI SDK 把 MCP 工具生成的消息分片类型是 `dynamic-tool`，工具名在 `toolName` 字段里；普通工具是 `tool-<名称>`。客户端 `Chat.tsx` 只识别后者，导致 MCP 调用被静默丢弃。新增一个纯函数 `toolPartView`，把两种分片统一成同一个视图对象；`Chat.tsx` 改用它渲染，并用 `toolDisplayName` 把 `gitlab__list_projects` 显示为 `gitlab · list_projects`。服务端不改动。

**Tech Stack:** TypeScript、React（`client/`）、AI SDK UI 消息类型、`node:test` + `node:assert`（经 `tsx --test`）、Playwright MCP（仅用于浏览器验证，不新增依赖）。

**Spec:** 本会话 grill 结论（Q1–Q5，全部按推荐）：

- Q1：复用 `ToolCard`，标题显示为 `服务 · 工具`。
- Q2：所有 `dynamic-tool` 分片都渲染。
- Q3：历史会话中的 MCP 调用也要显示。
- Q4：抽出纯函数并加小测试；用浏览器实际跑一次。
- Q5：把"MCP 工具"加入 `CONTEXT.md`（已完成）。

**Ticket:** 无（用户直接请求）。

**Global Constraints:**

- 术语遵循 `CONTEXT.md`：MCP tool、Message、Session。
- 不改服务端，不改 `/api` 路径，不改 AI SDK 的 `UIMessageStream` 协议。
- 不新增依赖。
- `task` 工具继续由 `SubagentCard` 渲染（`Chat.tsx` 中跳过），`tool-ask_user` 继续走原有分支。
- 纯函数放在 `shared/`：客户端 tsconfig 的 `types` 为空，测试文件无法在 `client/` 下通过 typecheck；`shared/` 由根 tsconfig 检查，且已有 `@shared/*` 路径别名可供客户端导入。

**Checks:**

- `npm run typecheck`
- `npx tsx --test shared/tool-part.test.ts`
- 全量：`npm test && npm run test:http`

## Task 1: 纯函数 `toolPartView` 与 `toolDisplayName`

**Files:**

- Create: `shared/tool-part.ts`
- Create: `shared/tool-part.test.ts`
- Modify: `package.json:13`（`test` 脚本末尾追加新测试）

**Interfaces:**

- Produces: `ToolPartView`、`toolPartView(part: unknown): ToolPartView | null`、`toolDisplayName(toolName: string): string`（`shared/tool-part.ts`）
- Consumes: 无

**Checks:**

- `npx tsx --test shared/tool-part.test.ts`
- `npm run typecheck`

- [ ] **Step 1: 写失败的行为测试**

```ts
// shared/tool-part.test.ts
import assert from 'node:assert';
import { test } from 'node:test';
import { toolDisplayName, toolPartView } from './tool-part';

test('static tool part takes its name after the tool- prefix', () => {
  const view = toolPartView({
    type: 'tool-read_file',
    toolCallId: 'a',
    state: 'output-available',
    input: { path: 'x.md' },
    output: 'ok',
  });
  assert.equal(view?.toolName, 'read_file');
  assert.equal(view?.state, 'output-available');
  assert.deepStrictEqual(view?.input, { path: 'x.md' });
  assert.equal(view?.output, 'ok');
});

test('dynamic MCP part takes its name from toolName', () => {
  const view = toolPartView({
    type: 'dynamic-tool',
    toolName: 'gitlab__list_projects',
    toolCallId: 'b',
    state: 'input-available',
    input: {},
  });
  assert.equal(view?.toolName, 'gitlab__list_projects');
  assert.equal(view?.state, 'input-available');
});

test('error text is passed through', () => {
  const view = toolPartView({
    type: 'dynamic-tool',
    toolName: 'demo__get_time',
    toolCallId: 'c',
    state: 'output-error',
    input: {},
    errorText: 'boom',
  });
  assert.equal(view?.errorText, 'boom');
});

test('non-tool parts are ignored', () => {
  assert.equal(toolPartView({ type: 'text', text: 'hi' }), null);
  assert.equal(toolPartView(null), null);
});

test('toolDisplayName joins server and tool with a dot', () => {
  assert.equal(toolDisplayName('gitlab__list_projects'), 'gitlab · list_projects');
  assert.equal(toolDisplayName('read_file'), 'read_file');
});
```

Expected: 失败，原因是 `./tool-part` 模块不存在。

- [ ] **Step 2: 运行测试，确认红灯**

```bash
npx tsx --test shared/tool-part.test.ts
```

Expected: 报错 `Cannot find module './tool-part'`。

- [ ] **Step 3: 添加最小实现**

```ts
// shared/tool-part.ts
/** Normalised view of an AI SDK tool UI part: static `tool-<name>` or dynamic (MCP). */
export interface ToolPartView {
  toolName: string;
  state: string;
  input: unknown;
  output: unknown;
  errorText?: string;
}

export function toolPartView(part: unknown): ToolPartView | null {
  if (!part || typeof part !== 'object') return null;
  const p = part as Record<string, unknown>;
  const type = typeof p.type === 'string' ? p.type : '';
  let toolName: string;
  if (type === 'dynamic-tool') toolName = String(p.toolName ?? '');
  else if (type.startsWith('tool-')) toolName = type.slice('tool-'.length);
  else return null;
  return {
    toolName,
    state: typeof p.state === 'string' ? p.state : 'input-available',
    input: p.input,
    output: p.output,
    errorText: typeof p.errorText === 'string' ? p.errorText : undefined,
  };
}

// shortcut: splits at the first "__", so a server name containing "__" shows the wrong split; upgrade by passing the known server names.
export function toolDisplayName(toolName: string): string {
  return toolName.replace('__', ' · ');
}
```

Expected: 五个用例全部通过。

- [ ] **Step 4: 把测试加入 `npm test`，运行并做类型检查**

在 `package.json` 的 `test` 脚本末尾追加 ` && tsx --test shared/tool-part.test.ts`。

```bash
npx tsx --test shared/tool-part.test.ts
npm run typecheck
```

Expected: 测试全部通过，typecheck 通过。

## Task 2: `Chat.tsx` 使用新函数渲染 MCP 调用

**Files:**

- Modify: `client/src/Chat.tsx:1-9`（新增导入）
- Modify: `client/src/Chat.tsx:84`（卡片标题使用 `toolDisplayName`）
- Modify: `client/src/Chat.tsx:488-510`（工具分片分支改用 `toolPartView`）

**Interfaces:**

- Consumes: `toolPartView`、`toolDisplayName`、`ToolPartView` from `@shared/tool-part`（Task 1）
- Produces: 无（UI 渲染变更）

**Checks:**

- `npm run typecheck`
- `npx tsx --test shared/tool-part.test.ts`

- [ ] **Step 1: 添加导入**

在 `client/src/Chat.tsx` 第 8 行 `import type { SessionMeta } from '@shared/types';` 之后追加：

```tsx
import { toolDisplayName, toolPartView } from '@shared/tool-part';
```

Expected: 导入路径与现有 `@shared/types` 一致，typecheck 能解析。

- [ ] **Step 2: 卡片标题使用 `toolDisplayName`**

把 `client/src/Chat.tsx` 第 84 行：

```tsx
        <span className="tool-name">{TOOL_LABELS[toolName] ?? toolName}</span>
```

改为：

```tsx
        <span className="tool-name">{TOOL_LABELS[toolName] ?? toolDisplayName(toolName)}</span>
```

Expected: 内置工具（如 `read_file`）标题不变；MCP 工具显示为 `服务 · 工具`。

- [ ] **Step 3: 工具分片分支改用 `toolPartView`**

把 `client/src/Chat.tsx` 第 488–510 行的整个 `if (part.type.startsWith('tool-')) { ... }` 块替换为：

```tsx
          const tool = toolPartView(part);
          if (tool) {
            // The `task` tool's activity is rendered by SubagentCard via its
            // data-subagent parts; skip the raw tool card to avoid a duplicate
            // React key (both share the same toolCallId).
            if (tool.toolName === 'task') return null;
            return (
              <ToolCard
                key={`tool-${(part as { toolCallId?: string }).toolCallId ?? i}`}
                toolName={tool.toolName}
                state={tool.state}
                input={tool.input}
                output={tool.output}
                errorText={tool.errorText}
              />
            );
          }
```

Expected: `tool-ask_user` 在它之前已经返回，不受影响；`dynamic-tool` 分片现在会渲染成 `ToolCard`。

- [ ] **Step 4: 类型检查**

```bash
npm run typecheck
```

Expected: 通过。如果 `part` 的类型与 `toolPartView(part: unknown)` 不兼容，它应该可以直接传入（参数是 `unknown`），不需要断言。

## Task 3: 浏览器验证（实时对话 + 历史会话）

本任务不改动应用代码，只用 Playwright MCP 工具验证行为。前提：dev 服务已运行（`npm run dev`），且已配置可用的模型 API Key（否则 agent 无法调用工具）。

Expected 不依赖 Task 1/2 之外的功能，因为 `demo` 使用仓库内置的 stdio 示例服务，不需要外部服务。

**Files:**

- Create（临时，验证后删除）: `users/mcp-display-check/mcp.json`

- [ ] **Step 1: 准备临时用户的 MCP 配置**

写入 `users/mcp-display-check/mcp.json`：

```json
{
  "mcpServers": {
    "demo": {
      "type": "stdio",
      "command": "node",
      "args": ["examples/mcp-stdio-server.mjs"],
      "enabled": true
    }
  }
}
```

Expected: 该用户的管理面板中出现 `demo`，状态为已连接，工具数为 1（`get_time`）。

- [ ] **Step 2: 实时对话中出现 MCP 工具卡片**

1. 打开 `http://localhost:5173/?userId=mcp-display-check`。
2. 在 `.composer textarea` 中输入：`调用 demo 的 get_time 工具，告诉我当前时间`。
3. 点击 `.composer button[type=submit]`。

Expected: 60 秒内出现 `.tool-card`，其 `.tool-name` 文本为 `demo · get_time`，且 `.tool-dot.ok` 存在（成功状态）。展开卡片（点击 `.tool-header`）后，`Result` 区域包含一个时间字符串。

- [ ] **Step 3: 刷新后历史会话中仍显示**

1. 刷新页面，保持 `userId=mcp-display-check`。
2. 在侧栏中点击刚才的会话。

Expected: 同一张 `.tool-card`（`.tool-name` 为 `demo · get_time`）仍然显示。

- [ ] **Step 4: 清理**

删除 `users/mcp-display-check/` 目录。

Expected: 目录不存在，`git status` 不包含该目录。

## Task 4: 全量检查

- [ ] **Step 1: 运行全量测试**

```bash
npm test && npm run test:http
```

Expected: 全部通过。
