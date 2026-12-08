# 01: 支持传入附件（图片 + 文本文件）

**Goal:** 用户可以在输入框里添加图片和文本类文件（按钮、拖拽、粘贴），随消息一起发给 agent；附件随会话保存，历史会话里仍能看到。

**Architecture:** 附件是 `UIMessage` 里的 AI SDK `file` 分片（`FileUIPart`，`url` 为 base64 data URL），传输协议和 `/api` 路径不变。分类与限制规则放在 `shared/attachment.ts`，客户端（拒绝并提示）和服务端（信任边界校验）共用同一份判断。服务端在 `chatPost` 里校验（400），在 `runTurn` 里先 `trimHistory`、再把文本文件分片替换成 `text` 分片后交给模型；图片分片原样交给 AI SDK 原生处理。`server/engine.ts` 不引入 Koa。

**Tech Stack:** TypeScript、React + Vite、AI SDK 7（`FileUIPart`、`sendMessage({ text, files })`）、`node:test` + `tsx --test`、Playwright MCP（浏览器验证）。

**Spec:** 本次 grilling 的结论（Q1–Q13，全部按推荐）：见下方 Global Constraints。无独立 spec/ticket 文件。

**Ticket:** 无。

**Global Constraints:**

- 类型：图片 `image/png|jpeg|gif|webp`（不接受 SVG）；文本类文件 = 扩展名在白名单内，或 `type` 以 `text/` 开头。其他类型（PDF、docx、zip 等）客户端拒绝并提示。
- 限制：单张图片 ≤ 4 MB；单个文本文件 ≤ 200 000 字节（同 `AGENT_MAX_READ_BYTES` 默认值）；每条消息最多 4 个附件。客户端与服务端各校验一次；服务端超限返回 400。
- 图片以原生 `file` 分片发给模型；文本文件由服务端转成 `text` 分片（`<attachment name="…">…</attachment>`），界面和存储里仍是附件。
- 字节以 data URL 存在消息 JSON 里（随会话存入 SQLite）。这是已知的取舍，用 `shortcut:` 注释标明。
- `trimHistory` 行为不变：较早（第 8 条之前）消息里的附件不再发给模型，界面仍显示。顺序为先 `trimHistory` 再转文本。
- 不预判模型是否支持图片：提供商的错误直接显示在现有错误横幅里；README 说明“图片需要多模态模型”。
- 只有附件、没有文字也可以发送。
- 添加方式：📎 按钮、拖拽到输入区、粘贴剪贴板文件（三者共用 `addFiles`）。
- 显示：发送前，输入框上方显示待发附件（图片缩略图 / 文本文件名 + 大小，带 × 移除）；发送后和历史会话里，图片显示缩略图（点击在新标签页打开），文本文件显示文件名标签。
- `AGENTS.md` 规则：`server/engine.ts` 不导入 Koa；AI SDK `UIMessageStream` 协议和 `/api` 路径不变。
- 不新增依赖。
- 术语：使用 `CONTEXT.md` 的 **Attachment**（已写入，未提交；随本批次一起提交）；避免 upload、document、asset。

**Checks:**

- `npm run typecheck`
- `npx tsx --test shared/attachment.test.ts server/agent/attachments.test.ts`
- `npm run test:http`
- 最终：`npm test`（见 Task 5 的说明：Windows 上两个既有测试会失败，需要逐个运行其余测试）

## Task 1: 共用的附件分类规则

**Files:**

- Create: `shared/attachment.ts`
- Create: `shared/attachment.test.ts`
- Modify: `package.json`（`test` 脚本的最后一段）
- Modify: `AGENTS.md`（`shared/` 一行）

**Interfaces:**

- Produces:
  - `MAX_ATTACHMENTS = 4`、`MAX_IMAGE_BYTES = 4 * 1024 * 1024`、`MAX_TEXT_BYTES = 200_000`
  - `type AttachmentKind = 'image' | 'text'`
  - `classifyAttachment(file: { name: string; type: string; size: number }): { ok: true; kind: AttachmentKind } | { ok: false; reason: string }`

**Checks:**

- `npm run typecheck`
- `npx tsx --test shared/attachment.test.ts`

- [ ] **Step 1: 写失败的测试**

