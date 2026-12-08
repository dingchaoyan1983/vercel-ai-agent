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
export type McpServerConfig = McpRemoteServerConfig | McpStdioServerConfig;

export interface McpStdioServerConfig {
  type: 'stdio';
  /** Executable to spawn (e.g. npx, node, uvx). */
  command: string;
  args?: string[];
  /** Extra environment variables for the child process (merged with a safe default set). */
  env?: Record<string, string>;
  cwd?: string;
  /** Whether this server is enabled. Defaults to true. */
  enabled?: boolean;
  /** Remote-only fields, absent for stdio. */
  url?: never;
  headers?: never;
  oauth?: never;
}

export interface McpRemoteServerConfig {
  /** Transport type. */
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
   * The authorization flow uses OAuth 2.1 with PKCE and dynamic client
   * registration (RFC 7591). All fields are optional and can be discovered
   * from the server's protected-resource / authorization-server metadata.
   */
  oauth?: {
    /** OAuth scopes to request. */
    scopes?: string[];
    /** Optional pre-registered client id (otherwise dynamic registration). */
    clientId?: string;
    /** Optional client secret for pre-registered confidential clients. */
    clientSecret?: string;
    /** Authorization server URL override (issuer). */
    authorizationUrl?: string;
    /** Token endpoint URL override. */
    tokenUrl?: string;
  };
}

export interface McpConfigFile {
  mcpServers: Record<string, McpServerConfig>;
}

/** Which config file a server entry lives in. */
export type McpScope = 'global' | 'user';

/** A server entry plus its provenance, as surfaced by the management API. */
export interface McpServerEntry {
  name: string;
  scope: McpScope;
  config: McpServerConfig;
  /** True when a user entry shadows a global one of the same name. */
  overrides?: boolean;
}

/** A stored per-user OAuth token bundle. */
export interface McpOAuthToken {
  access_token: string;
  binding: string;
  token_endpoint?: string;
  resource?: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  /** Epoch ms when the access token expires. */
  expires_at?: number;
  /** The client used to obtain this token. */
  client_id?: string;
  client_secret?: string;
}

/** OAuth authorization-server metadata (subset of RFC 8414). */
export interface OAuthServerMetadata {
  issuer?: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
}
