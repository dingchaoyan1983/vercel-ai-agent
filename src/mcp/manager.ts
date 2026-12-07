import fs from 'node:fs/promises';
import { createMCPClient } from '@ai-sdk/mcp';
import type { ToolSet } from 'ai';
import type { McpConfigFile, McpServerConfig } from './types';

export interface McpServerStatus {
  name: string;
  connected: boolean;
  toolCount: number;
  error?: string;
}

interface Connection {
  client: Awaited<ReturnType<typeof createMCPClient>>;
  status: McpServerStatus;
}

async function readConfigFile(path: string): Promise<Record<string, McpServerConfig>> {
  try {
    const raw = await fs.readFile(path, 'utf8');
    const parsed = JSON.parse(raw) as McpConfigFile;
    if (!parsed.mcpServers || typeof parsed.mcpServers !== 'object') return {};
    return parsed.mcpServers;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    console.warn(`[mcp] failed to read ${path}:`, error);
    return {};
  }
}

/**
 * Merge GLOBAL and USER MCP configs. A user server with the same name OVERRIDES
 * the global one entirely (server-level override, not field-level).
 */
export async function mergeMcpConfig(
  globalPath: string,
  userPath: string,
): Promise<Record<string, McpServerConfig>> {
  const [globalServers, userServers] = await Promise.all([
    readConfigFile(globalPath),
    readConfigFile(userPath),
  ]);
  return { ...globalServers, ...userServers };
}

/** Read a per-user OAuth token file for a server, if it exists. */
async function readOAuthToken(
  authDir: string,
  serverName: string,
): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(`${authDir}/${serverName}.json`, 'utf8');
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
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
 */
class McpManager {
  private connections: Connection[] | null = null;
  private inflight: Promise<Connection[]> | null = null;

  constructor(private readonly opts: McpManagerOptions) {}

  private async loadConfig(): Promise<Record<string, McpServerConfig>> {
    return mergeMcpConfig(this.opts.globalConfigPath, this.opts.userConfigPath);
  }

  private async connectAll(): Promise<Connection[]> {
    const cfg = await this.loadConfig();
    const entries = Object.entries(cfg).filter(
      ([, server]) => server.enabled !== false,
    );

    const connections = await Promise.all(
      entries.map(async ([name, server]): Promise<Connection> => {
        // OAuth placeholder: if the server requires OAuth but the user has no
        // token yet, skip it and report `needs OAuth` (does not block others).
        let authHeader: Record<string, string> = {};
        if (server.oauth) {
          const token = await readOAuthToken(this.opts.authDir, name);
          if (!token) {
            return {
              client: null as unknown as Connection['client'],
              status: {
                name,
                connected: false,
                toolCount: 0,
                error: 'needs OAuth (not yet authorized for this user)',
              },
            };
          }
          const accessToken = token.access_token;
          if (typeof accessToken === 'string') {
            authHeader = { Authorization: `Bearer ${accessToken}` };
          }
        }

        try {
          const client = await createMCPClient({
            transport: {
              type: server.type,
              url: server.url,
              headers: { ...server.headers, ...authHeader },
            },
            clientName: 'vercel-agent',
          });
          const toolSet = await client.tools();
          const toolCount = Object.keys(toolSet).length;
          console.log(`[mcp] connected "${name}" (${toolCount} tools)`);
          return {
            client,
            status: { name, connected: true, toolCount },
          };
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          console.warn(`[mcp] failed to connect "${name}":`, message);
          return {
            client: null as unknown as Connection['client'],
            status: { name, connected: false, toolCount: 0, error: message },
          };
        }
      }),
    );

    return connections;
  }

  private async ensure(): Promise<Connection[]> {
    if (this.connections) return this.connections;
    if (this.inflight) return this.inflight;
    this.inflight = this.connectAll().then((conns) => {
      this.connections = conns;
      this.inflight = null;
      return conns;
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
    if (!this.connections) return;
    await Promise.all(
      this.connections.map(async ({ client, status }) => {
        if (!status.connected || !client) return;
        try {
          await client.close();
        } catch {
          /* ignore */
        }
      }),
    );
    this.connections = null;
    this.inflight = null;
  }
}

/**
 * Per-user pool of MCP managers, keyed by userId. Managers are created lazily
 * and reused across turns for the same user.
 */
class McpManagerPool {
  private managers = new Map<string, McpManager>();

  forUser(userId: string, opts: McpManagerOptions): McpManager {
    let m = this.managers.get(userId);
    if (!m) {
      m = new McpManager(opts);
      this.managers.set(userId, m);
    }
    return m;
  }

  async closeUser(userId: string): Promise<void> {
    const m = this.managers.get(userId);
    if (!m) return;
    await m.close();
    this.managers.delete(userId);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.managers.values()].map((m) => m.close()));
    this.managers.clear();
  }
}

export const mcpPool = new McpManagerPool();