```ts
// shared/attachment.test.ts
import assert from 'node:assert';
import { test } from 'node:test';
import { classifyAttachment, MAX_IMAGE_BYTES, MAX_TEXT_BYTES } from './attachment';

test('png under the limit is an image', () => {
  assert.deepEqual(classifyAttachment({ name: 'a.png', type: 'image/png', size: 1024 }), {
    ok: true,
    kind: 'image',
  });
});

test('a known text extension wins over a misleading type', () => {
  // Windows reports .ts as video/mp2t and .csv may have an empty type.
  assert.deepEqual(classifyAttachment({ name: 'main.ts', type: 'video/mp2t', size: 10 }), {
    ok: true,
    kind: 'text',
  });
  assert.deepEqual(classifyAttachment({ name: 'data.csv', type: '', size: 10 }), {
    ok: true,
    kind: 'text',
  });
});

test('a text/* type is text even without a known extension', () => {
  assert.deepEqual(classifyAttachment({ name: 'notes', type: 'text/plain', size: 10 }), {
    ok: true,
    kind: 'text',
  });
});

test('svg, pdf and archives are rejected', () => {
  for (const [name, type] of [
    ['a.svg', 'image/svg+xml'],
    ['a.pdf', 'application/pdf'],
    ['a.zip', 'application/zip'],
  ]) {
    const result = classifyAttachment({ name, type, size: 10 });
    assert.equal(result.ok, false, name);
  }
});

test('size limits differ for images and text', () => {
  assert.equal(classifyAttachment({ name: 'a.png', type: 'image/png', size: MAX_IMAGE_BYTES }).ok, true);
  assert.equal(classifyAttachment({ name: 'a.png', type: 'image/png', size: MAX_IMAGE_BYTES + 1 }).ok, false);
  assert.equal(classifyAttachment({ name: 'a.txt', type: 'text/plain', size: MAX_TEXT_BYTES }).ok, true);
  assert.equal(classifyAttachment({ name: 'a.txt', type: 'text/plain', size: MAX_TEXT_BYTES + 1 }).ok, false);
});
```

Expected: 测试文件存在，但因为 `./attachment` 模块不存在而无法加载。

- [ ] **Step 2: 运行，确认红灯**

```bash
npx tsx --test shared/attachment.test.ts
```

Expected: 失败，原因是找不到模块 `./attachment`。

- [ ] **Step 3: 写最小实现**

```ts
// shared/attachment.ts
export const MAX_ATTACHMENTS = 4;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_TEXT_BYTES = 200_000;

export type AttachmentKind = 'image' | 'text';
export type AttachmentCheck = { ok: true; kind: AttachmentKind } | { ok: false; reason: string };

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'json', 'csv', 'tsv', 'log', 'yaml', 'yml', 'toml', 'xml', 'sql', 'sh',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'c', 'h', 'cpp',
  'hpp', 'cs', 'rb', 'php', 'html', 'css', 'ini',
]);

/** Shared by the client (reject early) and the server (trust boundary). */
export function classifyAttachment(file: { name: string; type: string; size: number }): AttachmentCheck {
  const ext = file.name.includes('.') ? file.name.split('.').pop()!.toLowerCase() : '';
  let kind: AttachmentKind;
  if (TEXT_EXTENSIONS.has(ext) || file.type.startsWith('text/')) kind = 'text';
  else if (IMAGE_TYPES.has(file.type)) kind = 'image';
  else {
    return {
      ok: false,
      reason: `${file.name || 'file'}: only images (png, jpeg, gif, webp) and text files are supported.`,
    };
  }
  const max = kind === 'image' ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
  if (file.size > max) {
    return { ok: false, reason: `${file.name || 'file'}: larger than the ${Math.round(max / 1024)} KB limit.` };
  }
  return { ok: true, kind };
}
```

Expected: 5 个用例满足。

- [ ] **Step 4: 把测试并入 `npm test`，并更新 `AGENTS.md`**

`package.json` 的 `test` 脚本最后一段：

```diff
-... && tsx --test shared/tool-part.test.ts"
+... && tsx --test shared/tool-part.test.ts shared/attachment.test.ts server/agent/attachments.test.ts"
```

`AGENTS.md`（`shared/` 现在除了类型也放两端共用的纯函数）：

```diff
-- `shared/` — types used by both sides (Session, SessionMeta).
+- `shared/` — types and small pure helpers used by both sides (Session, SessionMeta, tool-part and attachment rules).
```

注意：`server/agent/attachments.test.ts` 在 Task 2 才创建，所以本步只改脚本，不立即运行 `npm test`。

