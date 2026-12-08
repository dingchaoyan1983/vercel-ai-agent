import { useCallback, useEffect, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithToolCalls,
  type FileUIPart,
  type UIMessage,
} from 'ai';
import type { SessionMeta } from '@shared/types';
import { MAX_ATTACHMENTS } from '@shared/attachment';
import { toolDisplayName, toolPartView } from '@shared/tool-part';
import { filesToParts, openDataUrl, partSizeLabel } from './attachments';
import McpSettings from './McpSettings';

/**
 * Collect the toolCallIds of all `ask_user` parts in the last assistant
 * message's last step that are answered (have output).
 */
function answeredAskIds(messages: UIMessage[]): string[] {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return [];
  const ids: string[] = [];
  for (const p of last.parts) {
    if (p.type !== 'tool-ask_user') continue;
    const part = p as { toolCallId?: string; state?: string };
    if (!part.toolCallId) continue;
    if (part.state === 'output-available' || part.state === 'output-error') {
      ids.push(part.toolCallId);
    }
  }
  return ids;
}

const TOOL_LABELS: Record<string, string> = {
  read_file: 'Read file',
  write_file: 'Write file',
  edit_file: 'Edit file',
  list_dir: 'List dir',
  glob: 'Glob',
  grep: 'Grep',
  run_shell: 'Run shell',
};

function summarizeInput(toolName: string, input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const obj = input as Record<string, unknown>;
  switch (toolName) {
    case 'read_file':
    case 'write_file':
    case 'edit_file':
    case 'list_dir':
      return String(obj.path ?? '');
    case 'glob':
      return `${obj.pattern ?? ''}${obj.path && obj.path !== '.' ? ` in ${obj.path}` : ''}`;
    case 'grep':
      return `${obj.query ?? ''}${obj.include ? ` (${obj.include})` : ''}`;
    case 'run_shell':
      return String(obj.command ?? '');
    default:
      return '';
  }
}

