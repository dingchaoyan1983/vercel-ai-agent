import { convertToModelMessages, ToolLoopAgent, stepCountIs } from 'ai';
import type { ToolSet } from 'ai';
import type { UIMessage } from 'ai';
import { config } from '@/config';
import { tools } from '@/tools';
import { mcpPool } from '@/mcp/manager';
import { getContext } from '@/context/request-context';
import { getModel } from './model';
import { systemPrompt } from './prompt';

/** Resolve the current request's MCP manager from the per-user pool. */
function currentMcpManager() {
  const ctx = getContext();
  return mcpPool.forUser(ctx.userId, {
    globalConfigPath: ctx.globalMcpConfigPath,
    userConfigPath: ctx.userMcpConfigPath,
    authDir: ctx.mcpAuthDir,
  });
}

/**
 * Merge built-in tools with tools discovered from the current user's MCP
 * servers. MCP failures are non-fatal: built-in tools still work.
 */
async function getAllTools(): Promise<ToolSet> {
  const mcpTools = await currentMcpManager().getTools();
  return { ...tools, ...mcpTools };
}

/**
 * Core agent, built with AI SDK's `ToolLoopAgent`.
 *
 * A new agent is constructed per request because both the system prompt
 * (MCP server status, skills index) and the tool set (MCP tools) are resolved
 * dynamically per turn. `ToolLoopAgent` is a thin, typed wrapper around the
 * streamText agent loop — its `stream()` returns the same `StreamTextResult`,
 * so streaming/data parts keep working unchanged.
 */
export async function runAgent(messages: UIMessage[], abortSignal?: AbortSignal) {
  const [modelMessages, allTools, mcpStatus] = await Promise.all([
    convertToModelMessages(messages),
    getAllTools(),
    currentMcpManager().getStatus(),
  ]);

  const agent = new ToolLoopAgent({
    id: 'vercel-agent',
    model: getModel(),
    instructions: await systemPrompt({ mcpStatus }),
    tools: allTools,
    // Agentic loop: keep going while the model keeps requesting tools.
    stopWhen: stepCountIs(config.maxSteps),
    // Slightly low temperature for more deterministic tool use.
    temperature: 0.2,
  });

  return agent.stream({ messages: modelMessages, abortSignal });
}
