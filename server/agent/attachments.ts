import type { UIMessage } from 'ai';
import { classifyAttachment, MAX_ATTACHMENTS } from '@shared/attachment';

type FilePart = Extract<UIMessage['parts'][number], { type: 'file' }>;

const utf8 = new TextDecoder('utf-8', { fatal: true });

function decodeDataUrl(url: string): Buffer | null {
  const comma = url.indexOf(',');
  if (!url.startsWith('data:') || comma < 0 || !url.slice(0, comma).endsWith(';base64')) return null;
  const payload = url.slice(comma + 1);
  // Buffer.from silently skips invalid characters, so check the alphabet first.
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) return null;
  return Buffer.from(payload, 'base64');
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
    if (!Array.isArray(message?.parts)) return 'Each message needs a parts array.';
    const files = message.parts.filter((p): p is FilePart => p?.type === 'file');
    if (files.length > MAX_ATTACHMENTS) return `At most ${MAX_ATTACHMENTS} attachments per message.`;
    for (const part of files) {
      if (typeof part.url !== 'string' || typeof part.mediaType !== 'string') return 'Malformed attachment.';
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
