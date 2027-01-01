import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAC_PATH } from '../../src/fs.js';
import { agentStatus, configureAgents, detectAgents, parseAgentSelection, printConfig, stdioEntry } from '../../src/setup/agents.js';

let home: string;
let server: string;
let context: { home: string; path: string; macAppDirs: string[] };
const initialServers = { mcpServers: { existing: { command: '/usr/bin/other', args: ['--flag'] } }, unrelated: { enabled: true } };

async function put(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function json(path: string) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function backups(path: string) {
  return (await readdir(dirname(path))).filter((name) => name.endsWith('.bak')).sort();
}

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "fcp setup's ")));
  server = join(home, 'server.mjs');
  await writeFile(server, '// test bundle');
  context = { home, macAppDirs: [join(home, 'Applications')], path: '' };
});
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('agent detection and config rendering', () => {
  it('detects client apps and existing config footprints', async () => {
    await mkdir(join(home, 'Applications', 'Claude.app'), { recursive: true });
    await put(join(home, '.codex', 'config.toml'), 'model = "test"\n');
    expect(await detectAgents(context)).toEqual(['claude-desktop', 'codex']);
    expect(parseAgentSelection('codex, cursor,codex')).toEqual(['codex', 'cursor']);
    expect(() => parseAgentSelection('not-a-client')).toThrow(/Unknown agent/);
  });

  it('prints resolved JSON, TOML, and safely quoted CLI for custom stdio clients', async () => {
    const entry = await stdioEntry(server);
    expect(entry.command).toBe(resolve(entry.command));
    expect(entry.args).toEqual([server]);
    expect(JSON.parse(printConfig(entry, 'json')).mcpServers['fcp-ai-kit']).toEqual(entry);
    expect(parse(printConfig(entry, 'toml'))).toEqual({ mcp_servers: { 'fcp-ai-kit': entry } });
    expect(printConfig(entry, 'cli')).toMatch(/^env PATH='\/opt\/homebrew\/bin:/);
    expect(printConfig(entry, 'cli')).toContain("'s ");
    expect(printConfig(entry, 'cli')).toContain("'\"'\"'");
  });

  it('installs a universal skill and prints a config when no client is detected', async () => {
    const outcome = await configureAgents('setup', 'auto', server, context);
    expect(outcome.results).toEqual([]);
    const skill = await readFile(join(home, '.agents', 'skills', 'fcp-rough-cut', 'SKILL.md'), 'utf8');
    expect(skill).toMatch(/name: fcp-rough-cut/);
    expect(skill).toContain('fcp_animate_clips');
    expect(skill).toContain('fcp_set_speed');
    expect(skill).toContain('fcp_add_broll');
    expect(outcome.genericConfig).toContain('mcpServers');
    await configureAgents('uninstall', 'all', server, context);
    await expect(readFile(join(home, '.agents', 'skills', 'fcp-rough-cut', 'SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('backed up client configuration', () => {
  it.each([
    ['claude-desktop', ['Library', 'Application Support', 'Claude', 'claude_desktop_config.json']],
    ['claude-code', ['.claude.json']],
    ['cursor', ['.cursor', 'mcp.json']],
  ] as const)('merges %s JSON, makes backups, and removes only the managed server', async (agent, parts) => {
    const path = join(home, ...parts);
    const old = JSON.stringify(initialServers) + '\n';
    await put(path, old);
    const outcome = await configureAgents('setup', agent, server, context);
    expect(outcome.results[0]).toMatchObject({ ok: true, config: path, backups: [expect.stringMatching(/\.bak$/)] });
    const after = await json(path);
    expect(after).toMatchObject(initialServers);
    expect(after.mcpServers['fcp-ai-kit']).toMatchObject({ args: [server], env: { PATH: MAC_PATH } });
    const backupName = (await backups(path))[0] ?? '';
    expect(await readFile(join(dirname(path), backupName), 'utf8')).toBe(old);
    await configureAgents('setup', agent, server, context);
    expect(await backups(path)).toHaveLength(1);
    if (agent === 'claude-code') {
      expect(after.mcpServers['fcp-ai-kit'].type).toBe('stdio');
      expect(await readFile(join(home, '.claude', 'skills', 'fcp-rough-cut', 'SKILL.md'), 'utf8')).toContain('fcp_inspect_timeline');
    }
    const status = (await agentStatus(context)).find((entry) => entry.agent === agent);
    expect(status).toMatchObject({ configured: true, ready: true });
    await configureAgents('uninstall', agent, server, context);
    expect(await json(path)).toEqual(initialServers);
    expect(await backups(path)).toHaveLength(2);
  });

  it('installs Antigravity manifest, rules, skill, and config, keeping unrelated plugin files', async () => {
    const plugin = join(home, '.gemini', 'config', 'plugins', 'fcp-ai-kit');
    const path = join(plugin, 'mcp_config.json');
    await put(path, JSON.stringify(initialServers));
    await writeFile(join(plugin, 'custom.txt'), 'keep');
    const result = await configureAgents('setup', 'antigravity', server, context);
    expect(result.results[0]).toMatchObject({ ok: true });
    expect(await json(join(plugin, 'plugin.json'))).toMatchObject({
      name: 'fcp-ai-kit', version: '1.1.0', repository: 'https://github.com/DK1uTea/fcp-ai-kit',
    });
    expect(await readFile(join(plugin, 'skills', 'fcp-rough-cut', 'SKILL.md'), 'utf8')).toContain('rough-cut');
    expect(await readFile(join(plugin, 'rules', 'AGENTS.md'), 'utf8')).toContain('FCPXML first');
    expect(await readFile(join(plugin, 'rules', 'AGENTS.md'), 'utf8')).toContain('fcp_add_broll');
    expect(await json(path)).toMatchObject(initialServers);
    expect((await json(path)).mcpServers['fcp-ai-kit'].args).toEqual([server]);
    await configureAgents('uninstall', 'antigravity', server, context);
    expect(await json(path)).toEqual(initialServers);
    await expect(readFile(join(plugin, 'plugin.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(plugin, 'custom.txt'), 'utf8')).toBe('keep');
  });

  it('replaces and removes only Codex kit tables while preserving keys, server settings, and TOML types', async () => {
    const path = join(home, '.codex', 'config.toml');
    const original = `model = "agent"
some_float = 1.0
large_integer = 9007199254740993
when = 2025-02-03T04:05:06Z
[features]
shell_snapshot = true
[projects."/tmp/other"]
trust_level = "trusted"
[mcp_servers."other.tool"]
command = "other"
args = ["--flag"]
[mcp_servers."other.tool".env]
KEEP = "yes"
[mcp_servers."fcp-ai-kit"]
command = "stale"
[mcp_servers."fcp-ai-kit".env]
OLD = "delete"
`;
    await put(path, original);
    const expected = parse(original, { integersAsBigInt: true });
    const outcome = await configureAgents('setup', 'codex', server, context);
    expect(outcome.results[0]?.ok).toBe(true);
    const after = await readFile(path, 'utf8');
    expect(after).toContain('[mcp_servers.fcp-ai-kit.env]');
    const entry = await stdioEntry(server);
    expect(parse(after, { integersAsBigInt: true })).toEqual({
      ...expected, mcp_servers: { ...expected.mcp_servers as object, 'fcp-ai-kit': entry },
    });
    expect(await readFile(join(dirname(path), (await backups(path))[0] ?? ''), 'utf8')).toBe(original);
    const skill = join(home, '.agents', 'skills', 'fcp-rough-cut', 'SKILL.md');
    await writeFile(skill, 'my custom skill');
    await configureAgents('uninstall', 'codex', server, context);
    expect(parse(await readFile(path, 'utf8'), { integersAsBigInt: true })).toEqual({
      ...expected, mcp_servers: { 'other.tool': { command: 'other', args: ['--flag'], env: { KEEP: 'yes' } } },
    });
    expect(await readFile(skill, 'utf8')).toBe('my custom skill');
    expect(await backups(path)).toHaveLength(2);
  });

  it('leaves malformed configs intact and continues configuring valid clients', async () => {
    const path = join(home, '.claude.json');
    const invalid = '{"mcpServers":';
    await put(path, invalid);
    const result = await configureAgents('setup', 'claude-code,cursor', server, context);
    expect(result.results.map(({ ok }) => ok)).toEqual([false, true]);
    expect(await readFile(path, 'utf8')).toBe(invalid);
    expect(await backups(path)).toHaveLength(0);
    expect(await json(join(home, '.cursor', 'mcp.json'))).toHaveProperty('mcpServers.fcp-ai-kit');
  });
});
