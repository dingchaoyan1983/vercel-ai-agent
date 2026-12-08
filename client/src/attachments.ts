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
      // shortcut: bytes live in the message JSON (SQLite), so the session DB grows with every attachment; move them to files under users/<id>/ when that hurts.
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
