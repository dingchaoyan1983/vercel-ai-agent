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