function ToolCard({
  toolName,
  state,
  input,
  output,
  errorText,
}: {
  toolName: string;
  state: string;
  input: unknown;
  output: unknown;
  errorText?: string;
}) {
  const [open, setOpen] = useState(false);
  const isRunning =
    state === 'input-streaming' ||
    state === 'input-available' ||
    state === 'call';
  const isError = state === 'output-error';

  return (
    <div className={`tool-card ${isError ? 'tool-error' : ''}`}>
      <button className="tool-header" onClick={() => setOpen((o) => !o)}>
        <span className={`tool-dot ${isRunning ? 'running' : isError ? 'err' : 'ok'}`} />
        <span className="tool-name">{TOOL_LABELS[toolName] ?? toolDisplayName(toolName)}</span>
        <span className="tool-arg">{summarizeInput(toolName, input)}</span>
        <span className="tool-chevron">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="tool-body">
          <div className="tool-section-label">Input</div>
          <pre>{JSON.stringify(input ?? {}, null, 2)}</pre>
          {output !== undefined && output !== null && (
            <>
              <div className="tool-section-label">Result</div>
              <pre>{typeof output === 'string' ? output : JSON.stringify(output, null, 2)}</pre>
            </>
          )}
          {errorText && (
            <>
              <div className="tool-section-label">Error</div>
              <pre className="err-text">{errorText}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

interface AskUserInput {
  question?: string;
  options?: string[];
  allowMultiple?: boolean;
  context?: string;
}

/**
 * Sentinel output written when the user cancels a question. The model sees
 * this string as the tool result and is instructed (via prompt) to proceed on
 * its own best judgment or stop.
 */
const CANCELLED = '__CANCELLED__';

/**
 * A single question's draft state + body (options + custom input), WITHOUT its
 * own submit/cancel buttons. The parent form owns the shared Confirm/Cancel.
 */
function AskQuestionBody({
  input,
  selected,
  custom,
  onToggle,
  onCustomChange,
}: {
  input: AskUserInput;
  selected: string[];
  custom: string;
  onToggle: (opt: string) => void;
  onCustomChange: (value: string) => void;
}) {
  const options = Array.isArray(input.options) ? input.options : [];
  return (
    <div className="ask-body">
      {input.context && <div className="ask-context">{input.context}</div>}
      <div className="ask-question">
        {input.question ?? 'Your input is required.'}
      </div>
      {options.length > 0 && (
        <div className="ask-options">
          {options.map((opt) => (
            <button
              key={opt}
              type="button"
              className={`ask-option ${selected.includes(opt) ? 'selected' : ''}`}
              onClick={() => onToggle(opt)}
            >
              {opt}
            </button>
          ))}
        </div>
      )}
      <input
        type="text"
        className="ask-custom-input"
        placeholder={
          options.length > 0 ? 'Or type a custom answer…' : 'Type your answer…'
        }
        value={custom}
        onChange={(e) => onCustomChange(e.target.value)}
      />
    </div>
  );
}

/**
 * A group of `ask_user` questions rendered as ONE form with a single shared
 * Confirm / Cancel. Users fill in all questions, then submit together.
 */
function AskUserForm({
  items,
  onSubmit,
  onCancelAll,
}: {
  items: { toolCallId: string; input: AskUserInput }[];
  onSubmit: (answers: { toolCallId: string; answer: string }[]) => void;
  onCancelAll: () => void;
}) {
  // draft[ toolCallId ] = { selected: string[], custom: string }
  const [draft, setDraft] = useState<
    Record<string, { selected: string[]; custom: string }>
  >(() =>
    Object.fromEntries(items.map((it) => [it.toolCallId, { selected: [], custom: '' }])),
  );

  const toggle = (id: string, opt: string, allowMultiple: boolean) => {
    setDraft((prev) => {
      const cur = prev[id] ?? { selected: [], custom: '' };
      const selected = allowMultiple
        ? cur.selected.includes(opt)
          ? cur.selected.filter((o) => o !== opt)
          : [...cur.selected, opt]
        : [opt];
      return { ...prev, [id]: { ...cur, selected } };
    });
  };

  const setCustom = (id: string, custom: string) => {
    setDraft((prev) => ({
      ...prev,
      [id]: { ...(prev[id] ?? { selected: [], custom: '' }), custom },
    }));
  };

  const answerOf = (id: string): string => {
    const d = draft[id] ?? { selected: [], custom: '' };
    const parts: string[] = [];
    if (d.selected.length > 0) parts.push(d.selected.join(', '));
    if (d.custom.trim()) parts.push(d.custom.trim());
    return parts.join(' | ') || d.custom.trim();
  };

  // Require every question to be answered (either an option or custom text).
  const allAnswered = items.every((it) => answerOf(it.toolCallId).length > 0);

  const confirm = () => {
    if (!allAnswered) return;
    onSubmit(items.map((it) => ({ toolCallId: it.toolCallId, answer: answerOf(it.toolCallId) })));
  };

  return (
    <div className="ask-card">
      <div className="ask-head">
        <span className="ask-icon">?</span>
        <span className="ask-label">
          {items.length > 1
            ? `Agent needs your input (${items.length} questions)`
            : 'Agent needs your input'}
        </span>
      </div>

      {items.map((it, idx) => (
        <div className="ask-item" key={it.toolCallId}>
          {items.length > 1 && (
            <div className="ask-item-index">{idx + 1} / {items.length}</div>
          )}
          <AskQuestionBody
            input={it.input}
            selected={draft[it.toolCallId]?.selected ?? []}
            custom={draft[it.toolCallId]?.custom ?? ''}
            onToggle={(opt) => toggle(it.toolCallId, opt, it.input.allowMultiple === true)}
            onCustomChange={(v) => setCustom(it.toolCallId, v)}
          />
        </div>
      ))}

      <div className="ask-actions">
        <button
          type="button"
          className="btn btn-secondary ask-cancel"
          onClick={onCancelAll}
          title="Skip all questions; let the agent decide on its own"
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn ask-submit"
          disabled={!allAnswered}
          onClick={confirm}
          title={allAnswered ? 'Submit all answers' : 'Answer every question first'}
        >
          {items.length > 1 ? 'Confirm all' : 'Answer'}
        </button>
      </div>
    </div>
  );
}

/**
 * A single already-answered ask_user, shown as a read-only summary line.
 */
function AnsweredAsk({ answerText }: { answerText?: string }) {
  return (
    <div className={`ask-answered ${answerText === CANCELLED ? 'cancelled' : ''}`}>
      {answerText === CANCELLED
        ? '✕ You cancelled this question'
        : `✓ You answered: ${answerText}`}
    </div>
  );
}

interface SubagentData {
  subtaskId: string;
  title: string;
  description?: string;
  status: 'running' | 'done' | 'error';
  transcript?: string;
  tools?: { name: string; done: boolean }[];
  error?: string;
  /** Lightweight progress while running (no transcript is streamed). */
  toolCount?: number;
  lastTool?: string;
}

const SUBAGENT_LABELS: Record<string, string> = {
  read_file: 'Read file',
  write_file: 'Write file',
  edit_file: 'Edit file',
  list_dir: 'List dir',
  glob: 'Glob',
  grep: 'Grep',
  run_shell: 'Run shell',
  load_skill: 'Load skill',
};

/**
 * Renders the activity of a `task` subagent from a single coalesced
 * `data-subagent` snapshot.
 */
function SubagentCard({ data }: { data: SubagentData }) {
  const [open, setOpen] = useState(true);
  // Only the first and final snapshots carry the description; remember it so
  // intermediate progress frames do not blank the card.
  const descriptionRef = useRef<string | undefined>(undefined);
  if (data.description) descriptionRef.current = data.description;
  const description = data.description ?? descriptionRef.current;
  const running = data.status === 'running';
  const toolCalls = data.tools ?? [];
  const progress = running
    ? data.toolCount
      ? `working… ${data.toolCount} tools${data.lastTool ? ` · ${data.lastTool}` : ''}`
      : 'working…'
    : data.status === 'error'
      ? 'error'
      : 'done';

  return (
    <div className={`subagent-card ${running ? 'running' : ''}`}>
      <button className="tool-header" onClick={() => setOpen((o) => !o)}>
        <span className={`tool-dot ${running ? 'running' : data.status === 'error' ? 'err' : 'ok'}`} />
        <span className="tool-name">🤖 {data.title ?? 'Subagent'}</span>
        <span className="tool-arg">{progress}</span>
        <span className="tool-chevron">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="tool-body">
          {description && (
            <>
              <div className="tool-section-label">Task</div>
              <div className="subagent-desc">{description}</div>
            </>
          )}
          {running ? (
            <div className="subagent-desc">
              {data.lastTool
                ? `Running ${SUBAGENT_LABELS[data.lastTool] ?? data.lastTool}…`
                : 'Starting…'}
              {typeof data.toolCount === 'number' ? ` · ${data.toolCount} tools so far` : ''}
            </div>
          ) : (
            <>
              {toolCalls.length > 0 && (
                <>
                  <div className="tool-section-label">Tools used</div>
                  <div className="subagent-tools">
                    {toolCalls.map((t, i) => (
                      <span key={i} className="subagent-tool-chip">
                        {SUBAGENT_LABELS[t.name] ?? t.name}
                      </span>
                    ))}
                  </div>
                </>
              )}
              {data.transcript && (
                <>
                  <div className="tool-section-label">Output</div>
                  <pre>{data.transcript}</pre>
                </>
              )}
            </>
          )}
          {data.error && (
            <>
              <div className="tool-section-label">Error</div>
              <pre className="err-text">{data.error}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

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

function MessageView({
  message,
  onAskSubmit,
  onAskCancelAll,
  skipAnsweredIds,
}: {
  message: UIMessage;
  onAskSubmit: (answers: { toolCallId: string; answer: string }[]) => void;
  onAskCancelAll: (toolCallIds: string[]) => void;
  skipAnsweredIds?: Set<string>;
}) {
  const isUser = message.role === 'user';

  // useChat coalesces data parts with the same id into one part, so each
  // subtaskId appears once (carrying the latest full snapshot).
  const renderedSubagents = new Set<string>();

  // Pre-scan: collect unanswered ask_user parts in THIS message and group them
  // into a single form (rendered once, at the position of the first one).
  // Answered asks are rendered inline as read-only summary lines.
  type AskPart = {
    toolCallId: string;
    state: string;
    input?: AskUserInput;
    output?: unknown;
  };
  const unanswered: AskPart[] = [];
  const firstUnansweredKey: string | undefined = (() => {
    for (const p of message.parts) {
      if (p.type !== 'tool-ask_user') continue;
      const part = p as AskPart;
      if (part.state !== 'output-available' && part.state !== 'output-error') {
        return part.toolCallId;
      }
    }
    return undefined;
  })();
  for (const p of message.parts) {
    if (p.type !== 'tool-ask_user') continue;
    const part = p as AskPart;
    if (part.state !== 'output-available' && part.state !== 'output-error') {
      unanswered.push(part);
    }
  }

  return (
    <div className={`msg ${isUser ? 'msg-user' : 'msg-assistant'}`}>
      <div className="msg-role">{isUser ? 'You' : 'Agent'}</div>
      <div className="msg-content">
        {message.parts.map((part, i) => {
          if (part.type === 'data-subagent') {
            const d = (part as { data?: SubagentData }).data;
            if (!d || renderedSubagents.has(d.subtaskId)) return null;
            renderedSubagents.add(d.subtaskId);
            return <SubagentCard key={`sub-${d.subtaskId}`} data={d} />;
          }
          if (part.type === 'file') {
            return <AttachmentView key={i} part={part} />;
          }
          if (part.type === 'text') {
            return (
              <div key={i} className="text-part">
                {part.text}
              </div>
            );
          }
          if (part.type === 'reasoning') {
            return (
              <div key={i} className="reasoning-part">
                {part.text}
              </div>
            );
          }
          if (part.type === 'tool-ask_user') {
            const p = part as AskPart;
            const answered =
              p.state === 'output-available' || p.state === 'output-error';
            if (answered) {
              if (skipAnsweredIds?.has(p.toolCallId)) return null;
              const answerText =
                typeof p.output === 'string' ? p.output : undefined;
              return <AnsweredAsk key={p.toolCallId} answerText={answerText} />;
            }
            // Render the whole unanswered group once, at the first member.
            if (p.toolCallId !== firstUnansweredKey) return null;
            return (
              <AskUserForm
                key="ask-form"
                items={unanswered.map((u) => ({
                  toolCallId: u.toolCallId,
                  input: u.input ?? {},
                }))}
                onSubmit={onAskSubmit}
                onCancelAll={() => onAskCancelAll(unanswered.map((u) => u.toolCallId))}
              />
            );
          }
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
          return null;
        })}
      </div>
    </div>
  );
}

const USER_ID_KEY = 'agent_user_id';
const VALID_USER_ID = /^[a-zA-Z0-9_-]{1,64}$/;

function readInitialUserId(): string {
  // URL ?userId= wins, then localStorage, then empty (server default).
  if (typeof window === 'undefined') return '';
  const fromUrl = new URLSearchParams(window.location.search).get('userId');
  if (fromUrl && VALID_USER_ID.test(fromUrl)) return fromUrl;
  const stored = window.localStorage.getItem(USER_ID_KEY);
  if (stored && VALID_USER_ID.test(stored)) return stored;
  return '';
}

export default function Chat() {
  // Track ask_user toolCallIds we've already resumed for, so a completed
  // ask_user part doesn't re-trigger an automatic request forever.
  const handledAsks = useRef<Set<string>>(new Set());

  // Per-user isolation: the current userId is sent as `x-user-id`. Empty means
  // "let the server fall back to AGENT_DEFAULT_USER".
  const [userId, setUserId] = useState<string>('');
  const [userIdDraft, setUserIdDraft] = useState<string>('');
  useEffect(() => {
    const initial = readInitialUserId();
    setUserId(initial);
    setUserIdDraft(initial);
  }, []);

  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const loadedFor = useRef<string | null>(null);

  const { messages, sendMessage, status, stop, error, addToolOutput, setMessages, resumeStream } = useChat({
    transport: new DefaultChatTransport({
      api: '/api/chat',
      // Attach the current user id to every request (POST + any GET).
      headers: () => {
        const headers: Record<string, string> = {};
        if (userId) headers['x-user-id'] = userId;
        const sid = sessionIdRef.current;
        if (sid) headers['x-session-id'] = sid;
        return headers;
      },
      prepareReconnectToStreamRequest: ({ api, headers }) => {
        const sid = sessionIdRef.current;
        // resumeStream() is only called with a session id; keep the default otherwise.
        return sid ? { api: `/api/chat/${sid}/stream`, headers } : { api, headers };
      },
    }),
    // Resume the agent loop only when the last step's tool calls are ALL
    // resolved AND at least one of them is an `ask_user` we haven't resumed for
    // yet. Requiring completeness prevents sending a request that still has
    // unanswered ask_user calls (which throws AI_MissingToolResultsError).
    sendAutomaticallyWhen: (options) => {
      if (!lastAssistantMessageIsCompleteWithToolCalls(options)) return false;
      const ids = answeredAskIds(options.messages);
      if (ids.length === 0) return false;
      // If every answered ask was already resumed for, don't loop.
      const hasNew = ids.some((id) => !handledAsks.current.has(id));
      if (!hasNew) return false;
      for (const id of ids) handledAsks.current.add(id);
      return true;
    },
  });
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<FileUIPart[]>([]);
  const [attachError, setAttachError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    const { parts, error } = await filesToParts(files, attachments.length);
    setAttachments((prev) => [...prev, ...parts].slice(0, MAX_ATTACHMENTS));
    setAttachError(error ?? '');
  };
  const [workspace, setWorkspace] = useState<string>('');
  const [mcpStatus, setMcpStatus] = useState<
    { name: string; connected: boolean; toolCount: number; error?: string }[]
  >([]);
  const [skillCount, setSkillCount] = useState<number>(0);
  const [metaError, setMetaError] = useState<string>('');
  const [metaOpen, setMetaOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Follow new tokens only while the user is at the bottom; scrolling up to
  // read history must not be yanked back down by an incoming message.
  const stickToBottom = useRef(true);

  const refreshSessions = useCallback(async () => {
    const res = await fetch('/api/sessions', { headers: userId ? { 'x-user-id': userId } : {} });
    if (!res.ok) return;
    const data = await res.json();
    setSessions(Array.isArray(data.sessions) ? data.sessions : []);
  }, [userId]);

  // 历史里已回答的 ask_user 不应触发自动续跑，否则刷新会多发一轮请求。
  const markAnsweredAsks = useCallback((history: UIMessage[]) => {
    for (const m of history) {
      for (const p of m.parts) {
        if (p.type === 'tool-ask_user' && p.toolCallId) handledAsks.current.add(p.toolCallId);
      }
    }
  }, []);

  const openSession = useCallback(async (id: string) => {
    const res = await fetch(`/api/sessions/${id}`, { headers: userId ? { 'x-user-id': userId } : {} });
    if (!res.ok) return;
    const data = await res.json();
    const loaded: UIMessage[] = Array.isArray(data.session?.messages) ? data.session.messages : [];
    sessionIdRef.current = id;
    setSessionId(id);
    handledAsks.current.clear();
    markAnsweredAsks(loaded);
    stickToBottom.current = true;
    setMessages(loaded);
    // Resume silently: 204 means nothing is in flight and status returns to ready.
    try {
      await resumeStream();
    } catch {
      /* keep the saved messages */
    }
  }, [userId, setMessages, markAnsweredAsks, resumeStream]);

  const startNewSession = useCallback(() => {
    sessionIdRef.current = null;
    setSessionId(null);
    handledAsks.current.clear();
    stickToBottom.current = true;
    setMessages([]);
  }, [setMessages]);

  const ensureSessionId = useCallback(() => {
    if (!sessionIdRef.current) {
      sessionIdRef.current = crypto.randomUUID();
      setSessionId(sessionIdRef.current);
    }
    return sessionIdRef.current;
  }, []);

  const removeSession = useCallback(async (id: string) => {
    await fetch(`/api/sessions/${id}`, {
      method: 'DELETE',
      headers: userId ? { 'x-user-id': userId } : {},
    });
    await refreshSessions();
    if (sessionIdRef.current === id) startNewSession();
  }, [userId, refreshSessions, startNewSession]);

  const stopAndAbort = useCallback(() => {
    stop();
    const sid = sessionIdRef.current;
    if (sid) {
      void fetch(`/api/chat/${sid}/stream`, {
        method: 'DELETE',
        headers: userId ? { 'x-user-id': userId } : {},
      });
    }
  }, [stop, userId]);

  const handleAskSubmit = (answers: { toolCallId: string; answer: string }[]) => {
    // Submit ALL answers in one synchronous burst so every ask_user tool call
    // has a result before the auto-resend re-evaluates (avoids partial sends).
    for (const { toolCallId, answer } of answers) {
      addToolOutput({ tool: 'ask_user', toolCallId, output: answer });
    }
  };

  const handleAskCancelAll = (toolCallIds: string[]) => {
    // Cancel every question in the form with the sentinel result.
    for (const toolCallId of toolCallIds) {
      addToolOutput({ tool: 'ask_user', toolCallId, output: CANCELLED });
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/chat', { headers: userId ? { 'x-user-id': userId } : {}, signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        if (controller.signal.aborted) return;
        setWorkspace(d.workspaceRoot ?? '');
        setMcpStatus(Array.isArray(d.mcp) ? d.mcp : []);
        setSkillCount(Array.isArray(d.skills) ? d.skills.length : 0);
        setMetaError('');
      })
      .catch((e) => {
        if (!controller.signal.aborted) setMetaError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, [userId, mcpOpen]);

  // 用户变化时重置为空白，再恢复该用户最近更新的 Session 并接回活动流。
  useEffect(() => {
    const key = userId || 'default';
    if (loadedFor.current === key) return;
    loadedFor.current = key;
    sessionIdRef.current = null;
    setSessionId(null);
    setMessages([]);
    handledAsks.current.clear();
    let cancelled = false;
    void (async () => {
      const headers: Record<string, string> = userId ? { 'x-user-id': userId } : {};
      const res = await fetch('/api/sessions', { headers });
      if (!res.ok || cancelled) return;
      const data = await res.json();
      const list: SessionMeta[] = Array.isArray(data.sessions) ? data.sessions : [];
      if (cancelled) return;
      setSessions(list);
      if (!list[0]) return;
      const one = await fetch(`/api/sessions/${list[0].id}`, { headers });
      if (!one.ok || cancelled) return;
      const detail = await one.json();
      const loaded: UIMessage[] = Array.isArray(detail.session?.messages) ? detail.session.messages : [];
      sessionIdRef.current = list[0].id;
      setSessionId(list[0].id);
      markAnsweredAsks(loaded);
      stickToBottom.current = true;
      setMessages(loaded);
      // Reattach to an in-flight reply; 204 leaves status ready.
      try {
        await resumeStream();
      } catch {
        /* offline or no active stream: keep saved messages */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, setMessages, resumeStream, markAnsweredAsks]);

  useEffect(() => {
    if (status === 'ready') void refreshSessions();
  }, [status, refreshSessions]);

  // Switch user: persist, clear the conversation (messages belong to the old
  // user's context), and reset the resumed-ask bookkeeping.
  const applyUserId = (raw: string) => {
    const next = raw.trim();
    if (next && !VALID_USER_ID.test(next)) {
      window.alert('userId 只能包含字母、数字、下划线和短横线（1-64 位）');
      return;
    }
    window.localStorage.setItem(USER_ID_KEY, next);
    handledAsks.current.clear();
    setMessages([]);
    if (next !== userId) {
      setWorkspace('');
      setMcpStatus([]);
      setSkillCount(0);
      setMetaError('');
      setMcpOpen(false);
    }
    setUserId(next);
    setUserIdDraft(next);
  };

  const updateStickToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 5;
  };

  useEffect(() => {
    if (!stickToBottom.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const busy = status === 'submitted' || status === 'streaming';

  const suggestions = [
    'List the files in this workspace',
    'Create a hello.ts that prints "hi" and run it with node',
    'Search for the string "TODO" in all files',
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">◆</span> Vercel Agent
        </div>
        <div className="workspace" title={workspace}>
          {workspace ? `workspace: ${workspace}` : 'loading workspace…'}
        </div>
        <div className="session-bar">
          <select
            className="session-select"
            value={sessionId ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              if (id) void openSession(id);
            }}
            disabled={busy}
            title="切换会话"
          >
            <option value="">{sessions.length ? '（新对话）' : '（暂无会话）'}</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
          <button type="button" className="btn-secondary" onClick={startNewSession} disabled={busy}>
            新对话
          </button>
          {sessionId && (
            <button
              type="button"
              className="link-btn danger"
              onClick={() => {
                if (window.confirm('删除这个会话？此操作不可恢复。')) void removeSession(sessionId);
              }}
              disabled={busy}
            >
              删除
            </button>
          )}
        </div>
        <form
          className="user-switcher"
          onSubmit={(e) => {
            e.preventDefault();
            applyUserId(userIdDraft);
          }}
        >
          <label htmlFor="user-id-input">用户</label>
          <input
            id="user-id-input"
            value={userIdDraft}
            onChange={(e) => setUserIdDraft(e.target.value)}
            placeholder="default"
            spellCheck={false}
            autoComplete="off"
          />
          <button type="submit" className="btn-secondary" disabled={busy}>
            切换
          </button>
          <span className="user-current" title="当前 userId">
            {userId || 'default'}
          </span>
        </form>
      </header>

      <div className="mcp-bar">
        <button
          type="button"
          className="mcp-toggle"
          onClick={() => setMetaOpen((v) => !v)}
          title="当前用户的 MCP 服务与技能"
        >
          <span className="mcp-caret">{metaOpen ? '▾' : '▸'}</span>
          MCP{' '}
          <span className="mcp-plain">
            {mcpStatus.length === 0
              ? metaError
                ? `(加载失败: ${metaError})`
                : '(无)'
              : `${mcpStatus.filter((s) => s.connected).length}/${mcpStatus.length} 已连接`}
          </span>{' '}
          · 技能 <span className="mcp-plain">{skillCount}</span>
        </button>
        <button
          type="button"
          className="mcp-manage-btn"
          onClick={() => setMcpOpen(true)}
          title="管理 MCP 服务与授权"
        >
          ⚙ 管理
        </button>
        {metaOpen && (
          <div className="mcp-detail">
            {mcpStatus.length === 0 && (
              <div className="mcp-empty">
                {metaError ? `加载失败：${metaError}` : '当前用户没有 MCP 服务'}
              </div>
            )}
            {mcpStatus.map((s) => (
              <div key={s.name} className="mcp-item">
                <span className={`mcp-dot ${s.connected ? 'on' : 'off'}`} />
                <span className="mcp-name">{s.name}</span>
                <span className="mcp-meta">
                  {s.connected ? `${s.toolCount} tools` : s.error ?? '未连接'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="messages" ref={scrollRef} onScroll={updateStickToBottom}>
        {messages.length === 0 && (
          <div className="empty">
            <h1>What should the agent do?</h1>
            <p>
              The agent can read, edit, search and run shell commands inside a
              sandboxed workspace.
            </p>
            <div className="suggestions">
              {suggestions.map((s) => (
                <button
                  key={s}
                  className="suggestion"
                  onClick={() => {
                    ensureSessionId();
                    stickToBottom.current = true;
                    sendMessage({ text: s });
                  }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {(() => {
          // Answered ask summaries can appear again in re-sent messages. Dedupe
          // across messages so each answered ask shows once (in its first
          // message). Unanswered asks are grouped into a form and only exist in
          // the latest message, so they need no dedupe here.
          const firstSeen = new Set<string>();
          const skipByMessage = new Map<string, Set<string>>();
          for (const m of messages) {
            const skip = new Set<string>();
            for (const part of m.parts) {
              if (part.type !== 'tool-ask_user') continue;
              const p = part as { toolCallId?: string; state?: string };
              if (!p.toolCallId) continue;
              const isAnswered =
                p.state === 'output-available' || p.state === 'output-error';
              if (!isAnswered) continue;
              if (firstSeen.has(p.toolCallId)) skip.add(p.toolCallId);
              else firstSeen.add(p.toolCallId);
            }
            skipByMessage.set(m.id, skip);
          }
          return messages.map((m) => (
            <MessageView
              key={m.id}
              message={m}
              onAskSubmit={handleAskSubmit}
              onAskCancelAll={handleAskCancelAll}
              skipAnsweredIds={skipByMessage.get(m.id)}
            />
          ));
        })()}

        {busy && (
          <div className="thinking">
            <span className="spinner" /> Agent is working…
          </div>
        )}

        {error && <div className="error-banner">Error: {error.message}</div>}
      </div>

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
        {busy ? (
          <button type="button" className="btn stop" onClick={stopAndAbort}>
            Stop
          </button>
        ) : (
          <button type="submit" className="btn" disabled={!input.trim() && attachments.length === 0}>
            Send
          </button>
        )}
      </form>

      {mcpOpen && (
        <McpSettings
          key={userId}
          userId={userId}
          busy={busy}
          onClose={() => setMcpOpen(false)}
        />
      )}
    </div>
  );
}
