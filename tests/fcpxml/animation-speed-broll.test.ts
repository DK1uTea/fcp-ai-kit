import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { animateClips } from '../../src/fcpxml/animation.js';
import { addBroll } from '../../src/fcpxml/broll.js';
import { insertTransitions, placements } from '../../src/fcpxml/editor.js';
import { readXml, writeEdit } from '../../src/fcpxml/io.js';
import { attr, attrs, children, element, elements, getTimeline, node, parseDocument, serializeDocument, summarizeTimeline, tag } from '../../src/fcpxml/parser.js';
import type { XmlNode } from '../../src/fcpxml/parser.js';
import { setSpeed } from '../../src/fcpxml/speed.js';
import { validateXml } from '../../src/fcpxml/validator.js';
import * as probe from '../../src/media/probe.js';
import { addSubtitles } from '../../src/subtitles/srt.js';
import { parseTime } from '../../src/time/rational.js';

const sample = readFileSync(new URL('../../examples/sample.fcpxml', import.meta.url), 'utf8');

function setup(version = '1.11') {
  const document = parseDocument(sample.replace('<fcpxml version="1.11">', `<fcpxml version="${version}">`));
  const timeline = getTimeline(document);
  const [first, gap, last] = placements(timeline).map(({ item }) => item);
  return { document, timeline, first: first!, gap: gap!, last: last! };
}

const names = (item: XmlNode) => children(item).map(tag).filter((name) => !name.startsWith('#'));
const values = (items: XmlNode[], ...keys: string[]) => items.map((item) => keys.map((key) => attr(item, key)));
const keys = (item: XmlNode, adjustment: string, property: string) => elements(
  element(elements(element(item, adjustment), 'param').find((entry) => attr(entry, 'name') === property), 'keyframeAnimation'),
  'keyframe',
);

function decorate(item: XmlNode, resources: XmlNode) {
  children(resources).push(node('effect', { id: 'r4', name: 'Filter', uid: 'test-filter' }));
  children(item).unshift(node('note', {}, [{ '#text': 'Existing note' }]), node('conform-rate'),
    node('adjust-crop', { mode: 'trim' }), node('adjust-corners'), node('adjust-conform', { type: 'fit' }),
    node('adjust-transform', { anchor: '1 2' }));
  children(item).push(node('chapter-marker', { start: '4s', value: 'Chapter' }),
    node('keyword', { start: '4s', duration: '1s', value: 'Keyword' }), node('filter-video', { ref: 'r4' }),
    node('metadata', {}, [node('md', { key: 'com.example.note', value: 'Keep' })]));
}

