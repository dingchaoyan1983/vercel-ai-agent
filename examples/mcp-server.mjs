/**
 * Example MCP server exposing two simple tools over Streamable HTTP.
 *
 *   node examples/mcp-server.mjs
 *
 * Then enable the "demo" server in mcp.json (set "enabled": true) and restart
 * the dev server. The agent will gain two tools: demo__get_time and
 * demo__roll_dice.
 */
import { createServer } from 'node:http';
import { randomInt } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';

const PORT = Number(process.env.MCP_PORT ?? 3001);
const MCP_PATH = '/mcp';

function createMcpServer() {
  const server = new McpServer({ name: 'demo-tools', version: '1.0.0' });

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

  server.registerTool(
    'roll_dice',
    {
      title: 'Roll dice',
      description: 'Roll N six-sided dice and return the individual rolls and sum.',
      inputSchema: {
        count: z.number().int().min(1).max(20).default(1).describe('How many dice to roll'),
      },
    },
    async ({ count }) => {
      const rolls = Array.from({ length: count }, () => randomInt(1, 7));
      const sum = rolls.reduce((a, b) => a + b, 0);
      return {
        content: [
          { type: 'text', text: `rolls: [${rolls.join(', ')}], sum: ${sum}` },
        ],
      };
    },
  );

  return server;
}

const httpServer = createServer(async (req, res) => {
  if (!req.url?.startsWith(MCP_PATH)) {
    res.writeHead(404).end('Not found');
    return;
  }

  // Build a Web Request from the Node req and map the response back.
  const transport = new WebStandardStreamableHTTPServerTransport({
    // Stateless mode: a fresh transport per request is simplest for a demo.
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createMcpServer();
  await server.connect(transport);

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? Buffer.concat(chunks) : undefined;

  const url = `http://${req.headers.host}${req.url}`;
  const request = new Request(url, {
    method: req.method,
    headers: req.headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
  });

  try {
    const response = await transport.handleRequest(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) {
      const buf = Buffer.from(await response.arrayBuffer());
      res.end(buf);
    } else {
      res.end();
    }
  } catch (error) {
    console.error('[mcp-server] error:', error);
    res.writeHead(500).end('Internal error');
  }
});

httpServer.listen(PORT, () => {
  console.log(`MCP demo server listening at http://localhost:${PORT}${MCP_PATH}`);
});
