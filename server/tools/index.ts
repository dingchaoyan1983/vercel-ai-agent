import { baseTools } from './base';
import { askUserTool } from './ask-user';
import { taskTool } from './task';

/**
 * The full set of built-in tools handed to the parent agent. MCP tools are
 * merged in at runtime.
 */
export const tools = {
  ...baseTools,
  ask_user: askUserTool,
  task: taskTool,
};

export type AgentTools = typeof tools;
