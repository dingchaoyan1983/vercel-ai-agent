/**
 * Example MCP server over stdio, launched by the app itself.
 *
 * Add it to mcp.json (paths are relative to the process cwd, use absolute if unsure):
 *   "demo-stdio": { "type": "stdio", "command": "node", "args": ["examples/mcp-stdio-server.mjs"] }
 *
 * Do not write anything else to stdout: stdout carries the MCP protocol.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

const server = new McpServer({ name: 'demo-stdio', version: '1.0.0' });

server.registerTool(
  'get_time',
  {
    title: 'Get current time',
    description: 'Return the current server time in ISO 8601 format.',
    inputSchema: {},
  },
  async () => ({
    content: [{ type: 'text', text: new Date().toISOString() }],
  }),
);

await server.connect(new StdioServerTransport());