Expected: 改动只涉及两行。

- [ ] **Step 5: 运行测试和类型检查**

```bash
npx tsx --test shared/attachment.test.ts
npm run typecheck
```

Expected: 5/5 通过，typecheck 无报错。

## Task 2: 服务端校验和文本内联

**Files:**

- Create: `server/agent/attachments.ts`
- Create: `server/agent/attachments.test.ts`

**Interfaces:**

- Consumes: `classifyAttachment`、`MAX_ATTACHMENTS` from `@shared/attachment`
- Produces:
  - `validateAttachments(messages: UIMessage[]): string | null`：返回第一个错误说明，没问题返回 `null`
  - `inlineTextAttachments(messages: UIMessage[]): UIMessage[]`：文本文件的 `file` 分片替换为 `text` 分片，其余不变

**Checks:**

- `npm run typecheck`
- `npx tsx --test server/agent/attachments.test.ts`

- [ ] **Step 1: 写失败的测试**

```ts
// server/agent/attachments.test.ts
import assert from 'node:assert';
import { test } from 'node:test';
import type { UIMessage } from 'ai';
import { MAX_TEXT_BYTES } from '@shared/attachment';
import { inlineTextAttachments, validateAttachments } from './attachments';

const dataUrl = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString('base64')}`;
const file = (filename: string, mediaType: string, bytes: Buffer) => ({
  type: 'file' as const,
  filename,
  mediaType,
  url: dataUrl(mediaType, bytes),
});
const userMsg = (...parts: UIMessage['parts']): UIMessage => ({ id: 'm', role: 'user', parts });

test('valid text and image attachments pass', () => {
  const m = userMsg(
    file('a.txt', 'text/plain', Buffer.from('hello')),
    file('b.png', 'image/png', Buffer.from([1, 2, 3])),
    { type: 'text', text: 'see files' },
  );
  assert.equal(validateAttachments([m]), null);
});

test('more than four attachments are rejected', () => {
  const parts = Array.from({ length: 5 }, () => file('a.txt', 'text/plain', Buffer.from('x')));
  assert.match(validateAttachments([userMsg(...parts)])!, /At most 4/);
});

test('non-data URLs are rejected', () => {
  const m = userMsg({ type: 'file', filename: 'a.txt', mediaType: 'text/plain', url: 'http://evil.test/a.txt' });
  assert.match(validateAttachments([m])!, /data URL/);
});

test('unsupported types and oversized text are rejected', () => {
  assert.match(validateAttachments([userMsg(file('a.pdf', 'application/pdf', Buffer.from('x')))])!, /only images/);
  const big = Buffer.alloc(MAX_TEXT_BYTES + 1, 'a');
  assert.match(validateAttachments([userMsg(file('big.txt', 'text/plain', big))])!, /limit/);
});

test('text that is not valid UTF-8 is rejected', () => {
  const bad = file('a.txt', 'text/plain', Buffer.from([0xff, 0xfe, 0x00]));
  assert.match(validateAttachments([userMsg(bad)])!, /UTF-8/);
});

test('inlineTextAttachments turns text files into text parts and keeps images', () => {
  const image = file('b.png', 'image/png', Buffer.from([1, 2, 3]));
  const [out] = inlineTextAttachments([
    userMsg(file('notes.md', 'text/plain', Buffer.from('pineapple-42')), image, { type: 'text', text: 'hi' }),
  ]);
  assert.deepEqual(out.parts, [
    { type: 'text', text: '<attachment name="notes.md">\npineapple-42\n</attachment>' },
    image,
    { type: 'text', text: 'hi' },
  ]);
});

test('messages without files are unchanged', () => {
  const m = userMsg({ type: 'text', text: 'hi' });
  assert.deepEqual(inlineTextAttachments([m]), [m]);
});
```

Expected: 用例存在，但 `./attachments` 不存在，无法加载。

- [ ] **Step 2: 运行，确认红灯**

```bash
npx tsx --test server/agent/attachments.test.ts
```

Expected: 失败，原因是找不到模块 `./attachments`。

- [ ] **Step 3: 写最小实现**

```ts
// server/agent/attachments.ts
import type { UIMessage } from 'ai';
import { classifyAttachment, MAX_ATTACHMENTS } from '@shared/attachment';

type FilePart = Extract<UIMessage['parts'][number], { type: 'file' }>;

