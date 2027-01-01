import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as macos from '../../src/macos/applescript.js';
import * as silence from '../../src/media/silence.js';
import { createServer } from '../../src/server.js';

const samplePath = fileURLToPath(new URL('../../examples/sample.fcpxml', import.meta.url));
let client: Client;
let server: ReturnType<typeof createServer>;
let temporary: string;

beforeEach(async () => {
  temporary = await realpath(await mkdtemp(join(tmpdir(), 'fcp-mcp-')));
  server = createServer();
  client = new Client({ name: 'fcp-tests', version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  await client.connect(clientSide);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await client.close();
  await server.close();
  await rm(temporary, { recursive: true, force: true });
});

function call(name: string, args: Record<string, unknown> = {}) {
  return client.callTool({ name, arguments: args });
}

describe('FCP AI Kit MCP handlers', () => {
  it('advertises v1.1.0 and exactly 19 tools with object input schemas and required fields', async () => {
    const response = await client.listTools();
    expect(client.getServerVersion()).toMatchObject({ name: 'fcp-ai-kit', version: '1.1.0' });
    expect(response.tools.map((tool) => tool.name).sort()).toEqual([
      'fcp_add_broll', 'fcp_add_markers', 'fcp_add_subtitles', 'fcp_animate_clips', 'fcp_backup_manage', 'fcp_cut_and_trim',
      'fcp_detect_silence', 'fcp_doctor', 'fcp_extract_rough_cut', 'fcp_import_to_fcp',
      'fcp_insert_transitions', 'fcp_inspect_timeline', 'fcp_list_assets', 'fcp_live_action',
      'fcp_live_navigate', 'fcp_live_status', 'fcp_remove_silence', 'fcp_set_speed', 'fcp_validate_fcpxml',
    ].sort());
    for (const tool of response.tools) {
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    }
    expect(response.tools.find((tool) => tool.name === 'fcp_detect_silence')?.inputSchema.properties).toHaveProperty('mediaPath');
    expect(response.tools.find((tool) => tool.name === 'fcp_live_navigate')?.inputSchema.required).toEqual(['action']);
  });

  it('runs the three v1.1 edit handlers and inspects and validates their combined output', async () => {
    const path = join(temporary, 'Motion.fcpxml');
    await writeFile(path, await readFile(samplePath));
    const retimed = await call('fcp_set_speed', { path, clipIndices: [0], rate: 2 });
    const outputPath = join(temporary, 'Motion.edited.fcpxml');
    expect(retimed.structuredContent).toMatchObject({ outputPath, changed: 1, durationSec: 7.5 });
    const animated = await call('fcp_animate_clips', { path: outputPath, allClips: true, preset: 'zoom_in', inPlace: true });
    expect(animated.structuredContent).toMatchObject({ outputPath, changed: 2, backupPath: expect.any(String) });
    const overlays = await call('fcp_add_broll', {
      path: outputPath, inPlace: true, placements: [{ assetRef: 'r3', timelineStartSec: 0.5, durationSec: 1, fadeSec: 0.25 }],
    });
    expect(overlays.structuredContent).toMatchObject({ outputPath, added: 1, addedAssets: 0, backupPath: expect.any(String) });
    expect((await call('fcp_inspect_timeline', { path: outputPath })).structuredContent).toMatchObject({
      timeline: { spine: [{ transform: true, animated: true, retimed: true, broll: 1 }, { type: 'gap' }, { animated: true }] },
    });
    expect((await call('fcp_validate_fcpxml', { path: outputPath })).structuredContent).toEqual({
      valid: true, errors: [], warnings: [],
    });
    expect(await readFile(path, 'utf8')).toBe(await readFile(samplePath, 'utf8'));
  });

  it('runs markers, transitions, rough cut, and silence handlers through MCP', async () => {
    const path = join(temporary, 'Legacy.fcpxml');
    await writeFile(path, await readFile(samplePath));
    vi.spyOn(silence, 'detectSilence').mockResolvedValue({
      durationSec: 5, totalRemovedSec: 1, silences: [{ startSec: 0, endSec: 1 }], keepSegments: [{ startSec: 1, endSec: 5 }],
    });
    expect((await call('fcp_detect_silence', { path, clipIndex: 0 })).structuredContent).toMatchObject({ totalRemovedSec: 1 });
    expect((await call('fcp_remove_silence', { path, clipIndices: [0], inPlace: true })).structuredContent)
      .toMatchObject({ analyzed: 1, removedSec: 1 });
    expect((await call('fcp_add_markers', { path, markers: [{ timeSec: 1, label: 'Review' }], inPlace: true })).structuredContent)
      .toMatchObject({ added: 1 });
    expect((await call('fcp_extract_rough_cut', { path, keepRanges: [{ startSec: 0, endSec: 9 }] })).structuredContent)
      .toMatchObject({ durationSec: 9 });
    expect((await call('fcp_insert_transitions', { path, cutIndices: [1], durationSec: 0.5 })).structuredContent)
      .toMatchObject({ added: 1 });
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
      ['fcp_animate_clips', { path: samplePath, clipIndices: [0], allClips: true, preset: 'zoom_in' }],
      ['fcp_set_speed', { path: samplePath, clipIndices: [0], rate: 2, segments: [{ sourceDurationSec: 5, rate: 2 }] }],
      ['fcp_add_broll', { path: samplePath, placements: [{ assetRef: 'r3', mediaPath: 'other.mov', timelineStartSec: 1, durationSec: 1 }] }],
    ] as const) {
      const response = await call(name, args);
      expect(response.isError).toBe(true);
    }
  });

  it('returns doctor diagnostics and executes the live and import handlers without opening Final Cut Pro', async () => {
    const path = join(temporary, 'Live.fcpxml');
    await writeFile(path, await readFile(samplePath));
    if (process.platform === 'darwin') {
      const checkPermissions = macos.checkPermissions;
      const performLive = macos.performLive;
      vi.spyOn(macos, 'checkPermissions').mockImplementation(() => checkPermissions(async () => 'false'));
      vi.spyOn(macos, 'performLive').mockImplementation((script) => performLive(script, async () => ''));
      vi.spyOn(macos, 'openInFinalCut').mockResolvedValue(undefined);
    }
    const response = await call('fcp_doctor');
    expect(response.structuredContent).toMatchObject({
      platform: process.platform,
      node: { ok: true, version: process.version },
      ffmpeg: { ok: expect.any(Boolean) },
      ffprobe: { ok: expect.any(Boolean) },
      agents: expect.arrayContaining([expect.objectContaining({ agent: 'codex' })]),
    });
    for (const [name, args] of [
      ['fcp_live_status', {}], ['fcp_live_action', { action: 'undo' }],
      ['fcp_live_navigate', { action: 'prev_edit' }], ['fcp_import_to_fcp', { path }],
    ] as const) {
      const result = await call(name, args);
      expect(result.structuredContent).toMatchObject(process.platform === 'darwin'
        ? { ok: true }
        : { ok: false, error: macos.MAC_ONLY });
    }
  }, 15_000);
});
