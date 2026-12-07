'use client';

import { useEffect, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport, type UIMessage } from 'ai';
import type { AgentTools } from '@/tools';

/**
 * Auto-resume the agent loop ONLY when the user has just answered a client-side
 * `ask_user` tool. We must NOT resume for server-side tools (they already ran in
 * the same turn), and we must NOT resume again for an ask_user that was already
 * handled (otherwise the request re-sends endlessly).
 *
 * `handled` is the set of toolCallIds we've already acted on; the caller updates
 * it when returning true.
 */
function findPendingAskAnswer(
  messages: UIMessage[],
  handled: Set<string>,
): string | undefined {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return undefined;
  for (const p of last.parts) {
    if (p.type !== 'tool-ask_user') continue;
    const part = p as { toolCallId?: string; state?: string };
    const id = part.toolCallId;
    if (!id || handled.has(id)) continue;
    if (part.state === 'output-available' || part.state === 'output-error') {
      return id;
    }
  }
  return undefined;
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
        <span className="tool-name">{TOOL_LABELS[toolName] ?? toolName}</span>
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
 * Interactive card for the `ask_user` client-side tool.
 * Renders the question, optional option buttons, and a free-text answer box.
 * On submit it calls `onAnswer` which wires into `addToolOutput`.
 */
function AskUserCard({
  input,
  answered,
  answerText,
  onAnswer,
  onCancel,
}: {
  input: AskUserInput;
  answered: boolean;
  answerText?: string;
  onAnswer: (answer: string) => void;
  onCancel: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState('');

  const options = Array.isArray(input.options) ? input.options : [];
  const allowMultiple = input.allowMultiple === true;

  const submit = () => {
    const parts: string[] = [];
    if (selected.length > 0) parts.push(selected.join(', '));
    if (custom.trim()) parts.push(custom.trim());
    const answer = parts.join(' | ') || custom.trim();
    if (answer) onAnswer(answer);
  };

  const toggle = (opt: string) => {
    if (allowMultiple) {
      setSelected((prev) =>
        prev.includes(opt) ? prev.filter((o) => o !== opt) : [...prev, opt],
      );
    } else {
      setSelected([opt]);
    }
  };

  return (
    <div className="ask-card">
      <div className="ask-head">
        <span className="ask-icon">?</span>
        <span className="ask-label">Agent needs your input</span>
      </div>
      {input.context && <div className="ask-context">{input.context}</div>}
      <div className="ask-question">{input.question ?? 'Your input is required.'}</div>

      {answered ? (
        <div className={`ask-answered ${answerText === CANCELLED ? 'cancelled' : ''}`}>
          {answerText === CANCELLED ? '✕ You cancelled this question' : `✓ You answered: ${answerText}`}
        </div>
      ) : (
        <>
          {options.length > 0 && (
            <div className="ask-options">
              {options.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  className={`ask-option ${selected.includes(opt) ? 'selected' : ''}`}
                  onClick={() => toggle(opt)}
                >
                  {opt}
                </button>
              ))}
            </div>
          )}
          <div className="ask-custom">
            <input
              type="text"
              placeholder={
                options.length > 0 ? 'Or type a custom answer…' : 'Type your answer…'
              }
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <button
              type="button"
              className="btn btn-secondary ask-cancel"
              onClick={onCancel}
              title="Skip this question; let the agent decide on its own"
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn ask-submit"
              disabled={selected.length === 0 && !custom.trim()}
              onClick={submit}
            >
              Answer
            </button>
          </div>
        </>
      )}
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
  const running = data.status === 'running';
  const toolCalls = data.tools ?? [];

  return (
    <div className={`subagent-card ${running ? 'running' : ''}`}>
      <button className="tool-header" onClick={() => setOpen((o) => !o)}>
        <span className={`tool-dot ${running ? 'running' : data.status === 'error' ? 'err' : 'ok'}`} />
        <span className="tool-name">🤖 {data.title ?? 'Subagent'}</span>
        <span className="tool-arg">
          {running ? 'working…' : data.status === 'error' ? 'error' : 'done'}
        </span>
        <span className="tool-chevron">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="tool-body">
          {data.description && (
            <>
              <div className="tool-section-label">Task</div>
              <div className="subagent-desc">{data.description}</div>
            </>
          )}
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

function MessageView({
  message,
  onAskAnswer,
  onAskCancel,
  skipAskIds,
}: {
  message: UIMessage;
  onAskAnswer: (toolCallId: string, answer: string) => void;
  onAskCancel: (toolCallId: string) => void;
  skipAskIds?: Set<string>;
}) {
  const isUser = message.role === 'user';

  // useChat coalesces data parts with the same id into one part, so each
  // subtaskId appears once (carrying the latest full snapshot).
  const renderedSubagents = new Set<string>();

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
            const p = part as {
              toolCallId: string;
              state: string;
              input?: AskUserInput;
              output?: unknown;
            };
            // Skip re-sent copies of an ask_user that earlier messages rendered.
            if (skipAskIds?.has(p.toolCallId)) return null;
            const answered =
              p.state === 'output-available' || p.state === 'output-error';
            const answerText =
              typeof p.output === 'string' ? p.output : undefined;
            return (
              <AskUserCard
                key={p.toolCallId}
                input={p.input ?? {}}
                answered={answered}
                answerText={answerText}
                onAnswer={(answer) => onAskAnswer(p.toolCallId, answer)}
                onCancel={() => onAskCancel(p.toolCallId)}
              />
            );
          }
          if (part.type.startsWith('tool-')) {
            const toolName = part.type.slice('tool-'.length);
            // The `task` tool's activity is rendered by SubagentCard via its
            // data-subagent parts; skip the raw tool card to avoid a duplicate
            // React key (both share the same toolCallId).
            if (toolName === 'task') return null;
            const p = part as {
              state: string;
              input?: unknown;
              output?: unknown;
              errorText?: string;
            };
            return (
              <ToolCard
                key={`tool-${(part as { toolCallId?: string }).toolCallId ?? i}`}
                toolName={toolName}
                state={p.state ?? 'input-available'}
                input={p.input}
                output={p.output}
                errorText={p.errorText}
              />
            );
          }
          return null;
        })}
      </div>
    </div>
  );
}