const utf8 = new TextDecoder('utf-8', { fatal: true });

function decodeDataUrl(url: string): Buffer | null {
  const comma = url.indexOf(',');
  if (!url.startsWith('data:') || comma < 0 || !url.slice(0, comma).endsWith(';base64')) return null;
  return Buffer.from(url.slice(comma + 1), 'base64');
}

function decodeText(bytes: Buffer): string | null {
  try {
    const text = utf8.decode(bytes);
    return text.includes('\0') ? null : text;
  } catch {
    return null;
  }
}

function inspect(part: FilePart) {
  const bytes = decodeDataUrl(part.url);
  const name = part.filename ?? 'attachment';
  const check = bytes ? classifyAttachment({ name, type: part.mediaType, size: bytes.length }) : null;
  return { bytes, name, check };
}

/** Trust boundary: the first problem found in any message's attachments, or null. */
export function validateAttachments(messages: UIMessage[]): string | null {
  for (const message of messages) {
    const files = message.parts.filter((p): p is FilePart => p.type === 'file');
    if (files.length > MAX_ATTACHMENTS) return `At most ${MAX_ATTACHMENTS} attachments per message.`;
    for (const part of files) {
      const { bytes, name, check } = inspect(part);
      if (!bytes || !check) return `${name}: must be an inline base64 data URL.`;
      if (!check.ok) return check.reason;
      if (check.kind === 'text' && decodeText(bytes) === null) return `${name}: not valid UTF-8 text.`;
    }
  }
  return null;
}

/** The OpenAI chat provider rejects text file parts, so hand text files to the model as plain text. */
export function inlineTextAttachments(messages: UIMessage[]): UIMessage[] {
  return messages.map((message) => ({
    ...message,
    parts: message.parts.map((part) => {
      if (part.type !== 'file') return part;
      const { bytes, name, check } = inspect(part);
      if (!bytes || !check?.ok || check.kind !== 'text') return part;
      const text = decodeText(bytes);
      if (text === null) return part;
      return { type: 'text' as const, text: `<attachment name="${name.replaceAll('"', "'")}">\n${text}\n</attachment>` };
    }),
  }));
}
```

Expected: 7 个用例满足。

- [ ] **Step 4: 运行测试和类型检查**

```bash
npx tsx --test server/agent/attachments.test.ts
npm run typecheck
```

Expected: 7/7 通过，typecheck 无报错。

## Task 3: 接入 `chatPost` 和 `runTurn`

**Files:**

- Modify: `server/http/handlers/chat.ts:23-31`
- Modify: `server/engine.ts:94`（`runAgent(trimHistory(messages), …)`）以及 import 区
- Test: `server/http/app.test.ts`

**Interfaces:**

- Consumes: `validateAttachments`、`inlineTextAttachments` from `@/agent/attachments`（Task 2）
- Produces: `POST /api/chat` 在附件不合法时返回 `400 { error: string }`；其余行为不变

**Checks:**

- `npm run typecheck`
- `npm run test:http`

- [ ] **Step 1: 写失败的 HTTP 测试**

在 `server/http/app.test.ts` 里，`createApp` 导入之前加两行（保证 `missingKeyVar` 检查先通过，才能走到附件校验）：

```ts
process.env.DEEPSEEK_API_KEY ||= 'test-key';
process.env.OPENAI_API_KEY ||= 'test-key';
```

在现有测试的 `finally` 之前追加：

```ts
    const tooMany = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-id': 'http-test' },
      body: JSON.stringify({
        messages: [
          {
            id: 'm',
            role: 'user',
            parts: Array.from({ length: 5 }, () => ({
              type: 'file',
              filename: 'a.txt',
              mediaType: 'text/plain',
              url: 'data:text/plain;base64,aGk=',
            })),
          },
        ],
      }),
    });
    assert.equal(tooMany.status, 400);
    assert.match(((await tooMany.json()) as { error: string }).error, /At most 4/);
```

Expected: 当前返回的不是 400（请求会进入 `runTurn` 去调用模型），断言失败。

- [ ] **Step 2: 运行，确认红灯**

```bash
npm run test:http
```

Expected: `api routes answer through the Koa bridge` 因状态码不是 400 而失败。

- [ ] **Step 3: 接入校验和内联**

`server/http/handlers/chat.ts`：

```ts
import { validateAttachments } from '@/agent/attachments';
```

在 `messages` 数组检查之后、读取 `sessionHeader` 之前：

```ts
  const invalid = validateAttachments(messages as UIMessage[]);
  if (invalid) return Response.json({ error: invalid }, { status: 400 });
