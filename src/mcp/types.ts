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
  /**
   * OAuth configuration. When present, the server requires per-user OAuth.
   * Tokens are stored per user at `users/<id>/mcp-auth/<server>.json`, so the
   * same-named MCP server is authorized independently for each user.
   *
   * NOTE: this is a placeholder hook. The actual authorization-code flow
   * (redirect, callback, token exchange) is not implemented yet — when a token
   * is missing the server is reported as `needs OAuth` and skipped.
   */
  oauth?: {
    /** OAuth scopes to request. */
    scopes?: string[];
    /** Optional pre-registered client id. */
    clientId?: string;
    /** Optional authorization server URL override. */
    authorizationUrl?: string;
    /** Optional token endpoint URL override. */
    tokenUrl?: string;
  };
}

export interface McpConfigFile {
  mcpServers: Record<string, McpServerConfig>;
}
