import { tool } from 'ai';
import { z } from 'zod';
import { loadSkills } from '@/skills';

/**
 * `load_skill` lets the model fetch the full instructions of a skill by name.
 * The system prompt only lists skill names + descriptions; the body is loaded
 * on demand to keep the context small until a skill is actually needed.
 */
export const loadSkillTool = tool({
  description:
    'Load the full instructions for a named skill. Use this when a task matches one of the available skills listed in the system prompt. Returns the skill body.',
  inputSchema: z.object({
    name: z.string().describe('The skill name to load.'),
  }),
  execute: async ({ name }) => {
    const skills = await loadSkills();
    const skill = skills.find((s) => s.name === name);
    if (!skill) {
      const available = skills.map((s) => s.name).join(', ') || '(none)';
      return `Skill "${name}" not found. Available skills: ${available}`;
    }
    return `# Skill: ${skill.name}\n\n${skill.content}`;
  },
});
