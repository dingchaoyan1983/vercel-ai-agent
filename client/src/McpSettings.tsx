import { useCallback, useEffect, useState } from 'react';

/** Server entry as returned by GET /api/mcp. */
interface ServerEntry {
  name: string;
  scope: 'global' | 'user';
  config: {
    type: 'http' | 'sse' | 'stdio';
    url?: string;
    command?: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    headers?: Record<string, string>;
    enabled?: boolean;
    oauth?: {
      scopes?: string[];
      clientId?: string;
      clientSecret?: string;
      authorizationUrl?: string;
      tokenUrl?: string;
    };
  };
  overrides?: boolean;
  status: {
    name: string;
    connected: boolean;
    toolCount: number;
    toolNames?: string[];
    error?: string;
  } | null;
  oauth: { required: boolean; authorized: boolean; expiresAt: number | null };
}

interface McpSettingsProps {
  userId: string;
  busy: boolean;
  onClose: () => void;
}

const emptyForm = {
  existing: false,
  name: '',
  scope: 'user' as 'global' | 'user',
  type: 'http' as 'http' | 'sse' | 'stdio',
  url: '',
  headers: '',
  command: '',
  args: '',
  cwd: '',
  env: '',
  enabled: true,
  oauthEnabled: false,
  scopes: '',
  clientId: '',
  clientSecret: '',
  authorizationUrl: '',
  tokenUrl: '',
};

const authHeaders = (userId: string): Record<string, string> =>
  userId ? { 'x-user-id': userId } : {};

