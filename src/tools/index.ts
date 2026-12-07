import {
  readFileTool,
  writeFileTool,
  editFileTool,
  listDirTool,
} from './fs';
import { globTool, grepTool } from './search';
import { shellTool } from './shell';
import { loadSkillTool } from './skills';
import { askUserTool } from './ask-user';
import { taskTool } from './task';

/**
 * Tools that perform actual work. Both the parent agent and subagents get
 * these.
 */
const baseTools = {
  read_file: readFileTool,
  write_file: writeFileTool,
  edit_file: editFileTool,
  list_dir: listDirTool,
  glob: globTool,
  grep: grepTool,
  run_shell: shellTool,
  load_skill: loadSkillTool,
};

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
