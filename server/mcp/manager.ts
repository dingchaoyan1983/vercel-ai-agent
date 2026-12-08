import { createMCPClient } from '@ai-sdk/mcp';
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';
import type { ToolSet } from 'ai';
import type { McpServerConfig } from './types';
import { mergeMcpConfig } from './config-store';
import { isExpired, readToken, refreshToken } from './oauth';

export interface McpServerStatus {
  name: string;
  connected: boolean;
  toolCount: number;
  toolNames?: string[];
  error?: string;
}

interface Connection {
  client: Awaited<ReturnType<typeof createMCPClient>> | null;
  status: McpServerStatus;
  expiresAt?: number;
}

export interface McpManagerOptions {
  /** Global MCP config path. */
  globalConfigPath: string;
  /** Per-user MCP config path. */
  userConfigPath: string;
  /** Per-user OAuth token directory. */
  authDir: string;
}

/**
 * A per-user MCP manager. Connects to the user's effective MCP servers (global
 * merged with the user's own, person overriding global by server name),
 * collecting their tools once and keeping connections alive for the process.
 *
 * Each user has an independent instance (see McpManagerPool below), so:
 * - two users' same-named MCP servers are connected separately;
 * - OAuth tokens are read per user, so authorization is independent.
 *
 * Connections can be invalidated (`reload()`) after the config or a token
 * changes, so the next turn reconnects with fresh credentials.
 */
class McpManager {
  private connections: Connection[] | null = null;
  private inflight: Promise<Connection[]> | null = null;
  /** Bumped on every reload so a stale in-flight connect can be discarded. */
  private generation = 0;

  constructor(private readonly opts: McpManagerOptions) {}

  private async loadConfig(): Promise<Record<string, McpServerConfig>> {
    return mergeMcpConfig(this.opts.globalConfigPath, this.opts.userConfigPath);
  }

  /** Resolve the bearer header for an OAuth server, refreshing if needed. */
  private async authHeaderFor(
    name: string,
    server: McpServerConfig,
  ): Promise<{ header: Record<string, string> | null; error?: string; expiresAt?: number }> {
    if (!server.oauth) return { header: {} };

    let token = await readToken(this.opts.authDir, name, server);
    if (!token) {
      return {
        header: null,
        error: 'needs OAuth (not yet authorized for this user)',
      };
    }

    if (isExpired(token)) {
      const tokenUrl = token.token_endpoint;
      const refreshed = tokenUrl
        ? await refreshToken(this.opts.authDir, name, tokenUrl, token)
        : null;
      if (refreshed) {
        token = refreshed;
      } else {
        return {
          header: null,
          error: 'OAuth token expired (re-authorize in MCP settings)',
        };
      }
    }

    return { header: { Authorization: `Bearer ${token.access_token}` }, expiresAt: token.expires_at };
  }

  private async connectAll(): Promise<Connection[]> {
    const cfg = await this.loadConfig();
    const entries = Object.entries(cfg).filter(
      ([, server]) => server.enabled !== false,
    );

    return Promise.all(
      entries.map(async ([name, server]): Promise<Connection> => {
        const { header, error, expiresAt } = await this.authHeaderFor(name, server);
        if (!header) {
          return {
            client: null,
            status: { name, connected: false, toolCount: 0, error },
          };
        }

        try {
          const client = await createMCPClient({
            transport: server.type === 'stdio'
              ? new StdioMCPTransport({ command: server.command, args: server.args, env: server.env, cwd: server.cwd })
              : { type: server.type, url: server.url, headers: { ...server.headers, ...header } },
            clientName: 'vercel-agent',
          });
          const toolSet = await client.tools();
          const toolCount = Object.keys(toolSet).length;
          console.log(`[mcp] connected "${name}" (${toolCount} tools)`);
          return { client, expiresAt, status: { name, connected: true, toolCount, toolNames: Object.keys(toolSet) } };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.warn(`[mcp] failed to connect "${name}":`, message);
          return {
            client: null,
            status: { name, connected: false, toolCount: 0, error: message },
          };
        }
      }),
    );
  }

  private async ensure(): Promise<Connection[]> {
    if (this.connections?.some(({ expiresAt }) => expiresAt !== undefined && expiresAt <= Date.now())) {
      await this.close();
    }
    if (this.connections) return this.connections;
    if (this.inflight) return this.inflight;
    const gen = this.generation;
    this.inflight = this.connectAll().then(async (conns) => {
      if (gen !== this.generation) {
        await Promise.allSettled(conns.map(({ client }) => client?.close()));
        return this.ensure();
      }
      this.connections = conns;
      return conns;
    }).finally(() => {
      if (gen === this.generation) this.inflight = null;
    });
    return this.inflight;
  }

  /** Merged ToolSet from this user's connected MCP servers (`server__tool`). */
  async getTools(): Promise<ToolSet> {
    const conns = await this.ensure();
    const merged: ToolSet = {};
    for (const { client, status } of conns) {
      if (!status.connected || !client) continue;
      try {
        const toolSet = await client.tools();
        for (const [toolName, tool] of Object.entries(toolSet)) {
          merged[`${status.name}__${toolName}`] = tool;
        }
      } catch (error) {
        console.warn(`[mcp] failed to list tools for "${status.name}":`, error);
      }
    }
    return merged;
  }

  async getStatus(): Promise<McpServerStatus[]> {
    const conns = await this.ensure();
    return conns.map((c) => c.status);
  }

  async close(): Promise<void> {
    const conns = this.connections;
    this.connections = null;
    this.inflight = null;
    this.generation += 1;
    if (!conns) return;
    await Promise.all(
      conns.map(async ({ client, status }) => {
        if (!status.connected || !client) return;
        try {
          await client.close();
        } catch {
          /* ignore */
        }
      }),
    );
  }

  /** Drop current connections so the next turn reloads config + tokens. */
  async reload(): Promise<void> {
    await this.close();
  }
}

/**
 * Per-user pool of MCP managers, keyed by userId. Managers are created lazily
 * and reused across turns for the same user. A manager remembers its options,
 * so `forUser(userId)` alone can reach an existing user's manager (used to
 * invalidate it after config/token changes).
 */
class McpManagerPool {
  private managers = new Map<string, McpManager>();
  private options = new Map<string, McpManagerOptions>();

  forUser(userId: string, opts?: McpManagerOptions): McpManager {
    let m = this.managers.get(userId);
    if (!m) {
      if (!opts) {
        throw new Error(
          `No MCP manager for user "${userId}" and no options given.`,
        );
      }
      m = new McpManager(opts);
      this.managers.set(userId, m);
      this.options.set(userId, opts);
    }
    return m;
  }

  /** Invalidate a user's connections so they reconnect on next use. */
  async reloadUser(userId: string): Promise<void> {
    const m = this.managers.get(userId);
    if (m) await m.reload();
  }

  async closeUser(userId: string): Promise<void> {
    const m = this.managers.get(userId);
    if (!m) return;
    await m.close();
    this.managers.delete(userId);
    this.options.delete(userId);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.managers.values()].map((m) => m.close()));
    this.managers.clear();
    this.options.clear();
  }
}

export const mcpPool = new McpManagerPool();

/** The MCP manager for a request's user context. */
export function mcpManagerFor(ctx: {
  userId: string;
  globalMcpConfigPath: string;
  userMcpConfigPath: string;
  mcpAuthDir: string;
}) {
  return mcpPool.forUser(ctx.userId, {
    globalConfigPath: ctx.globalMcpConfigPath,
    userConfigPath: ctx.userMcpConfigPath,
    authDir: ctx.mcpAuthDir,
  });
}
