import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { getContext } from '@/context/request-context';

export interface Skill {
  /** Unique skill name (from frontmatter, fallback to folder name). */
  name: string;
  /** Short description shown to the model in the system prompt. */
  description: string;
  /** Full SKILL.md body (instructions), loaded on demand. */
  content: string;
  /** Absolute path to the SKILL.md file. */
  filePath: string;
  /** Where this skill came from. */
  source: 'global' | 'user';
}

/**
 * Scan a single skills directory for `<name>/SKILL.md` files.
 * Missing directory → empty list.
 */
async function scanSkillsDir(
  dir: string,
  source: 'global' | 'user',
): Promise<Skill[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const skills: Skill[] = [];
  for (const entry of entries) {
    const filePath = path.join(dir, entry, 'SKILL.md');
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch {
      continue; // not a skill folder
    }

    const parsed = matter(raw);
    const data = parsed.data as { name?: unknown; description?: unknown };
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
      source,
    });
  }
  return skills;
}

/**
 * Load the effective skills for the current request: the GLOBAL skills merged
 * with the CURRENT USER's skills. When a user skill shares a name with a
 * global one, the user's version OVERRIDES the global one.
 */
export async function loadSkills(): Promise<Skill[]> {
  const ctx = getContext();
  const [globalSkills, userSkills] = await Promise.all([
    scanSkillsDir(ctx.globalSkillsDir, 'global'),
    scanSkillsDir(ctx.userSkillsDir, 'user'),
  ]);

  // Person overrides global by name.
  const byName = new Map<string, Skill>();
  for (const s of globalSkills) byName.set(s.name, s);
  for (const s of userSkills) byName.set(s.name, s);

  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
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