describe('FCPXML animation', () => {
  it.each([
    ['zoom_in', '1 1', '1.12 1.12'],
    ['zoom_out', '1.12 1.12', '1 1'],
  ] as const)('applies %s at source-time keyframes with linear interpolation', (preset, firstValue, lastValue) => {
    const { document, timeline, first, last } = setup();
    expect(animateClips(timeline, { preset, allClips: true })).toBe(2);
    expect(values(keys(first, 'adjust-transform', 'scale'), 'time', 'value', 'interp', 'curve')).toEqual([
      ['2s', firstValue, 'linear', 'linear'], ['7s', lastValue, 'linear', 'linear'],
    ]);
    expect(values(keys(last, 'adjust-transform', 'scale'), 'time')).toEqual([['1s'], ['5s']]);
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
  });

  it('preserves DTD child order and merges keyframed Ken Burns and static Pan scale', () => {
    const { document, timeline, first } = setup();
    decorate(first, element(document.root, 'resources')!);
    addSubtitles(document, timeline, [{ startSec: 0.25, endSec: 1, text: 'Title' }]);
    animateClips(timeline, {
      preset: 'ken_burns', clipIndices: [0], startOffsetSec: 0.24, endOffsetSec: 2.02,
      startScale: 1.1, endScale: 1.2, startPosition: [0, 0], endPosition: [-4, 3],
    });
    expect(values(keys(first, 'adjust-transform', 'scale'), 'time', 'value')).toEqual([['9/4s', '1.1 1.1'], ['4s', '1.2 1.2']]);
    expect(values(keys(first, 'adjust-transform', 'position'), 'time', 'value')).toEqual([['9/4s', '0 0'], ['4s', '-4 3']]);
    animateClips(timeline, { preset: 'pan', clipIndices: [0], startPosition: [3, 0], endPosition: [-3, 0] });
    expect(attr(element(first, 'adjust-transform'), 'scale')).toBe('1.1 1.1');
    expect(attr(element(first, 'adjust-transform'), 'anchor')).toBe('1 2');
    expect(keys(first, 'adjust-transform', 'scale')).toHaveLength(0);
    expect(values(keys(first, 'adjust-transform', 'position'), 'time', 'value')).toEqual([['2s', '3 0'], ['7s', '-3 0']]);
    animateClips(timeline, { preset: 'fade_in_out', clipIndices: [0] });
    expect(names(first)).toEqual([
      'note', 'conform-rate', 'adjust-crop', 'adjust-corners', 'adjust-conform', 'adjust-transform', 'adjust-blend',
      'adjust-volume', 'title', 'marker', 'chapter-marker', 'keyword', 'filter-video', 'metadata',
    ]);
    expect(validateXml(serializeDocument(document))).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it('punches in every second target in timeline order, then allows a standalone punch-in', () => {
    const { timeline, first, gap, last } = setup();
    expect(animateClips(timeline, { preset: 'punch_in', clipIndices: [2, 0, 2], alternate: true })).toBe(1);
    expect(element(first, 'adjust-transform')).toBeUndefined();
    expect(element(gap, 'adjust-transform')).toBeUndefined();
    expect(element(last, 'adjust-transform')).toEqual(node('adjust-transform', { scale: '1.15 1.15', position: '0 0' }));
    animateClips(timeline, { preset: 'punch_in', clipIndices: [0], scale: 1.3, position: [5, -2] });
    expect(element(first, 'adjust-transform')).toEqual(node('adjust-transform', { scale: '1.3 1.3', position: '5 -2' }));
  });

  it('clamps fades to half the clip and replaces existing opacity and gain animation', () => {
    const { timeline, first, last } = setup();
    children(first).unshift(node('adjust-blend', { mode: '4', amount: '0.8' }, [node('param', { name: 'opacity', value: '0.6' })]));
    animateClips(timeline, { preset: 'fade_in_out', clipIndices: [0], fadeDurationSec: 4 });
    expect(attr(element(first, 'adjust-blend'), 'mode')).toBe('4');
    expect(values(keys(first, 'adjust-blend', 'amount'), 'time', 'value')).toEqual([['2s', '0'], ['9/2s', '0.6'], ['7s', '0']]);
    expect(values(keys(first, 'adjust-volume', 'amount'), 'time', 'value')).toEqual([['2s', '-96dB'], ['9/2s', '0dB'], ['7s', '-96dB']]);
    animateClips(timeline, { preset: 'fade_out', clipIndices: [0], applyTo: 'video' });
    expect(elements(first, 'adjust-blend')).toHaveLength(1);
    expect(elements(element(first, 'adjust-blend'), 'param')).toHaveLength(1);
    expect(values(keys(first, 'adjust-blend', 'amount'), 'time', 'value')).toEqual([['13/2s', '0.6'], ['7s', '0']]);
    expect(keys(first, 'adjust-volume', 'amount')).toHaveLength(3);
    animateClips(timeline, { preset: 'fade_in', clipIndices: [2], applyTo: 'audio' });
    expect(element(last, 'adjust-blend')).toBeUndefined();
    expect(values(keys(last, 'adjust-volume', 'amount'), 'time', 'value')).toEqual([['1s', '-96dB'], ['3/2s', '0dB']]);
  });

  it('writes sparse custom keyframes on a non-integer frame grid and rejects collisions for one property', () => {
    const { timeline, first } = setup();
    timeline.frameDuration = parseTime('1001/30000s');
    attrs(first)['@_start'] = '1001/300s';
    animateClips(timeline, { preset: 'custom', clipIndices: [0], keyframes: [
      { offsetSec: 0.032, position: [5, 0], rotation: 5, opacity: 0.5 },
      { offsetSec: 0, scale: [1.05, 1.1], rotation: 0, opacity: 1 },
      { offsetSec: 0.0001, position: [0, 0] },
    ] });
    expect(values(keys(first, 'adjust-transform', 'scale'), 'time', 'value')).toEqual([['1001/300s', '1.05 1.1']]);
    expect(values(keys(first, 'adjust-transform', 'position'), 'time', 'value')).toEqual([['1001/300s', '0 0'], ['101101/30000s', '5 0']]);
    expect(values(keys(first, 'adjust-transform', 'rotation'), 'time', 'value')).toEqual([['1001/300s', '0'], ['101101/30000s', '5']]);
    expect(values(keys(first, 'adjust-blend', 'amount'), 'time', 'value')).toEqual([['1001/300s', '1'], ['101101/30000s', '0.5']]);
    expect(() => animateClips(timeline, { preset: 'custom', clipIndices: [0], keyframes: [
      { offsetSec: 0, rotation: 0 }, { offsetSec: 0.001, rotation: 1 },
    ] })).toThrow(/collide after frame snapping/);
  });
});

describe('FCPXML speed changes', () => {
  it('sets slow and fast speeds in one batch and re-ripples from a nonzero timecode origin', () => {
    const { document, timeline, first, gap, last } = setup();
    attrs(timeline.sequence)['@_tcStart'] = '3600s';
    timeline.origin = parseTime('3600s');
    attrs(first)['@_offset'] = '3600s';
    attrs(gap)['@_offset'] = '3605s';
    attrs(last)['@_offset'] = '3606s';
    setSpeed(timeline, '1.11', { clipIndices: [0], rate: 0.5, frameSampling: 'frame-blending' });
    setSpeed(timeline, '1.11', { clipIndices: [2], rate: 2 });
    expect(values([first, gap, last], 'offset', 'duration')).toEqual([['3600s', '10s'], ['3610s', '1s'], ['3611s', '2s']]);
    expect(attr(timeline.sequence, 'duration')).toBe('13s');
    expect(attr(element(first, 'timeMap'), 'frameSampling')).toBe('frame-blending');
    expect(values(elements(element(first, 'timeMap'), 'timept'), 'time', 'value', 'interp')).toEqual([
      ['2s', '2s', 'linear'], ['12s', '7s', 'linear'],
    ]);
    expect(values(elements(element(last, 'timeMap'), 'timept'), 'time', 'value')).toEqual([['1s', '1s'], ['3s', '5s']]);
    expect(attr(element(first, 'marker'), 'start')).toBe('4s');
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
  });

  it('retimes a segmented ramp and reapplies speed to the original source, preserving a connected title', () => {
    const { document, timeline, first, gap, last } = setup('1.12');
    decorate(first, element(document.root, 'resources')!);
    addSubtitles(document, timeline, [{ startSec: 2.5, endSec: 3, text: 'Title' }]);
    setSpeed(timeline, '1.12', {
      clipIndices: [0], frameSampling: 'optical-flow-frc',
      segments: [{ sourceDurationSec: 2, rate: 0.5 }, { sourceDurationSec: 3, rate: 2, interp: 'smooth2' }],
    });
    expect(names(first).slice(0, 5)).toEqual(['note', 'conform-rate', 'timeMap', 'adjust-crop', 'adjust-corners']);
    expect(attr(element(first, 'conform-rate'), 'frameSampling')).toBe('optical-flow-frc');
    expect(attr(element(first, 'timeMap'), 'frameSampling')).toBe('optical-flow-frc');
    expect(values(elements(element(first, 'timeMap'), 'timept'), 'time', 'value', 'interp')).toEqual([
      ['2s', '2s', 'linear'], ['6s', '4s', 'linear'], ['15/2s', '7s', 'smooth2'],
    ]);
    expect(values([first, gap, last], 'offset', 'duration')).toEqual([['0s', '11/2s'], ['11/2s', '1s'], ['13/2s', '4s']]);
    expect(attr(timeline.sequence, 'duration')).toBe('21/2s');
    expect(attr(element(first, 'title'), 'offset')).toBe('25/4s');
    setSpeed(timeline, '1.12', { clipIndices: [0], rate: 2 });
    expect(elements(first, 'timeMap')).toHaveLength(1);
    expect(attr(first, 'duration')).toBe('5/2s');
    expect(attr(element(first, 'title'), 'offset')).toBe('13/4s');
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
  });

  it('preserves a transition at the new cut and does not retime a contained item', () => {
    const { document, timeline, first, last } = setup();
    const media = node('video', { ref: 'r2', start: '2s', offset: '2s', duration: '5s' });
    const wrapped = node('clip', { start: '2s', offset: '0s', duration: '5s' }, [media]);
    attrs(last)['@_offset'] = '5s';
    timeline.spine.spine = [wrapped, last];
    attrs(timeline.sequence)['@_duration'] = '9s';
    insertTransitions(document, timeline, { cutIndices: [1], durationSec: 0.5 });
    const anchor = attr(media, 'offset');
    expect(setSpeed(timeline, '1.11', { clipIndices: [0], rate: 2 })).toEqual({ changed: 1, removedTransitions: 0 });
    expect(attr(media, 'offset')).toBe(anchor);
    expect(attr(element(timeline.spine, 'transition'), 'offset')).toBe('9/4s');
    expect(attr(timeline.sequence, 'duration')).toBe('13/2s');
    expect(element(first, 'timeMap')).toBeUndefined();
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
  });

  it('rejects out-of-range sources and unsupported sampling without upgrading the document', () => {
    const { timeline, first } = setup();
    expect(() => setSpeed(timeline, '1.11', { clipIndices: [0], rate: 2, frameSampling: 'optical-flow-frc' })).toThrow(/unavailable in FCPXML 1.11/);
    expect(() => setSpeed(timeline, '1.11', { clipIndices: [0], segments: [{ sourceDurationSec: 6, rate: 2 }] })).toThrow(/cover the visible source/);
    attrs(first)['@_start'] = '10s';
    expect(() => setSpeed(timeline, '1.11', { clipIndices: [0], rate: 2 })).toThrow(/does not fit asset r2/);
    expect(element(first, 'timeMap')).toBeUndefined();
  });
});

describe('FCPXML connected B-roll', () => {
  it('writes overlay offsets on the parent clock, reuses matching URLs and creates one offline asset', async () => {
    const base = await realpath(tmpdir());
    const { document, timeline, first, gap, last } = setup();
    const resources = element(document.root, 'resources')!;
    decorate(first, resources);
    addSubtitles(document, timeline, [{ startSec: 0.25, endSec: 1.5, text: 'Title' }]);
    await expect(addBroll(document, timeline, base, [{ timelineStartSec: 1, durationSec: 1, assetRef: 'r3' }]))
      .rejects.toThrow(/overlaps a connected item on lane 1/);
    const mediaPath = join(base, 'fcp test # new clip.mov');
    expect(await addBroll(document, timeline, base, [
      { timelineStartSec: 0.5, durationSec: 1, assetRef: 'r3', sourceStartSec: 1.25, lane: 2, scale: 0.5, position: [-20, 15], fadeSec: 0.25 },
      { timelineStartSec: 5.5, durationSec: 1, mediaPath, sourceStartSec: 0.25 },
      { timelineStartSec: 7, durationSec: 2, mediaPath, muteAudio: false, name: 'Second insert' },
      { timelineStartSec: 9, durationSec: 1, mediaPath: join(base, 'Media', 'Cutaway.mov') },
    ])).toEqual({ added: 4, addedAssets: 1 });
    const overlay = element(first, 'asset-clip')!;
    expect(values([overlay], 'lane', 'offset', 'ref', 'start', 'duration')).toEqual([['2', '5/2s', 'r3', '5/4s', '1s']]);
    expect(attr(element(overlay, 'adjust-volume'), 'amount')).toBe('-96dB');
    expect(attr(element(overlay, 'adjust-transform'), 'scale')).toBe('0.5 0.5');
    expect(attr(element(overlay, 'adjust-transform'), 'position')).toBe('-20 15');
    expect(values(keys(overlay, 'adjust-blend', 'amount'), 'time', 'value')).toEqual([
      ['5/4s', '0'], ['3/2s', '1'], ['2s', '1'], ['9/4s', '0'],
    ]);
    expect(names(first)).toEqual([
      'note', 'conform-rate', 'adjust-crop', 'adjust-corners', 'adjust-conform', 'adjust-transform', 'title', 'asset-clip',
      'marker', 'chapter-marker', 'keyword', 'filter-video', 'metadata',
    ]);
    const offline = elements(resources, 'asset')[2]!;
    expect(attr(offline, 'duration')).toBe('2s');
    expect(attr(element(offline, 'media-rep'), 'src')).toBe(pathToFileURL(mediaPath).href);
    expect(values(elements(gap, 'asset-clip'), 'ref', 'offset', 'lane')).toEqual([[attr(offline, 'id'), '1/2s', '1']]);
    expect(values(elements(last, 'asset-clip'), 'ref', 'offset', 'name')).toEqual([
      [attr(offline, 'id'), '2s', 'Second insert'], ['r3', '4s', 'Cutaway'],
    ]);
    expect(element(element(last, 'asset-clip'), 'adjust-volume')).toBeUndefined();
    const retold = getTimeline(parseDocument(serializeDocument(document)));
    expect(summarizeTimeline(retold).spine.map(({ broll }) => broll)).toEqual([1, 1, 2]);
    expect(validateXml(serializeDocument(document))).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it('uses probed media dimensions, audio and duration and rejects an out-of-media source range', async () => {
    const mockedProbe = vi.spyOn(probe, 'probeMedia').mockResolvedValue({
      video: { codec_type: 'video', width: 1280, height: 720 }, duration: parseTime('4s'), frameDuration: parseTime('1/30s'),
      audioSources: 1, audioChannels: 2, audioRate: '48000',
    });
    try {
      const { document, timeline } = setup();
      await addBroll(document, timeline, await realpath(tmpdir()), [{ mediaPath: 'sample.mov', timelineStartSec: 1, durationSec: 2 }]);
      const resource = [...timeline.resources.values()].at(-1)!;
      const format = timeline.resources.get(attr(resource, 'format')!);
      expect(values([resource], 'duration', 'hasAudio', 'audioChannels')).toEqual([['4s', '1', '2']]);
      expect(values([format!], 'width', 'height', 'frameDuration')).toEqual([['1280', '720', '1/30s']]);
      await expect(addBroll(document, timeline, await realpath(tmpdir()), [
        { assetRef: attr(resource, 'id'), timelineStartSec: 4, durationSec: 2, sourceStartSec: 3 },
      ])).rejects.toThrow(/does not fit asset/);
    } finally {
      mockedProbe.mockRestore();
    }
  });

  it('drafts and backs up FCPXML bundles with validation for all five versions', async () => {
    const temporary = await realpath(await mkdtemp(join(tmpdir(), 'fcp-motion-')));
    try {
      for (const version of ['1.9', '1.10', '1.11', '1.12', '1.13']) {
        const path = join(temporary, `${version}.fcpxmld`);
        await mkdir(path);
        await writeFile(join(path, 'Info.fcpxml'), sample.replace('<fcpxml version="1.11">', `<fcpxml version="${version}">`));
        const source = await readXml(path);
        const timeline = getTimeline(source.document);
        setSpeed(timeline, version, { clipIndices: [0], rate: 1.5 });
        animateClips(timeline, { preset: 'zoom_in', clipIndices: [0] });
        await addBroll(source.document, timeline, path, [
          { mediaPath: 'Offline Insert.mov', mediaDurationSec: 3, timelineStartSec: 0.5, durationSec: 1, fadeSec: 0.25 },
        ]);
        const { outputPath } = await writeEdit(source, source.document);
        expect(outputPath).toBe(join(temporary, `${version}.edited.fcpxml`));
        expect(validateXml((await readXml(outputPath)).xml).valid).toBe(true);
        const inPlace = await writeEdit(source, source.document, { inPlace: true });
        expect(inPlace.backupPath).toEqual(expect.any(String));
        expect(validateXml((await readXml(path)).xml).valid).toBe(true);
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
});

describe('motion validation', () => {
  it('accepts reverse mapping, still frames, and connected prelaps in existing exports', () => {
    const { document, first, last } = setup();
    children(first).unshift(node('timeMap', {}, [
      node('timept', { time: '2s', value: '5s' }), node('timept', { time: '5s', value: '3s' }), node('timept', { time: '7s', value: '3s' }),
    ]));
    children(last).push(node('asset-clip', { ref: 'r2', offset: '-1/2s', start: '0s', lane: '-1', duration: '2s' }));
    expect(validateXml(serializeDocument(document)).valid).toBe(true);
  });

  it('reports invalid adjustment values, duplicate or misplaced nodes, bad map points and bad connected asset timing', () => {
    const { document, first } = setup();
    children(first).push(
      node('adjust-transform', { scale: '1' }),
      node('adjust-transform'),
      node('adjust-blend', { amount: '2' }),
      node('timeMap', { frameSampling: 'optical-flow-frc' }, [
        node('timept', { time: '4s', value: 'invalid' }), node('timept', { time: '2s', value: '1s' }),
      ]),
      node('asset-clip', { lane: '1', ref: 'r1', offset: 'invalid', start: '-1s', duration: '-1s' }),
    );
    const result = validateXml(serializeDocument(document));
    expect(result.valid).toBe(false);
    expect(result.errors.join('\n')).toMatch(/Invalid scale[\s\S]*Duplicate <adjust-transform>[\s\S]*Invalid amount[\s\S]*Invalid frameSampling[\s\S]*Invalid value[\s\S]*strictly increasing[\s\S]*requires an asset ref[\s\S]*Invalid offset[\s\S]*source start is negative[\s\S]*Invalid FCPXML child order/);
    expect(result.errors).toContain('Invalid duration on <asset-clip>: -1s');
  });
});
