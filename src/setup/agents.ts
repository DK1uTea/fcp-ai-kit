import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, mkdir, readFile, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parse, stringify } from 'smol-toml';
import type { TomlTable } from 'smol-toml';
import { atomicWrite, fileExists, findExecutable, MAC_PATH, missing, withFileLock } from '../fs.js';

// The standalone bundle embeds the repository skill and rules for setup without a checkout.
declare const __FCP_SKILL__: string;
declare const __FCP_RULES__: string;
declare const __FCP_PLUGIN__: string;

export const KIT = 'fcp-ai-kit';
export const agentNames = ['antigravity', 'claude-desktop', 'claude-code', 'codex', 'cursor'] as const;
export type Agent = typeof agentNames[number];
export const configFormats = ['json', 'toml', 'cli'] as const;
type ConfigFormat = typeof configFormats[number];

interface Context {
  home?: string;
  path?: string;
  macAppDirs?: string[];
  nodePath?: string;
}

interface McpEntry {
  command: string;
  args: string[];
  env: { PATH: string };
}

function layouts(home: string) {
  const plugin = join(home, '.gemini', 'config', 'plugins', KIT);
  return {
    antigravity: { config: join(plugin, 'mcp_config.json'), hints: [join(home, '.gemini', 'config')], apps: ['Antigravity.app'], bins: ['agy', 'antigravity'], plugin },
    'claude-desktop': { config: join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'), hints: [join(home, 'Library', 'Application Support', 'Claude')], apps: ['Claude.app'], bins: [] },
    'claude-code': { config: join(home, '.claude.json'), hints: [join(home, '.claude')], apps: [], bins: ['claude'], skill: join(home, '.claude', 'skills', 'fcp-rough-cut', 'SKILL.md') },
    codex: { config: join(home, '.codex', 'config.toml'), hints: [join(home, '.codex')], apps: ['Codex.app'], bins: ['codex'], skill: universalSkill(home) },
    cursor: { config: join(home, '.cursor', 'mcp.json'), hints: [join(home, '.cursor')], apps: ['Cursor.app'], bins: ['cursor'] },
  } satisfies Record<Agent, { config: string; hints: string[]; apps: string[]; bins: string[]; skill?: string; plugin?: string }>;
}

const universalSkill = (home: string) => join(home, '.agents', 'skills', 'fcp-rough-cut', 'SKILL.md');

async function exists(path: string) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function detectAgents(context: Context = {}): Promise<Agent[]> {
  const home = context.home ?? homedir();
  const appDirs = context.macAppDirs ?? ['/Applications', join(home, 'Applications')];
  const agents = layouts(home);
  const installed = await Promise.all(agentNames.map(async (agent) => {
    const { config, hints, apps, bins } = agents[agent];
    const probes = await Promise.all([
      ...[config, ...hints, ...appDirs.flatMap((directory) => apps.map((app) => join(directory, app)))].map(exists),
      ...bins.map((bin) => findExecutable(bin, context.path)),
    ]);
    return probes.some(Boolean) ? agent : undefined;
  }));
  return installed.filter((agent) => agent !== undefined);
}

export function parseAgentSelection(value: string): 'auto' | Agent[] {
  if (value === 'auto') return value;
  if (value === 'all') return [...agentNames];
  const requested = [...new Set(value.split(',').map((item) => item.trim()))];
  const selected = requested.map((name) => {
    const agent = agentNames.find((entry) => entry === name);
    if (!agent) throw new Error(`Unknown agent: ${name || '(empty)'}. Choose ${agentNames.join(', ')}, auto, or all.`);
    return agent;
  });
  return selected;
}

export async function stdioEntry(serverPath: string, nodePath = process.execPath): Promise<McpEntry> {
  const command = await realpath(resolve(nodePath));
  await access(command, constants.X_OK);
  return { command, args: [await realpath(resolve(serverPath))], env: { PATH: MAC_PATH } };
}

const jsonConfig = (entry: McpEntry) => ({ mcpServers: { [KIT]: entry } });
const toml = (table: TomlTable) => stringify(table, { numbersAsFloat: true, strictTemporal: true }).trimEnd() + '\n';
const tomlEntry = (entry: McpEntry): TomlTable => ({ command: entry.command, args: entry.args, env: entry.env });
const quote = (value: string) => "'" + value.replace(/'/g, "'\"'\"'") + "'";

export function printConfig(entry: McpEntry, format: ConfigFormat): string {
  switch (format) {
    case 'json': return JSON.stringify(jsonConfig(entry), null, 2) + '\n';
    case 'toml': return toml({ mcp_servers: { [KIT]: tomlEntry(entry) } });
    case 'cli': return `env PATH=${quote(entry.env.PATH)} ${quote(entry.command)} ${entry.args.map(quote).join(' ')}\n`;
  }
}

function record(input: unknown, label: string): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input) || input instanceof Date) {
    throw new Error(`${label} must be an object or table`);
  }
  return input as Record<string, unknown>;
}