```

`server/engine.ts`：

```ts
import { inlineTextAttachments } from './agent/attachments';
```

```diff
-          const result = await runAgent(trimHistory(messages), entry?.abortController.signal);
+          const result = await runAgent(
+            inlineTextAttachments(trimHistory(messages)),
+            entry?.abortController.signal,
+          );
```

Expected: `engine.ts` 仍然不导入 Koa；先修剪、再转文本。

- [ ] **Step 4: 运行测试和类型检查**

```bash
npm run test:http
npm run typecheck
```

Expected: 两者通过。

## Task 4: 客户端：添加、预览、发送、历史显示

**Files:**

- Create: `client/src/attachments.ts`
- Modify: `client/src/Chat.tsx`（import 区；`MessageView` 的 `parts.map` 约 444-457 行；`useState` 区约 578 行；`<form className="composer">` 约 965-1005 行）
- Modify: `client/src/globals.css`（`.composer` 约 437 行，并在其后追加附件样式）

**Interfaces:**

- Consumes: `classifyAttachment`、`MAX_ATTACHMENTS` from `@shared/attachment`（Task 1）
- Produces（`client/src/attachments.ts`）：
  - `filesToParts(files: File[], existing: number): Promise<{ parts: FileUIPart[]; error?: string }>`
  - `partSizeLabel(part: FileUIPart): string`
  - `openDataUrl(url: string): Promise<void>`

**Checks:**

- `npm run typecheck`

本任务是 React 界面逻辑，没有现成的组件测试设施；逻辑核心（分类和限制）已在 Task 1 的单元测试里覆盖，界面行为在 Task 5 用真实浏览器验证。

- [ ] **Step 1: 新建 `client/src/attachments.ts`**

```ts
import type { FileUIPart } from 'ai';
import { classifyAttachment, MAX_ATTACHMENTS } from '@shared/attachment';

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** Valid files become file parts; `error` explains the first rejected one. */
export async function filesToParts(
  files: File[],
  existing: number,
): Promise<{ parts: FileUIPart[]; error?: string }> {
  const parts: FileUIPart[] = [];
  let error: string | undefined;
  for (const file of files) {
    if (existing + parts.length >= MAX_ATTACHMENTS) {
      error ??= `At most ${MAX_ATTACHMENTS} attachments per message.`;
      break;
    }
    const check = classifyAttachment(file);
    if (!check.ok) {
      error ??= check.reason;
      continue;
    }
    parts.push({
      type: 'file',
      // Text files are normalised so the server never trusts an OS-specific type (.ts → video/mp2t).
      mediaType: check.kind === 'text' ? 'text/plain' : file.type,
      filename: file.name,
      url: await readDataUrl(file),
    });
  }
  return { parts, error };
}

export function partSizeLabel(part: FileUIPart): string {
  const base64 = part.url.length - part.url.indexOf(',') - 1;
  return `${Math.max(1, Math.round((base64 * 0.75) / 1024))} KB`;
}

// shortcut: the blob URL is never revoked; fine for a handful of clicks per session.
/** Browsers block top-level navigation to data: URLs, so open a blob URL instead. */
export async function openDataUrl(url: string): Promise<void> {
  const blob = await (await fetch(url)).blob();
  window.open(URL.createObjectURL(blob), '_blank');
}
```

Expected: 文件没有 JSX，客户端 tsconfig（`types: []`，带 DOM lib）可以通过。

- [ ] **Step 2: `Chat.tsx`：import、状态、`addFiles`**

import：

```ts
import type { FileUIPart } from 'ai';
import { filesToParts, openDataUrl, partSizeLabel } from './attachments';
```

（`ai` 的值导入已存在，类型导入单独写一行以免与现有 `import { … } from 'ai'` 混淆；也可以并入现有行。）

在 `const [input, setInput] = useState('');` 后面：

```tsx
  const [attachments, setAttachments] = useState<FileUIPart[]>([]);
  const [attachError, setAttachError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    const { parts, error } = await filesToParts(files, attachments.length);
    setAttachments((prev) => [...prev, ...parts]);
    setAttachError(error ?? '');
  };
