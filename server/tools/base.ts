import {
  readFileTool,
  writeFileTool,
  editFileTool,
  listDirTool,
} from './fs';
import { globTool, grepTool } from './search';
import { shellTool } from './shell';
import { loadSkillTool } from './skills';

/**
 * Tools that perform actual work. Both the parent agent and subagents get
 * these. Kept in their own module (not in tools/index.ts) so `task.ts` can use
 * them without a circular import.
 */
export const baseTools = {
  read_file: readFileTool,
  write_file: writeFileTool,
  edit_file: editFileTool,
  list_dir: listDirTool,
  glob: globTool,
  grep: grepTool,
  run_shell: shellTool,
  load_skill: loadSkillTool,
};