function parseToml(text: string) {
  return parse(text, { integersAsBigInt: true, maxDepth: 100 }) as TomlTable;
}

function decodeConfig(text: string, agent: Agent) {
  const value = text.replace(/^\uFEFF/, '');
  return agent === 'codex' ? parseToml(value) : record(JSON.parse(value), 'Config');
}

function serverMap(config: Record<string, unknown>, agent: Agent, create: boolean) {
  const key = agent === 'codex' ? 'mcp_servers' : 'mcpServers';
  if (!Object.hasOwn(config, key)) {
    if (!create) return undefined;
    config[key] = {};
  }
  return record(config[key], key);
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

async function updateFile(path: string, rewrite: (old: string | undefined) => string | undefined, create: boolean) {
  if (create) await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  else if (!(await exists(path))) return;
  // Honor existing config symlinks and replace the target atomically.
  const target = await realpath(path).catch((error: unknown) => {
    if (missing(error)) return path;
    throw error;
  });
  return withFileLock(target, async () => {
    const before = await readOptional(target);
    const after = rewrite(before);
    if (after === undefined || before === after) return;
    let backupPath: string | undefined;
    if (before !== undefined) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      backupPath = `${target}.${stamp}-${randomUUID()}.bak`;
      await copyFile(target, backupPath, constants.COPYFILE_EXCL);
    }
    await atomicWrite(target, after);
    return backupPath;
  });
}

function updateConfig(path: string, agent: Agent, entry?: McpEntry) {
  return updateFile(path, (before) => {
    const config = before === undefined ? {} : decodeConfig(before, agent);
    const servers = serverMap(config, agent, entry !== undefined);
    if (!servers) return;
    if (entry) {
      const existing = servers[KIT];
      if (existing && typeof existing === 'object') {
        const previous = record(existing, KIT);
        const env = previous.env;
        if (Object.keys(previous).length === (agent === 'claude-code' ? 4 : 3) &&
            (agent !== 'claude-code' || previous.type === 'stdio') &&
            previous.command === entry.command && Array.isArray(previous.args) && previous.args.length === 1 &&
            previous.args[0] === entry.args[0] && env && typeof env === 'object' &&
            Object.keys(env).length === 1 && (env as Record<string, unknown>).PATH === MAC_PATH) return;
      }
      servers[KIT] = agent === 'claude-code' ? { type: 'stdio', ...entry } : entry;
    } else if (!Object.hasOwn(servers, KIT)) {
      return;
    } else {
      delete servers[KIT];
    }
    return agent === 'codex' ? toml(config as TomlTable) : JSON.stringify(config, null, 2) + '\n';
  }, entry !== undefined);
}

function pluginAssets(plugin: string) {
  return [
    [join(plugin, 'rules', 'AGENTS.md'), __FCP_RULES__],
    [join(plugin, 'skills', 'fcp-rough-cut', 'SKILL.md'), __FCP_SKILL__],
    [join(plugin, 'plugin.json'), __FCP_PLUGIN__],
  ] as const;
}