```

Expected: 状态与函数就位，尚未被使用。

- [ ] **Step 3: `Chat.tsx`：消息里显示附件**

在 `MessageView` 之前新增组件：

```tsx
function AttachmentView({ part }: { part: FileUIPart }) {
  if (!part.mediaType.startsWith('image/')) {
    return (
      <span className="attach-chip">
        📄 <span className="attach-name">{part.filename}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="attach-thumb-btn"
      title="Open image"
      onClick={() => void openDataUrl(part.url)}
    >
      <img className="attach-thumb" src={part.url} alt={part.filename ?? 'image'} />
    </button>
  );
}
```

在 `MessageView` 的 `message.parts.map` 里，`part.type === 'text'` 分支之前：

```tsx
          if (part.type === 'file') {
            return <AttachmentView key={i} part={part} />;
          }
```

Expected: 实时消息和历史会话里的 `file` 分片会被渲染（历史会话本来就保存完整分片）。

- [ ] **Step 4: `Chat.tsx`：输入区**

把 `<form className="composer" onSubmit=…>` 改为：

```tsx
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if ((input.trim() || attachments.length) && !busy) {
            ensureSessionId();
            stickToBottom.current = true;
            sendMessage(input.trim() ? { text: input, files: attachments } : { files: attachments });
            setInput('');
            setAttachments([]);
            setAttachError('');
          }
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          void addFiles([...e.dataTransfer.files]);
        }}
      >
        {(attachments.length > 0 || attachError) && (
          <div className="attach-strip">
            {attachments.map((a, i) => (
              <span key={i} className="attach-chip">
                {a.mediaType.startsWith('image/') ? <img src={a.url} alt={a.filename ?? 'image'} /> : '📄'}
                <span className="attach-name">{a.filename}</span>
                {!a.mediaType.startsWith('image/') && <span className="attach-size">{partSizeLabel(a)}</span>}
                <button
                  type="button"
                  aria-label={`Remove ${a.filename}`}
                  onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i))}
                >
                  ×
                </button>
              </span>
            ))}
            {attachError && <span className="attach-error">{attachError}</span>}
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          className="btn btn-secondary"
          title="Attach images or text files"
          aria-label="Attach files"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
        >
          📎
        </button>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask the agent to inspect, edit or run something… (press Send to submit)"
          rows={1}
          disabled={busy}
          onKeyDown={(e) => {
            // Enter inserts a newline; do not submit on Enter.
            // Users send with the Send button (or Cmd/Ctrl+Enter for convenience).
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (!files.length) return;
            e.preventDefault();
            void addFiles(files);
          }}
        />
```

发送按钮的禁用条件：

```diff
-          <button type="submit" className="btn" disabled={!input.trim()}>
+          <button type="submit" className="btn" disabled={!input.trim() && attachments.length === 0}>
```

Expected: 三种添加方式共用 `addFiles`；只有附件也能发送；无文字时用 `{ files }`，避免产生空的 `text` 分片。

- [ ] **Step 5: `globals.css`**

`.composer` 加 `flex-wrap: wrap;`，并在 `.composer textarea:focus` 之后追加：

```css
.attach-strip {
  flex: 0 0 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.attach-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 12px;
}

.msg-user .attach-chip {
  margin: 0 8px 8px 0;
}

.attach-chip img {
  width: 32px;
  height: 32px;
  object-fit: cover;
  border-radius: 4px;
}

.attach-size {
  color: var(--text-dim);
}

.attach-chip button {
  background: none;
  border: none;
  color: var(--text-dim);
  cursor: pointer;
}

.attach-thumb-btn {
  display: block;
  margin-bottom: 8px;
  padding: 0;
  background: none;
  border: none;
  cursor: zoom-in;
}

.attach-thumb {
  display: block;
  max-width: 240px;
  max-height: 180px;
  border-radius: 8px;
}

.attach-error {
  color: var(--error);
  font-size: 12px;
}
```

Expected: 附件条占满一行，在输入框上方；📎、输入框、Send 仍在同一行。

- [ ] **Step 6: 类型检查**

```bash
npm run typecheck
```

Expected: 通过。若 `onChange` 里 `e.target.files` 的展开报类型错误，改为 `Array.from(e.target.files ?? [])`。

## Task 5: 文档、浏览器验证、全量检查

**Files:**

- Modify: `README.md`（在 `## Ask-user tool` 之前新增 `## Attachments`）
- 浏览器验证无新增文件；临时文件放在 `C:\Users\daneding\AppData\Local\Temp\opencode\attach-check\`，临时用户目录 `users/attach-check` 在最后删除。

**Interfaces:**

- Consumes: Task 1–4 的全部产出。

**Checks:**

- `npm run typecheck`
- `npx tsx --test shared/attachment.test.ts shared/tool-part.test.ts server/agent/attachments.test.ts`
- `npm run test:http`
- `npm test`

- [ ] **Step 1: README**

```markdown
## Attachments

