import { tool } from 'ai';
import { z } from 'zod';
import { loadSkills, materializeSkill } from '@/skills';

/**
 * `load_skill` lets the model fetch the full instructions of a skill by name.
 * The system prompt only lists skill names + descriptions; the body is loaded
 * on demand to keep the context small until a skill is actually needed. The
 * skill's bundled reference/script files are copied into the workspace and
 * listed, so the normal file tools can read them.
 */
export const loadSkillTool = tool({
  description:
    'Load the full instructions for a named skill. Use this when a task matches one of the available skills listed in the system prompt. Returns the skill body plus the paths of any bundled files it copied into the workspace.',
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

    const { root, files } = await materializeSkill(skill);
    const shown = files.slice(0, 200);
    const more = files.length - shown.length;
    const manifest = files.length
      ? `\n\nBundled files copied to \`${root}/\`:\n${shown
          .map((f) => `- \`${root}/${f}\``)
          .join('\n')}${more > 0 ? `\n- … ${more} more` : ''}`
      : '';

    return `# Skill: ${skill.name}\n\n${skill.content}${manifest}`;
  },
});