async function removeBundledFile(path: string, content: string, prune?: string) {
  // Leave a customized or unrelated file in place.
  if (await readOptional(path) !== content) return;
  await withFileLock(path, async () => {
    if (await readOptional(path) === content) await rm(path, { force: true });
  });
  if (prune) {
    for (let directory = dirname(path); directory !== prune; directory = dirname(directory)) {
      try {
        await rmdir(directory);
      } catch (error) {
        if (!missing(error) && !['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        break;
      }
    }
  }
}

async function removeEmptyPluginConfig(path: string) {
  if (!(await exists(path))) return;
  await withFileLock(path, async () => {
    const text = await readOptional(path);
    if (text === undefined) return;
    const config = decodeConfig(text, 'antigravity');
    const servers = serverMap(config, 'antigravity', false);
    if (servers && Object.keys(servers).length === 0 && Object.keys(config).length === 1) await rm(path, { force: true });
  });
}

export async function configureAgents(mode: 'setup' | 'uninstall', selection: string, serverPath: string, context: Context = {}) {
  const home = context.home ?? homedir();
  const agents = layouts(home);
  const parsed = parseAgentSelection(selection);
  const selected = parsed === 'auto' ? await detectAgents(context) : parsed;
  const entry = mode === 'setup' ? await stdioEntry(serverPath, context.nodePath) : undefined;
  const results = [];
  for (const agent of selected) {
    const layout = agents[agent];
    const { config } = layout;
    const backups: string[] = [];
    const skill = 'skill' in layout ? layout.skill : undefined;
    const plugin = 'plugin' in layout ? layout.plugin : undefined;
    try {
      const configBackup = await updateConfig(config, agent, entry);
      if (configBackup) backups.push(configBackup);
      const files = plugin ? pluginAssets(plugin) : skill ? [[skill, __FCP_SKILL__] as const] : [];
      if (entry) {
        for (const [path, content] of files) {
          const backup = await updateFile(path, () => content, true);
          if (backup) backups.push(backup);
        }
      } else {
        for (const [path, content] of files) await removeBundledFile(path, content, plugin ?? (skill && dirname(dirname(skill))));
        if (plugin) {
          if (configBackup) await removeEmptyPluginConfig(config);
          await rmdir(plugin).catch((error: unknown) => {
            if (!missing(error) && !['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
          });
        }
      }
      results.push({ agent, config, ok: true as const, backups });
    } catch (error) {
      results.push({ agent, config, ok: false as const, error: (error as Error).message, backups });
    }
  }

  let universal: string | undefined;
  if (selected.length === 0 && entry) {
    universal = universalSkill(home);
    await updateFile(universal, () => __FCP_SKILL__, true);
  } else if (mode === 'uninstall' && parsed === 'auto' && !selected.includes('codex')) {
    const path = universalSkill(home);
    await removeBundledFile(path, __FCP_SKILL__, dirname(dirname(path)));
  }

  return { results, universalSkill: universal, genericConfig: universal && entry ? printConfig(entry, 'json') : undefined };
}

export async function agentStatus(context: Context = {}) {
  const installed = new Set(await detectAgents(context));
  const agents = layouts(context.home ?? homedir());
  return Promise.all(agentNames.map(async (agent) => {
    const layout = agents[agent];
    const { config } = layout;
    const base = { agent, detected: installed.has(agent), config };
    try {
      const content = await readOptional(config);
      const servers = content === undefined ? undefined : serverMap(decodeConfig(content, agent), agent, false);
      if (!servers || !Object.hasOwn(servers, KIT)) return { ...base, configured: false };
      const entry = record(servers[KIT], KIT);
      const command = entry.command;
      const script = Array.isArray(entry.args) ? entry.args[0] : undefined;
      const env = entry.env === undefined ? undefined : record(entry.env, 'env');
      const manifestReady = !('plugin' in layout) || await fileExists(join(layout.plugin, 'plugin.json'));
      const ready = manifestReady && typeof command === 'string' && isAbsolute(command) && await fileExists(command) &&
        typeof script === 'string' && isAbsolute(script) && await fileExists(script) && env?.PATH === MAC_PATH;
      return { ...base, configured: true, ready };
    } catch (error) {
      return { ...base, configured: false, error: (error as Error).message };
    }
  }));
}
