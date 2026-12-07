import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  McpConfigFile,
  McpScope,
  McpServerConfig,
  McpServerEntry,
} from './types';

/**
 * Persisted CRUD for `mcp.json` files (global + per user).
 *
 * Reads are tolerant (missing file → empty), writes are atomic-ish (write a
 * temp file then rename) so a crash mid-write can't corrupt the config.
 */

async function readFile(pathname: string): Promise<McpConfigFile> {
  try {
    const raw = await fs.readFile(pathname, 'utf8');
    const parsed = JSON.parse(raw) as Partial<McpConfigFile>;
    if (!parsed.mcpServers || typeof parsed.mcpServers !== 'object') {
      return { mcpServers: {} };
    }
    return { mcpServers: parsed.mcpServers };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { mcpServers: {} };
    }
    throw error;
  }
}

async function writeFile(pathname: string, data: McpConfigFile): Promise<void> {
  await fs.mkdir(path.dirname(pathname), { recursive: true });
  const tmp = `${pathname}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, pathname);
}

export interface ConfigPaths {
  globalConfigPath: string;
  userConfigPath: string;
}

/**
 * Merge GLOBAL and USER MCP configs. A user server with the same name OVERRIDES
 * the global one entirely (server-level override, not field-level).
 */
export async function mergeMcpConfig(
  globalPath: string,
  userPath: string,
): Promise<Record<string, McpServerConfig>> {
  const [globalServers, userServers] = await Promise.all([
    readFile(globalPath),
    readFile(userPath),
  ]);
  return { ...globalServers.mcpServers, ...userServers.mcpServers };
}

/** Read raw servers from a scope. */
export async function readScope(
  paths: ConfigPaths,
  scope: McpScope,
): Promise<Record<string, McpServerConfig>> {
  const file = await readFile(
    scope === 'global' ? paths.globalConfigPath : paths.userConfigPath,
  );
  return file.mcpServers;
}

/**
 * List every server the user can see, tagging global vs. user entries and
 * marking user entries that shadow a global one of the same name.
 */
export async function listServers(
  paths: ConfigPaths,
): Promise<McpServerEntry[]> {
  const [globalServers, userServers] = await Promise.all([
    readScope(paths, 'global'),
    readScope(paths, 'user'),
  ]);

  const entries: McpServerEntry[] = [];
  for (const [name, config] of Object.entries(globalServers)) {
    entries.push({
      name,
      scope: 'global',
      config,
      overrides: name in userServers,
    });
  }
  for (const [name, config] of Object.entries(userServers)) {
    entries.push({ name, scope: 'user', config, overrides: name in globalServers });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

/** Write a single server entry into the given scope (upsert). */
export async function upsertServer(
  paths: ConfigPaths,
  scope: McpScope,
  name: string,
  config: McpServerConfig,
): Promise<void> {
  const pathname =
    scope === 'global' ? paths.globalConfigPath : paths.userConfigPath;
  const file = await readFile(pathname);
  file.mcpServers[name] = config;
  await writeFile(pathname, file);
}

/** Remove a server entry from the given scope. Returns whether it existed. */
export async function deleteServer(
  paths: ConfigPaths,
  scope: McpScope,
  name: string,
): Promise<boolean> {
  const pathname =
    scope === 'global' ? paths.globalConfigPath : paths.userConfigPath;
  const file = await readFile(pathname);
  if (!(name in file.mcpServers)) return false;
  delete file.mcpServers[name];
  await writeFile(pathname, file);
  return true;
}

/** Toggle a server's `enabled` flag in the given scope. */
export async function setEnabled(
  paths: ConfigPaths,
  scope: McpScope,
  name: string,
  enabled: boolean,
): Promise<boolean> {
  const pathname =
    scope === 'global' ? paths.globalConfigPath : paths.userConfigPath;
  const file = await readFile(pathname);
  const existing = file.mcpServers[name];
  if (!existing) return false;
  existing.enabled = enabled;
  await writeFile(pathname, file);
  return true;
}
