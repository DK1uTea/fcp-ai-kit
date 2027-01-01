import { mkdtemp, mkdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBackup, listBackups, restoreBackup } from '../../src/fcpxml/backup.js';
import { addMarkers, batchEdit, insertTransitions, roughCut } from '../../src/fcpxml/editor.js';
import { readXml, resolveXmlPath, writeEdit } from '../../src/fcpxml/io.js';
import { attr, children, getTimeline, parseDocument, serializeDocument, spineItems, summarizeTimeline, tag } from '../../src/fcpxml/parser.js';
import { validateXml } from '../../src/fcpxml/validator.js';
import { addSubtitles } from '../../src/subtitles/srt.js';

const samplePath = fileURLToPath(new URL('../../examples/sample.fcpxml', import.meta.url));
const sample = await readFile(samplePath, 'utf8');
let temporary: string;

beforeEach(async () => {
  temporary = await realpath(await mkdtemp(join(tmpdir(), 'fcp-xml-')));
});
afterEach(async () => { await rm(temporary, { recursive: true, force: true }); });

describe('ordered FCPXML', () => {
  it.each(['1.9', '1.10', '1.11', '1.12', '1.13'])('accepts version %s', (version) => {
    const xml = sample.replace('version="1.11"', `version="${version}"`);
    expect(validateXml(xml)).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it('preserves the declaration, DOCTYPE, entity text, and exact story order', () => {
    const xml = sample.replace('First answer', 'First &amp; &quot;best&quot; answer');
    const document = parseDocument(xml);
    const timeline = getTimeline(document);
    const output = serializeDocument(document);
    expect(output).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<!DOCTYPE fcpxml>/);
    expect(spineItems(getTimeline(parseDocument(output)).spine).map(tag)).toEqual(['asset-clip', 'gap', 'asset-clip']);
    expect(summarizeTimeline(timeline).spine[0]?.markers[0]?.label).toBe('First & "best" answer');
    expect(validateXml(output).valid).toBe(true);
  });

  it('rejects malformed XML, unknown versions, broken refs, negative durations, and noncontiguous spines', () => {
    expect(validateXml('<fcpxml><broken></fcpxml>')).toMatchObject({ valid: false, errors: [expect.stringContaining('Malformed XML')] });
    expect(validateXml(sample.replace('version="1.11"', 'version="1.14"')).errors).toContain('Unsupported FCPXML version: 1.14');
    expect(validateXml(sample.replace('ref="r2"', 'ref="r99"')).errors).toContain('<asset-clip> references missing resource r99');
    expect(validateXml(sample.replace('duration="5s"', 'duration="-5s"')).errors).toContain('Invalid duration on <asset-clip>: -5s');
    expect(validateXml(sample.replace('offset="5s"', 'offset="4s"')).errors[0]).toMatch(/overlaps/);
    expect(validateXml(sample.replace('offset="5s"', 'offset="11/2s"')).errors[0]).toMatch(/leaves a hole/);
    expect(validateXml(sample.replace('duration="10s"', 'duration="11s"')).errors[0]).toMatch(/does not match/);
    expect(validateXml(sample.replace('<!DOCTYPE fcpxml>', '<!DOCTYPE fcpxml SYSTEM "some.dtd">')).valid).toBe(false);
  });

  it('warns on sub-frame timing while retaining exact durations', () => {
    const xml = sample.replace('duration="5s"', 'duration="121/24s"')
      .replace('offset="5s"', 'offset="121/24s"')
      .replace('offset="6s"', 'offset="145/24s"')
      .replace('duration="10s"', 'duration="241/24s"').replaceAll('121/24s', '241/48s')
      .replace('145/24s', '289/48s').replace('241/24s', '481/48s');
    expect(validateXml(xml)).toMatchObject({ valid: true, warnings: expect.arrayContaining([expect.stringMatching(/off the frame grid/)]) });
  });

  it('handles an implicit asset duration and explicit nonzero sequence origin', () => {
    const xml = sample.replace('tcStart="0s"', 'tcStart="3600s"')
      .replace('offset="0s"', 'offset="3600s"')
      .replace('offset="5s"', 'offset="3605s"')
      .replace('offset="6s"', 'offset="3606s"');
    const timeline = getTimeline(parseDocument(xml));
    batchEdit(timeline, [{ action: 'delete', clipIndices: [1] }]);
    expect(spineItems(timeline.spine).map((item) => attr(item, 'offset'))).toEqual(['3600s', '3605s']);
    expect(summarizeTimeline(timeline)).toMatchObject({ durationSec: 9, spine: [{ offsetSec: 0 }, { offsetSec: 5 }] });
    const implicit = xml.replace('name="Interview" start="2s" duration="5s"', 'name="Interview"')
      .replace('offset="3605s"', 'offset="3612s"').replace('offset="3606s"', 'offset="3613s"')
      .replace('duration="10s"', 'duration="17s"');
    expect(validateXml(implicit).valid).toBe(true);
  });
});

describe('timeline operations', () => {
  it('runs split, trim on both sides, delete, and reorder against the evolving spine', () => {
    const document = parseDocument(sample);
    const timeline = getTimeline(document);
    batchEdit(timeline, [
      { action: 'split_at', clipIndex: 0, seconds: 2 },
      { action: 'trim_start', clipIndex: 1, seconds: 1 },
      { action: 'delete', clipIndices: [2] },
      { action: 'trim_end', clipIndex: 2, seconds: 1 },
      { action: 'reorder', clipIndices: [2, 1, 0] },
    ]);
    const summary = summarizeTimeline(timeline);
    expect(summary.durationSec).toBe(7);
    expect(summary.spine).toMatchObject([
      { name: 'Cutaway', offsetSec: 0, durationSec: 3, startSec: 1 },
      { name: 'Interview', offsetSec: 3, durationSec: 2, startSec: 5, markers: [] },
      { name: 'Interview', offsetSec: 5, durationSec: 2, startSec: 2, markers: [{ timeSec: 6 }] },
    ]);
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
    batchEdit(timeline, [{ action: 'keep_only', clipIndices: [1] }]);
    expect(summarizeTimeline(timeline).spine).toMatchObject([{ offsetSec: 0, name: 'Interview' }]);
  });

  it('preserves transitions on the same edit and drops transitions with changed neighbors', () => {
    const document = parseDocument(sample);
    const timeline = getTimeline(document);
    batchEdit(timeline, [{ action: 'delete', clipIndices: [1] }]);
    expect(insertTransitions(document, timeline, { durationSec: 0.5 })).toBe(1);
    expect(insertTransitions(document, timeline, { durationSec: 0.5 })).toBe(0);
    expect(summarizeTimeline(timeline)).toMatchObject({
      durationSec: 9, transitions: [{ name: 'Cross Dissolve', offsetSec: 4.75, durationSec: 0.5 }],
    });
    expect(spineItems(timeline.spine).map(tag)).toEqual(['asset-clip', 'transition', 'asset-clip']);
    batchEdit(timeline, [{ action: 'trim_start', clipIndex: 0, seconds: 1 }]);
    expect(summarizeTimeline(timeline).transitions[0]?.offsetSec).toBe(3.75);
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
    batchEdit(timeline, [{ action: 'reorder', clipIndices: [1, 0] }]);
    expect(summarizeTimeline(timeline).transitions).toEqual([]);
  });

  it('places all three marker types in source coordinates while escaping labels', () => {
    const document = parseDocument(sample);
    const timeline = getTimeline(document);
    expect(addMarkers(timeline, [
      { timeSec: 0.5, label: 'A & B', kind: 'chapter' },
      { timeSec: 5.5, label: 'Fill gap', kind: 'todo', note: 'Check audio' },
      { timeSec: 8, label: 'Cutaway' },
    ])).toBe(3);
    expect(summarizeTimeline(timeline).spine[0]?.markers[1]).toMatchObject({ timeSec: 0.5, type: 'chapter-marker' });
    expect(summarizeTimeline(timeline).spine[1]?.markers[0]).toMatchObject({ timeSec: 5.5, completed: '0' });
    expect(serializeDocument(document)).toContain('value="A &amp; B"');
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
  });

  it('splits a connected title at the edit without overlapping the two pieces', () => {
    const document = parseDocument(sample);
    const timeline = getTimeline(document);
    addSubtitles(document, timeline, [{ startSec: 1, endSec: 4, text: 'Spans the edit' }]);
    batchEdit(timeline, [{ action: 'split_at', clipIndex: 0, seconds: 2 }]);
    const titles = spineItems(timeline.spine).slice(0, 2)
      .map((item) => children(item).find((child) => tag(child) === 'title'));
    expect(titles.map((title) => attr(title, 'duration'))).toEqual(['1s', '2s']);
    expect(titles.map((title) => attr(title, 'offset'))).toEqual(['3s', '4s']);
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
  });

  it('builds one rough-cut project using clip-relative and project-relative keep ranges', () => {
    const document = parseDocument(sample);
    const result = roughCut(document, 0, [
      { clipIndex: 2, startSec: 1, endSec: 2, label: 'Detail' },
      { startSec: 4, endSec: 6.5 },
    ], 'Selects');
    const timeline = getTimeline(result);
    expect(attr(timeline.project, 'name')).toBe('Selects');
    expect(summarizeTimeline(timeline)).toMatchObject({
      durationSec: 3.5, clipCount: 4, spine: [
        { startSec: 2, durationSec: 1, markers: [{ label: 'Detail' }] },
        { startSec: 6, durationSec: 1 },
        { type: 'gap', offsetSec: 2, durationSec: 1 },
        { offsetSec: 3, durationSec: 0.5 },
      ],
    });
    expect(children(result.root).filter((item) => tag(item) === 'project')).toHaveLength(1);
    expect(validateXml(serializeDocument(result)).valid).toBe(true);
    expect(summarizeTimeline(getTimeline(document)).durationSec).toBe(10);
  });
});

describe('FCPXML files and bundles', () => {
  it('edits bundle Info.fcpxml in place, preserves siblings, and restores the original', async () => {
    const bundle = join(temporary, 'Interview.fcpxmld');
    await mkdir(bundle);
    await writeFile(join(bundle, 'Info.fcpxml'), sample);
    await writeFile(join(bundle, 'Info.plist'), '<plist/>');
    await writeFile(join(bundle, 'Notes.txt'), 'keep me');
    const source = await readXml(bundle);
    batchEdit(getTimeline(source.document), [{ action: 'delete', clipIndices: [1] }]);
    const output = await writeEdit(source, source.document, { inPlace: true });
    expect(output.outputPath).toBe(source.inputPath);
    expect(await readFile(join(bundle, 'Info.plist'), 'utf8')).toBe('<plist/>');
    expect(await readFile(join(bundle, 'Notes.txt'), 'utf8')).toBe('keep me');
    const backups = await listBackups(source);
    expect(backups).toHaveLength(1);
    expect(backups[0]?.path).toBe(output.backupPath);
    await restoreBackup(source, backups[0]?.id ?? '');
    expect(await readFile(join(bundle, 'Info.fcpxml'), 'utf8')).toBe(sample);
    expect(await listBackups(source)).toHaveLength(2);
  });

  it('writes bundle drafts next to the bundle and preserves relative media resolution', async () => {
    const bundle = join(temporary, 'Source.fcpxmld');
    await mkdir(bundle);
    await writeFile(join(bundle, 'Info.fcpxml'), sample);
    const source = await readXml(bundle);
    const { outputPath } = await writeEdit(source, source.document);
    expect(outputPath).toMatch(/Source\.edited\.fcpxml$/);
    const encoded = pathToFileURL(join(bundle, 'Media', 'Interview.mov')).href;
    expect(await readFile(outputPath, 'utf8')).toContain(encoded);
    expect(await readFile(source.xmlPath, 'utf8')).toBe(sample);
  });

  it('refuses stale in-place edits and recovers deleted files from a named backup', async () => {
    const path = join(temporary, 'Sample.fcpxml');
    await writeFile(path, sample);
    const source = await readXml(path);
    await createBackup(source);
    await writeFile(path, sample + '\n');
    await expect(writeEdit(source, source.document, { inPlace: true })).rejects.toThrow(/source changed/i);
    const backups = await listBackups(source);
    await expect(restoreBackup(source, '../arbitrary.fcpxml')).rejects.toThrow(/backup not found/i);
    await unlink(path);
    const missing = await resolveXmlPath(path, true);
    await restoreBackup(missing, backups[0]?.id ?? '');
    expect(await readFile(path, 'utf8')).toBe(sample);
  });

  it('falls back to the home backup store and restores a missing Info.fcpxml', async () => {
    const bundle = join(temporary, 'Project.fcpxmld');
    const home = join(temporary, 'home');
    await mkdir(bundle);
    await writeFile(join(bundle, 'Info.fcpxml'), sample);
    await writeFile(join(temporary, '.fcp-ai-backups'), 'Unavailable backup directory');
    const source = await readXml(bundle);
    const backup = await createBackup(source, home);
    expect(backup.startsWith(join(home, '.fcp-ai-kit', 'backups'))).toBe(true);
    const [snapshot] = await listBackups(source, home);
    await unlink(source.xmlPath);
    await restoreBackup(await resolveXmlPath(bundle, true), snapshot?.id ?? '', home);
    expect(await readFile(source.xmlPath, 'utf8')).toBe(sample);
  });
});
