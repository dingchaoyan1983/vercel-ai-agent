/**
 * Shape of the `mcp.json` configuration file.
 *
 * Example:
 * {
 *   "mcpServers": {
 *     "demo": {
 *       "type": "http",
 *       "url": "http://localhost:3001/mcp",
 *       "enabled": true
 *     }
 *   }
 * }
 */
export interface McpServerConfig {
  /** Transport type. Only remote transports are supported here. */
  type: 'http' | 'sse';
  /** Full URL of the MCP endpoint (e.g. http://localhost:3001/mcp). */
  url: string;
  /** Optional extra headers (e.g. Authorization). */
  headers?: Record<string, string>;
  /** Whether this server is enabled. Defaults to true. */
  enabled?: boolean;
}

export interface McpConfigFile {
  mcpServers: Record<string, McpServerConfig>;
}
