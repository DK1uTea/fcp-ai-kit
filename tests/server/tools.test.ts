import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../../src/server.js';

const samplePath = fileURLToPath(new URL('../../examples/sample.fcpxml', import.meta.url));
let client: Client;
let server: ReturnType<typeof createServer>;
let temporary: string;

beforeEach(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'fcp-mcp-'));
  server = createServer();
  client = new Client({ name: 'fcp-tests', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
});

afterEach(async () => {
  await client.close();
  await server.close();
  await rm(temporary, { recursive: true, force: true });
});

function call(name: string, args: Record<string, unknown> = {}) {
  return client.callTool({ name, arguments: args });
}

describe('FCP AI Kit MCP handlers', () => {
  it('advertises exactly 16 tools with object input schemas and required fields', async () => {
    const response = await client.listTools();
    expect(response.tools.map((tool) => tool.name).sort()).toEqual([
      'fcp_add_markers', 'fcp_add_subtitles', 'fcp_backup_manage', 'fcp_cut_and_trim',
      'fcp_detect_silence', 'fcp_doctor', 'fcp_extract_rough_cut', 'fcp_import_to_fcp',
      'fcp_insert_transitions', 'fcp_inspect_timeline', 'fcp_list_assets', 'fcp_live_action',
      'fcp_live_navigate', 'fcp_live_status', 'fcp_remove_silence', 'fcp_validate_fcpxml',
    ].sort());
    for (const tool of response.tools) {
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    }
    expect(response.tools.find((tool) => tool.name === 'fcp_detect_silence')?.inputSchema.properties).toHaveProperty('mediaPath');
    expect(response.tools.find((tool) => tool.name === 'fcp_live_navigate')?.inputSchema.required).toEqual(['action']);
  });

  it('inspects and validates the example and returns concise asset metadata', async () => {
    const info = await call('fcp_inspect_timeline', { path: samplePath, limit: 2 });
    expect(info.structuredContent).toMatchObject({
      version: '1.11', projects: [{ name: 'Interview Rough Cut', projectIndex: 0 }],
      timeline: { fps: 24, durationSec: 10, clipCount: 3, spine: [{ name: 'Interview' }, { type: 'gap' }] },
    });
    expect(JSON.stringify(info)).not.toContain('<fcpxml');
    expect((await call('fcp_validate_fcpxml', { path: samplePath })).structuredContent).toEqual({
      valid: true, errors: [], warnings: [],
    });
    expect((await call('fcp_list_assets', { path: samplePath })).structuredContent).toMatchObject({
      total: 2, assets: [
        { id: 'r2', path: expect.stringMatching(/Interview\.mov$/), hasVideo: true, hasAudio: true, existsOnDisk: false },
        { id: 'r3', durationSec: 8 },
      ],
    });
  });

  it('edits and diagnoses an XML draft and supports restoring through MCP', async () => {
    const path = join(temporary, 'Cut.fcpxml');
    await writeFile(path, await readFile(samplePath));
    const edit = await call('fcp_cut_and_trim', {
      path, inPlace: true, operations: [{ action: 'delete', clipIndices: [1] }],
    });
    expect(edit.structuredContent).toMatchObject({
      before: { clipCount: 3 }, after: { clipCount: 2, durationSec: 9 }, backupPath: expect.any(String),
    });
    const subtitles = await call('fcp_add_subtitles', {
      path, srtText: '1\n00:00:00,250 --> 00:00:01,250\nHello',
    });
    expect(subtitles.structuredContent).toMatchObject({ added: 1, outputPath: expect.stringMatching(/Cut\.edited\.fcpxml$/) });
    const snapshot = await call('fcp_backup_manage', { path, action: 'list' });
    const { backups } = snapshot.structuredContent as { backups: { id: string }[] };
    expect(backups).toHaveLength(1);
    const restored = await call('fcp_backup_manage', { path, action: 'restore', backupId: backups[0]?.id });
    expect(restored.structuredContent).toMatchObject({ restoredFrom: expect.any(String) });
    expect(await readFile(path, 'utf8')).toBe(await readFile(samplePath, 'utf8'));
  });

  it('rejects extra keys, invalid navigation, ambiguous subtitles, and bogus clip indices', async () => {
    for (const [name, args] of [
      ['fcp_doctor', { surprise: 1 }],
      ['fcp_live_navigate', { action: 'jump_to_timecode', timecode: '00:00:00:00', frames: 2 }],
      ['fcp_add_subtitles', { path: samplePath, srtPath: 'sub.srt', srtText: 'duplicate' }],
      ['fcp_detect_silence', { path: samplePath, clipIndex: 999 }],
    ] as const) {
      const response = await call(name, args);
      expect(response.isError).toBe(true);
    }
  });

  it('returns doctor diagnostics and a structured live fallback outside macOS', async () => {
    const response = await call('fcp_doctor');
    expect(response.structuredContent).toMatchObject({
      platform: process.platform,
      node: { ok: true, version: process.version },
      ffmpeg: { ok: expect.any(Boolean) },
      ffprobe: { ok: expect.any(Boolean) },
      agents: expect.arrayContaining([expect.objectContaining({ agent: 'codex' })]),
    });
    if (process.platform !== 'darwin') {
      for (const [name, args] of [
        ['fcp_live_status', {}], ['fcp_live_action', { action: 'undo' }],
        ['fcp_live_navigate', { action: 'prev_edit' }], ['fcp_import_to_fcp', { path: samplePath }],
      ] as const) {
        expect((await call(name, args)).structuredContent).toEqual({
          ok: false, error: 'macOS only: Final Cut Pro live control requires macOS',
        });
      }
    }
  }, 15_000);
});
