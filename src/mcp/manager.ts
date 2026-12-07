import fs from 'node:fs/promises';
import { createMCPClient } from '@ai-sdk/mcp';
import type { ToolSet } from 'ai';
import { extensions } from '@/config';
import type { McpConfigFile } from './types';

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

/**
 * A singleton manager that connects to all MCP servers declared in mcp.json,
 * collects their tools once, and keeps the connections alive for the process.
 *
 * Connections are established lazily on first tool resolution and reused for
 * every agent turn. Failures in one server do not block the others.
 */
class McpManager {
  private connections: Connection[] | null = null;
  private inflight: Promise<Connection[]> | null = null;

  private async loadConfig(): Promise<McpConfigFile> {
    try {
      const raw = await fs.readFile(extensions.mcpConfigPath, 'utf8');
      const parsed = JSON.parse(raw) as McpConfigFile;
      if (!parsed.mcpServers || typeof parsed.mcpServers !== 'object') {
        return { mcpServers: {} };
      }
      return parsed;
    } catch (error) {
      // Missing file is fine — no MCP servers configured.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { mcpServers: {} };
      }
      console.warn('[mcp] failed to read mcp.json:', error);
      return { mcpServers: {} };
    }
  }

  private async connectAll(): Promise<Connection[]> {
    const cfg = await this.loadConfig();
    const entries = Object.entries(cfg.mcpServers).filter(
      ([, server]) => server.enabled !== false,
    );

    const connections = await Promise.all(
      entries.map(async ([name, server]): Promise<Connection> => {
        try {
          const client = await createMCPClient({
            transport: {
              type: server.type,
              url: server.url,
              headers: server.headers,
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
            // Placeholder cast; this connection failed so its tools are unused.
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

  /**
   * Returns a merged ToolSet from all connected MCP servers.
   * Tool names are namespaced as `server__tool` to avoid collisions.
   */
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

export const mcpManager = new McpManager();
