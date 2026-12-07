import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { extensions } from '@/config';

export interface Skill {
  /** Unique skill name (from frontmatter, fallback to folder name). */
  name: string;
  /** Short description shown to the model in the system prompt. */
  description: string;
  /** Full SKILL.md body (instructions), loaded on demand. */
  content: string;
  /** Absolute path to the SKILL.md file. */
  filePath: string;
}

/**
 * Scan the skills directory for `<name>/SKILL.md` files and parse them.
 * Each SKILL.md uses YAML frontmatter:
 *
 *   ---
 *   name: my-skill
 *   description: When to use this skill
 *   ---
 *   Full instructions here...
 */
export async function loadSkills(): Promise<Skill[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(extensions.skillsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const skills: Skill[] = [];

  for (const entry of entries) {
    const filePath = path.join(extensions.skillsDir, entry, 'SKILL.md');
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch {
      continue; // not a skill folder
    }

    const parsed = matter(raw);
    const data = parsed.data as {
      name?: unknown;
      description?: unknown;
    };
    const name =
      typeof data.name === 'string' && data.name.trim()
        ? data.name.trim()
        : entry;
    const description =
      typeof data.description === 'string' ? data.description.trim() : '';

    skills.push({
      name,
      description,
      content: parsed.content.trim(),
      filePath,
    });
  }

  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Render a compact skills index for the system prompt.
 */
export function renderSkillsIndex(skills: Skill[]): string {
  if (skills.length === 0) return '';
  const lines = skills.map(
    (s) => `- ${s.name}${s.description ? `: ${s.description}` : ''}`,
  );
  return lines.join('\n');
}
