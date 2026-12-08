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