/** Non-empty trimmed lines of a textarea. */
function parseLines(raw: string): string[] {
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Parse "Key<sep>Value" lines into an object. */
function parseKeyValue(raw: string, sep: ':' | '='): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of parseLines(raw)) {
    const idx = line.indexOf(sep);
    if (idx === -1) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * MCP management panel: list / add / edit / delete servers, toggle enabled,
 * trigger OAuth authorization, and manage the stored token.
 */
export default function McpSettings({ userId, busy, onClose }: McpSettingsProps) {
  const [servers, setServers] = useState<ServerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<typeof emptyForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [tokenPreview, setTokenPreview] = useState<
    Record<string, { exists: boolean; preview?: string; expiresAt?: number | null }>
  >({});

  const refresh = useCallback(async (reconnect = false) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/mcp', {
        method: reconnect ? 'POST' : 'GET',
        headers: authHeaders(userId),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { servers: ServerEntry[] };
      setServers(data.servers);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const startAdd = () =>
    setEditing({ ...emptyForm });

  const startEdit = (s: ServerEntry) => {
    const o = s.config.oauth;
    setEditing({
      existing: true,
      name: s.name,
      scope: s.scope,
      type: s.config.type,
      url: s.config.url ?? '',
      headers: s.config.headers
        ? Object.entries(s.config.headers)
            .map(([k, v]) => `${k}: ${v}`)
            .join('\n')
        : '',
      command: s.config.command ?? '',
      args: s.config.args?.join('\n') ?? '',
      cwd: s.config.cwd ?? '',
      env: s.config.env
        ? Object.entries(s.config.env)
            .map(([k, v]) => `${k}=${v}`)
            .join('\n')
        : '',
      enabled: s.config.enabled !== false,
      oauthEnabled: Boolean(o),
      scopes: o?.scopes?.join(' ') ?? '',
      clientId: o?.clientId ?? '',
      clientSecret: o?.clientSecret ?? '',
      authorizationUrl: o?.authorizationUrl ?? '',
      tokenUrl: o?.tokenUrl ?? '',
    });
  };

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    setError('');
    try {
      const config: ServerEntry['config'] = {
        type: editing.type,
        enabled: editing.enabled,
      };
      if (editing.type === 'stdio') {
        config.command = editing.command.trim();
        const args = parseLines(editing.args);
        if (args.length) config.args = args;
        if (editing.cwd.trim()) config.cwd = editing.cwd.trim();
        const env = parseKeyValue(editing.env, '=');
        if (env) config.env = env;
      } else {
        config.url = editing.url.trim();
        const headers = parseKeyValue(editing.headers, ':');
        if (headers) config.headers = headers;
        if (editing.oauthEnabled) {
          config.oauth = {
            scopes: editing.scopes.trim()
              ? editing.scopes.trim().split(/\s+/)
              : undefined,
            clientId: editing.clientId.trim() || undefined,
            clientSecret: editing.clientSecret.trim() || undefined,
            authorizationUrl: editing.authorizationUrl.trim() || undefined,
            tokenUrl: editing.tokenUrl.trim() || undefined,
          };
        }
      }
      const res = await fetch('/api/mcp', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders(userId) },
        body: JSON.stringify({
          name: editing.name.trim(),
          scope: editing.scope,
          editing: editing.existing,
          config,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setEditing(null);
      setNotice('已保存');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (s: ServerEntry) => {
    setError('');
    try {
      const res = await fetch('/api/mcp', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders(userId) },
        body: JSON.stringify({
          name: s.name,
          scope: s.scope,
          enabled: s.config.enabled === false,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const remove = async (s: ServerEntry) => {
    if (!window.confirm(`删除 MCP 服务 "${s.name}"（${s.scope}）？`)) return;
    setError('');
    try {
      const res = await fetch('/api/mcp', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...authHeaders(userId) },
        body: JSON.stringify({ name: s.name, scope: s.scope }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // Redirect the whole window so the OAuth provider lands back on our callback.
  const authorize = async (s: ServerEntry) => {
    setError('');
    try {
      const res = await fetch('/api/mcp/oauth/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders(userId) },
        body: JSON.stringify({ name: s.name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      const target = new URL(data.authorizationUrl);
      if (!['https:', 'http:'].includes(target.protocol)) throw new Error('Invalid OAuth URL.');
      window.location.assign(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const fetchToken = async (s: ServerEntry) => {
    const qs = new URLSearchParams({ name: s.name });
    if (userId) qs.set('userId', userId);
    const res = await fetch(`/api/mcp/oauth/token?${qs.toString()}`, {
      headers: authHeaders(userId),
    });
    const data = await res.json();
    setTokenPreview((prev) => ({ ...prev, [s.name]: data }));
  };

  const clearToken = async (s: ServerEntry) => {
    const qs = new URLSearchParams({ name: s.name });
    if (userId) qs.set('userId', userId);
    await fetch(`/api/mcp/oauth/token?${qs.toString()}`, {
      method: 'DELETE',
      headers: authHeaders(userId),
    });
    setTokenPreview((prev) => ({ ...prev, [s.name]: { exists: false } }));
    await refresh();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-header">
          <h2>MCP 管理 · {userId || 'default'}</h2>
          <button className="modal-close" onClick={onClose} title="关闭">
            ✕
          </button>
        </header>

        {error && <div className="modal-error">{error}</div>}
        {notice && <div className="modal-notice">{notice}</div>}

        {editing ? (
          <form
            className="mcp-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <label>
              名称
              <input
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="e.g. github"
                required
                disabled={editing.existing}
              />
            </label>
            <label>
              作用域
              <select
                value={editing.scope}
                disabled={editing.existing}
                onChange={(e) =>
                  setEditing({
                    ...editing,
                    scope: e.target.value as 'global' | 'user',
                  })
                }
              >
                <option value="user">个人 (user)</option>
                <option value="global">全局 (global)</option>
              </select>
            </label>
            <label>
              传输类型
              <select
                value={editing.type}
                onChange={(e) =>
                  setEditing({
                    ...editing,
                    type: e.target.value as 'http' | 'sse' | 'stdio',
                  })
                }
              >
                <option value="http">http</option>
                <option value="sse">sse</option>
                <option value="stdio">stdio（本地进程）</option>
              </select>
            </label>
            {editing.type === 'stdio' ? (
              <>
                <label>
                  命令
                  <input
                    value={editing.command}
                    onChange={(e) => setEditing({ ...editing, command: e.target.value })}
                    placeholder="npx"
                    required
                  />
                </label>
                <label>
                  参数（每行一个）
                  <textarea
                    value={editing.args}
                    onChange={(e) => setEditing({ ...editing, args: e.target.value })}
                    rows={2}
                    placeholder={'-y\n@modelcontextprotocol/server-filesystem'}
                  />
                </label>
                <label>
                  工作目录（可选）
                  <input
                    value={editing.cwd}
                    onChange={(e) => setEditing({ ...editing, cwd: e.target.value })}
                  />
                </label>
                <label>
                  环境变量（每行 KEY=VALUE）
                  <textarea
                    value={editing.env}
                    onChange={(e) => setEditing({ ...editing, env: e.target.value })}
                    rows={2}
                    placeholder="API_KEY=abc"
                  />
                </label>
              </>
            ) : (
              <>
                <label>
                  URL
                  <input
                    value={editing.url}
                    onChange={(e) => setEditing({ ...editing, url: e.target.value })}
                    placeholder="https://example.com/mcp"
                    required
                  />
                </label>
                <label>
                  额外 Headers（每行 Key: Value）
                  <textarea
                    value={editing.headers}
                    onChange={(e) =>
                      setEditing({ ...editing, headers: e.target.value })
                    }
                    rows={2}
                    placeholder="X-Api-Key: abc"
                  />
                </label>
              </>
            )}
            <label className="mcp-check">
              <input
                type="checkbox"
                checked={editing.enabled}
                onChange={(e) =>
                  setEditing({ ...editing, enabled: e.target.checked })
                }
              />
              启用
            </label>
            {editing.type !== 'stdio' && (
              <label className="mcp-check">
                <input
                  type="checkbox"
                  checked={editing.oauthEnabled}
                  onChange={(e) =>
                    setEditing({ ...editing, oauthEnabled: e.target.checked })
                  }
                />
                需要 OAuth 授权
              </label>
            )}

            {editing.type !== 'stdio' && editing.oauthEnabled && (
              <fieldset className="mcp-oauth-fields">
                <legend>OAuth（留空则自动发现 + 动态注册）</legend>
                <label>
                  Scopes（空格分隔）
                  <input
                    value={editing.scopes}
                    onChange={(e) =>
                      setEditing({ ...editing, scopes: e.target.value })
                    }
                    placeholder="read:user"
                  />
                </label>
                <label>
                  Client ID（可选）
                  <input
                    value={editing.clientId}
                    onChange={(e) =>
                      setEditing({ ...editing, clientId: e.target.value })
                    }
                  />
                </label>
                <label>
                  Client Secret（可选）
                  <input
                    type="password"
                    value={editing.clientSecret}
                    onChange={(e) =>
                      setEditing({ ...editing, clientSecret: e.target.value })
                    }
                  />
                </label>
                <label>
                  Authorization URL（可选）
                  <input
                    value={editing.authorizationUrl}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        authorizationUrl: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  Token URL（可选）
                  <input
                    value={editing.tokenUrl}
                    onChange={(e) =>
                      setEditing({ ...editing, tokenUrl: e.target.value })
                    }
                  />
                </label>
              </fieldset>
            )}

            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditing(null)}
                disabled={saving}
              >
                取消
              </button>
              <button type="submit" className="btn-primary" disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="mcp-list">
              {loading && <div className="mcp-empty">加载中…</div>}
              {!loading && servers.length === 0 && (
                <div className="mcp-empty">还没有 MCP 服务</div>
              )}
              {servers.map((s) => {
                const disabled = s.config.enabled === false;
                const tok = tokenPreview[s.name];
                return (
                  <div key={`${s.scope}:${s.name}`} className="mcp-row">
                    <div className="mcp-row-main">
                      <span
                        className={`mcp-dot ${
                          s.status?.connected ? 'on' : disabled ? 'idle' : 'off'
                        }`}
                      />
                      <span className="mcp-name">{s.name}</span>
                      <span className="mcp-badge">{s.scope}</span>
                      <span className="mcp-badge">{s.config.type}</span>
                      {s.overrides && (
                        <span className="mcp-badge overrides">{s.scope === 'global' ? '已被覆盖' : '覆盖全局'}</span>
                      )}
                      {s.oauth.required && (
                        <span
                          className={`mcp-badge ${
                            s.oauth.authorized ? 'ok' : 'warn'
                          }`}
                        >
                          {s.oauth.authorized ? '已授权' : '需授权'}
                        </span>
                      )}
                      <span className="mcp-meta">
                        {disabled
                          ? '已停用'
                          : s.status?.connected
                            ? `${s.status.toolCount} tools`
                            : s.status?.error ?? '未连接'}
                      </span>
                    </div>
                    <div className="mcp-row-actions">
                      {s.oauth.required && !disabled && !(s.scope === 'global' && s.overrides) && (
                        <>
                          <button
                            className="link-btn"
                            onClick={() => authorize(s)}
                            disabled={busy}
                          >
                            {s.oauth.authorized ? '重新授权' : '授权'}
                          </button>
                          <button
                            className="link-btn"
                            onClick={() => void fetchToken(s)}
                          >
                            查看 token
                          </button>
                        </>
                      )}
                      <button
                        className="link-btn"
                        onClick={() => void toggleEnabled(s)}
                      >
                        {disabled ? '启用' : '停用'}
                      </button>
                      <button className="link-btn" onClick={() => startEdit(s)}>
                        编辑
                      </button>
                      <button
                        className="link-btn danger"
                        onClick={() => void remove(s)}
                      >
                        删除
                      </button>
                    </div>
                    {!!s.status?.toolNames?.length && (
                      <details className="mcp-meta">
                        <summary>工具列表</summary>
                        <ul>{s.status.toolNames.map((name) => <li key={name}>{name}</li>)}</ul>
                      </details>
                    )}
                    {tok && (
                      <div className="mcp-token">
                        {tok.exists ? (
                          <>
                            <span>已保存凭据</span>
                            {tok.expiresAt && (
                              <span>
                                {' '}
                                过期: {new Date(tok.expiresAt).toLocaleString()}
                              </span>
                            )}
                            <button
                              className="link-btn danger"
                              onClick={() => void clearToken(s)}
                            >
                              清除
                            </button>
                          </>
                        ) : (
                          <span>无 token</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-secondary" disabled={loading || busy} onClick={() => void refresh(true)}>
                重连并检查
              </button>
              <button type="button" className="btn-primary" onClick={startAdd}>
                + 新增 MCP 服务
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