export default function Chat() {
  // Track ask_user toolCallIds we've already resumed for, so a completed
  // ask_user part doesn't re-trigger an automatic request forever.
  const handledAsks = useRef<Set<string>>(new Set());

  const { messages, sendMessage, status, stop, error, addToolOutput } = useChat({
    transport: new DefaultChatTransport({ api: '/api/chat' }),
    // Resume the agent loop only once, right after the user answers an
    // `ask_user` question. Ask answers we've already resumed for are ignored.
    sendAutomaticallyWhen: ({ messages }) => {
      const pendingId = findPendingAskAnswer(messages, handledAsks.current);
      if (!pendingId) return false;
      handledAsks.current.add(pendingId);
      return true;
    },
  });
  const [input, setInput] = useState('');
  const [workspace, setWorkspace] = useState<string>('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const handleAskAnswer = (toolCallId: string, answer: string) => {
    addToolOutput({
      tool: 'ask_user',
      toolCallId,
      output: answer,
    });
  };

  const handleAskCancel = (toolCallId: string) => {
    // Write the cancel sentinel as the tool result; the prompt tells the model
    // to proceed on its own judgment (or stop) when it sees this.
    addToolOutput({
      tool: 'ask_user',
      toolCallId,
      output: CANCELLED,
    });
  };

  useEffect(() => {
    fetch('/api/chat')
      .then((r) => r.json())
      .then((d) => setWorkspace(d.workspaceRoot ?? ''))
      .catch(() => {});
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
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
      </header>

      <div className="messages" ref={scrollRef}>
        {messages.length === 0 && (
          <div className="empty">
            <h1>What should the agent do?</h1>
            <p>
              The agent can read, edit, search and run shell commands inside a
              sandboxed workspace.
            </p>
            <div className="suggestions">
              {suggestions.map((s) => (
                <button key={s} className="suggestion" onClick={() => sendMessage({ text: s })}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {(() => {
          // Ask-cards can appear in multiple assistant messages (the original
          // call plus re-sent messages that carry the history). Compute, ahead
          // of rendering, which toolCallIds each message should SKIP so that
          // each ask_user renders exactly once (in its first message). This is
          // pure (no mutation during render).
          const firstSeen = new Set<string>();
          const skipByMessage = new Map<string, Set<string>>();
          for (const m of messages) {
            const skip = new Set<string>();
            for (const part of m.parts) {
              if (part.type !== 'tool-ask_user') continue;
              const id = (part as { toolCallId?: string }).toolCallId;
              if (!id) continue;
              if (firstSeen.has(id)) skip.add(id);
              else firstSeen.add(id);
            }
            skipByMessage.set(m.id, skip);
          }
          return messages.map((m) => (
            <MessageView
              key={m.id}
              message={m}
              onAskAnswer={handleAskAnswer}
              onAskCancel={handleAskCancel}
              skipAskIds={skipByMessage.get(m.id)}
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
          if (input.trim() && !busy) {
            sendMessage({ text: input });
            setInput('');
          }
        }}
      >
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
        />
        {busy ? (
          <button type="button" className="btn stop" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="submit" className="btn" disabled={!input.trim()}>
            Send
          </button>
        )}
      </form>
    </div>
  );
}
