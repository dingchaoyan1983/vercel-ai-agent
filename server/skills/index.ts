import fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { getContext } from '@/context/request-context';
import { workspaceRoot } from '@/lib/sandbox';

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

export interface MaterializedSkill {
  /** Workspace-relative copy root, e.g. `.skills/demo`. */
  root: string;
  /** POSIX paths relative to `root`. */
  files: string[];
}

const copying = new Map<string, Promise<MaterializedSkill>>();

async function copyTree(src: string, dest: string, rel = ''): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(src, { withFileTypes: true })) {
    if (entry.name === 'agents') continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await fs.mkdir(to, { recursive: true });
      files.push(...(await copyTree(from, to, relPath)));
    } else if (entry.isFile()) {
      await fs.copyFile(from, to);
      files.push(relPath);
    }
  }
  return files;
}

/**
 * Copy a skill's bundled reference/script files into the workspace so normal
 * file tools can read them. Repeated loads overwrite the copy; the folder name
 * comes from disk (not frontmatter) so a hostile `name` cannot escape.
 */
export function materializeSkill(skill: Skill): Promise<MaterializedSkill> {
  const folder = path.basename(path.dirname(skill.filePath));
  const dest = path.join(workspaceRoot(), '.skills', folder);
  const run = (copying.get(dest) ?? Promise.resolve())
    .catch(() => undefined)
    .then(async () => {
      await fs.rm(dest, { recursive: true, force: true });
      await fs.mkdir(dest, { recursive: true });
      return {
        root: `.skills/${folder}`,
        files: await copyTree(path.dirname(skill.filePath), dest),
      };
    });
  copying.set(dest, run);
  return run.finally(() => {
    if (copying.get(dest) === run) copying.delete(dest);
  });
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
