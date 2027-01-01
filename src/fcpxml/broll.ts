import { realpath } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findExecutable } from '../fs.js';
import { probeMedia } from '../media/probe.js';
import { assetSource, resolveMediaPath } from '../media/silence.js';
import { add, compare, formatTime, fromSeconds, max, parseTime, snap, subtract, ZERO } from '../time/rational.js';
import type { Rational } from '../time/rational.js';
import { addFade, setTransform } from './animation.js';
import type { Pair } from './animation.js';
import { insertAnnotation, placements } from './editor.js';
import { assertAssetRange, attr, children, clipDuration, element, isStory, node, selectedStory, tag, walk } from './parser.js';
import type { Document, Timeline, XmlNode } from './parser.js';
import { anchorHosts } from './structure.js';

export interface BrollPlacement {
  assetRef?: string;
  mediaPath?: string;
  mediaDurationSec?: number;
  timelineStartSec: number;
  durationSec: number;
  sourceStartSec?: number;
  lane?: number;
  muteAudio?: boolean;
  scale?: number;
  position?: Pair;
  fadeSec?: number;
  name?: string;
}

interface LaneRange { start: Rational; end: Rational }
const pathKey = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;
const canonicalPath = (path: string) => realpath(path).catch(() => path);

export async function addBroll(document: Document, timeline: Timeline, base: string, input: BrollPlacement[]) {
  const hosts = placements(timeline);
  const last = hosts.at(-1);
  if (!last) throw new Error('B-roll requires a primary storyline');
  const timelineEnd = add(last.offset, last.duration);
  const frame = timeline.frameDuration;
  const lanes = new Map<number, LaneRange[]>();
  for (const host of hosts) {
    for (const child of children(selectedStory(host.item))) {
      const lane = Number(attr(child, 'lane') ?? 0);
      if (lane <= 0 || (!isStory(child) && !['spine', 'caption'].includes(tag(child)))) continue;
      const at = parseTime(attr(child, 'offset') ?? formatTime(host.start));
      const start = add(host.offset, subtract(at, host.start));
      const length = connectedDuration(child, timeline);
      const ranges = lanes.get(lane) ?? [];
      ranges.push({ start, end: add(start, length) });
      lanes.set(lane, ranges);
    }
  }

  const plans = input.map((placement) => {
    const start = add(timeline.origin, snap(fromSeconds(placement.timelineStartSec), frame));
    const duration = max(frame, snap(fromSeconds(placement.durationSec), frame));
    const end = add(start, duration);
    const host = hosts.find(({ offset, duration }) => compare(start, offset) >= 0 && compare(start, add(offset, duration)) < 0);
    if (!host || compare(end, timelineEnd) > 0) throw new Error('B-roll must fit inside the primary storyline');
    const parent = selectedStory(host.item);
    if (!anchorHosts.has(tag(parent))) throw new Error(`<${tag(parent)}> does not support connected B-roll`);
    const lane = placement.lane ?? 1;
    const ranges = lanes.get(lane) ?? [];
    if (ranges.some((range) => compare(range.start, end) < 0 && compare(range.end, start) > 0)) {
      throw new Error(`B-roll overlaps a connected item on lane ${lane}. Choose a different lane or time range.`);
    }
    ranges.push({ start, end });
    lanes.set(lane, ranges);
    const offset = snap(add(host.start, subtract(start, host.offset)), frame);
    return { placement, parent, offset, duration, lane };
  });

  const mediaFiles = new Map<string, Promise<string>>();
  const fallbackLengths = new Map<string, Rational>();
  const explicitLengths = new Map<string, Rational>();
  for (const { placement, duration } of plans) {
    if (!placement.mediaPath) continue;
    if (/^[\\/]{2}/.test(placement.mediaPath) || placement.mediaPath.includes('\0')) {
      throw new Error('B-roll mediaPath must point to a local file');
    }
    const absolute = resolve(base, placement.mediaPath);
    const canonical = mediaFiles.get(placement.mediaPath) ?? canonicalPath(absolute);
    mediaFiles.set(placement.mediaPath, canonical);
    const file = pathKey(await canonical);
    const mediaEnd = add(snap(fromSeconds(placement.sourceStartSec ?? 0), frame), duration);
    fallbackLengths.set(file, max(fallbackLengths.get(file) ?? ZERO, mediaEnd));
    if (placement.mediaDurationSec !== undefined) {
      const length = fromSeconds(placement.mediaDurationSec);
      const previous = explicitLengths.get(file);
      if (previous && compare(previous, length) !== 0) throw new Error('Conflicting mediaDurationSec for the same media file');
      explicitLengths.set(file, length);
    }
  }

  // A project timeline already has a resources element with its sequence format.
  const resources = element(document.root, 'resources');
  if (!resources) throw new Error('Timeline has no resources');
  const assets = new Map<string, XmlNode>();
  if (mediaFiles.size) {
    for (const resource of timeline.resources.values()) {
      if (tag(resource) !== 'asset') continue;
      const source = assetSource(resource);
      const path = source ? resolveMediaPath(source, base) : undefined;
      if (path) assets.set(pathKey(await canonicalPath(path)), resource);
    }
  }
  const ids = new Set([...walk([document.root])].map((item) => attr(item, 'id')));
  let nextId = 1;
  function addResource(type: string, attributes: Record<string, string>, content?: XmlNode[]) {
    while (ids.has(`r${nextId}`)) nextId++;
    const id = `r${nextId++}`;
    const added = node(type, { id, ...attributes }, content);
    children(resources!).push(added);
    timeline.resources.set(id, added);
    return added;
  }

  const ffprobe = mediaFiles.size ? await findExecutable('ffprobe') : undefined;
  let addedAssets = 0;
  for (const { placement, parent, offset, duration, lane } of plans) {
    const file = placement.mediaPath ? await mediaFiles.get(placement.mediaPath) : undefined;
    const key = file ? pathKey(file) : undefined;
    let asset = key ? assets.get(key) : timeline.resources.get(placement.assetRef ?? '');
    if (!asset && file && key) {
      const probe = await probeMedia(ffprobe, file);
      const length = probe?.duration ?? explicitLengths.get(key) ?? fallbackLengths.get(key) ?? duration;
      if (probe && !probe.video) throw new Error(`B-roll media has no video stream: ${file}`);
      const attributes: Record<string, string> = {
        name: basename(file), start: '0s', duration: formatTime(length), hasVideo: '1',
      };
      if (probe) {
        attributes.hasAudio = probe.audioSources ? '1' : '0';
        if (probe.audioSources) attributes.audioSources = String(probe.audioSources);
        if (probe.audioChannels) attributes.audioChannels = String(probe.audioChannels);
        if (probe.audioRate) attributes.audioRate = probe.audioRate;
        if (probe.video?.width && probe.video.height) {
          const formatAttrs: Record<string, string> = { width: String(probe.video.width), height: String(probe.video.height) };
          if (probe.frameDuration) formatAttrs.frameDuration = formatTime(probe.frameDuration);
          const matching = [...timeline.resources.values()].find((resource) => tag(resource) === 'format' &&
            Object.entries(formatAttrs).every(([name, value]) => attr(resource, name) === value) &&
            attr(resource, 'frameDuration') === formatAttrs.frameDuration);
          attributes.format = attr(matching ?? addResource('format', formatAttrs), 'id')!;
        }
      }
      asset = addResource('asset', attributes, [node('media-rep', { kind: 'original-media', src: pathToFileURL(file).href })]);
      assets.set(key, asset);
      addedAssets++;
    }
    if (!asset || tag(asset) !== 'asset') throw new Error(`B-roll asset not found: ${placement.assetRef}`);
    if (attr(asset, 'hasVideo') === '0') throw new Error(`B-roll asset has no video: ${placement.assetRef}`);
    const mediaFormat = timeline.resources.get(attr(asset, 'format') ?? '');
    const sourceFrame = parseTime(attr(mediaFormat, 'frameDuration') ?? formatTime(frame));
    const sourceStart = add(parseTime(attr(asset, 'start') ?? '0s'), snap(fromSeconds(placement.sourceStartSec ?? 0), sourceFrame));
    assertAssetRange(asset, sourceStart, add(sourceStart, duration));
    const clip = node('asset-clip', {
      ref: attr(asset, 'id')!, lane: String(lane), offset: formatTime(offset), start: formatTime(sourceStart),
      duration: formatTime(duration), name: placement.name ?? attr(asset, 'name') ?? attr(asset, 'id')!,
    });
    setTransform(clip, placement.scale, placement.position);
    if (placement.fadeSec) addFade(clip, sourceStart, duration, frame, 'fade_in_out', placement.fadeSec, 'opacity');
    if (placement.muteAudio !== false) children(clip).push(node('adjust-volume', { amount: '-96dB' }));
    insertAnnotation(parent, clip, true);
  }
  return { added: plans.length, addedAssets };
}

function connectedDuration(item: XmlNode, timeline: Timeline): Rational {
  if (tag(item) !== 'spine') return clipDuration(item, timeline.resources);
  const first = children(item).find(isStory);
  const origin = parseTime(attr(first, 'offset') ?? '0s');
  let end = origin;
  for (const child of children(item).filter(isStory)) {
    const start = parseTime(attr(child, 'offset') ?? formatTime(end));
    end = add(start, clipDuration(child, timeline.resources));
  }
  return subtract(end, origin);
}