Use the 📎 button, drag files onto the input area, or paste from the clipboard. Supported:

- Images (png, jpeg, gif, webp, up to 4 MB). They are sent to the model as-is, so the configured model must accept image input (the default `deepseek-chat` does not; the provider's error shows in the error banner).
- Text files (common code/config/log extensions or `text/*`, up to 200 KB). The server inlines their content into the prompt, so any model works.

At most 4 attachments per message; they are stored with the session as data URLs. Only the most recent messages (see `trimHistory`) are replayed to the model. If an image makes the provider fail, start a new session or switch to a vision-capable model.
```

Expected: README 以英文书写，与项目一致。

- [ ] **Step 2: 准备浏览器验证的文件和用户**

```powershell
$d = 'C:\Users\daneding\AppData\Local\Temp\opencode\attach-check'
New-Item -ItemType Directory -Force $d | Out-Null
Set-Content -Path "$d\notes.txt" -Value 'The secret word is pineapple-42.'
Set-Content -Path "$d\big.txt" -Value ('a' * 300000)
[IO.File]::WriteAllBytes("$d\tiny.png", [Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='))
```

dev 服务（3001/5173）应已在运行；页面用 `http://localhost:5173/?userId=attach-check`。

Expected: 三个文件存在。

- [ ] **Step 3: 用 Playwright MCP 验证（真实浏览器）**

必须用浏览器：涉及文件选择器、拖拽/粘贴、`FileReader`、blob URL 打开新标签、刷新后的历史恢复，单元测试无法证明。

按顺序完成并检查：

1. 点击 📎，在文件选择器里选择 `notes.txt` 和 `tiny.png`。Expected: 附件条出现一个带 `notes.txt` + 大小的标签和一个带缩略图的标签，各有 ×。
2. 点击 `tiny.png` 标签的 ×。Expected: 该标签消失，`notes.txt` 仍在。
3. 再选择 `big.txt`。Expected: 不会加入，附件条里出现红色错误 `big.txt: larger than the 195 KB limit.`。
4. 输入“文件里的暗号是什么？”并点 Send。Expected: 用户消息里显示 `📄 notes.txt` 标签；agent 的回复包含 `pineapple-42`；附件条清空。
5. 只选 `tiny.png`，不输入文字，点 Send。Expected: Send 可点击；用户消息里显示缩略图；默认 `deepseek-chat` 下错误横幅出现提供商的错误（这是预期的，说明请求带着图片发出）。
6. 点击消息里的缩略图。Expected: 新标签页打开该图片（`browser_tabs` 可见第二个标签）。
7. 刷新页面。Expected: 历史会话里 `notes.txt` 标签和缩略图仍在，控制台无错误。
8. （可选）对输入区触发粘贴一个图片文件。Expected: 附件条出现缩略图。

清理：关闭浏览器，删除 `users/attach-check`、仓库根目录下的 `.playwright-mcp/` 和临时目录 `…\opencode\attach-check`。

- [ ] **Step 4: 全量检查**

```bash
npm run typecheck
npx tsx --test shared/attachment.test.ts shared/tool-part.test.ts server/agent/attachments.test.ts
npm run test:http
npm test
git diff --check
```

Expected:

- 前三条通过，`git diff --check` 无输出。
- `npm test` 在 Windows 上会在第一个脚本 `server/lib/sandbox.test.ts` 失败（硬编码 `/tmp/workspace`，既有问题，与本次无关），链中后面的测试不会执行。所以改为逐个运行其余脚本并确认通过：`tsx server/sessions/store.test.ts`、`server/agent/history.test.ts`、`server/agent/active-streams.test.ts`、`server/tools/task.test.ts`；`server/skills/materialize.test.ts` 在 Windows 上因符号链接 EPERM 失败，同属既有问题。不修改这两个既有测试。
- `git status` 里只应出现本批次文件和 `CONTEXT.md`；用户自己的 `mcp.json` / `users/alice/mcp.json` 改动不要暂存。
