import {
  add, clamp, compare, divide, formatTime, fromSeconds, max, min, multiply, parseTime, snap, subtract, ZERO,
} from '../time/rational.js';
import type { Rational } from '../time/rational.js';
import { atIndex, placements, readTransitions, replaceSpine } from './editor.js';
import type { Placement } from './editor.js';
import { assertAssetRange, attr, attrs, children, element, elements, markerTags, node, selectedStory, spineItems, tag } from './parser.js';
import type { Timeline, XmlNode } from './parser.js';
import { replaceStoryChild, supportsFrameSampling, timeMapHosts } from './structure.js';

export interface SpeedSegment { sourceDurationSec: number; rate: number; interp?: 'linear' | 'smooth2' }
export interface Speed {
  clipIndices: number[];
  rate?: number;
  segments?: SpeedSegment[];
  frameSampling?: 'floor' | 'frame-blending' | 'optical-flow' | 'optical-flow-frc';
}

type Point = { time: Rational; value: Rational; interp?: SpeedSegment['interp'] };
const speedRate = (rate: number) => fromSeconds(Math.max(0.050001, Math.min(20, rate)));

export function setSpeed(timeline: Timeline, version: string | undefined, options: Speed) {
  const primary = placements(timeline);
  const transitions = readTransitions(timeline);
  const indices = [...new Set(options.clipIndices)];
  for (const index of indices) retimeClip(timeline, atIndex(primary, index), version, options);
  replaceSpine(timeline, primary.map(({ item }) => item), transitions);
  const removedTransitions = transitions.length - spineItems(timeline.spine).filter((item) => tag(item) === 'transition').length;
  return { changed: indices.length, removedTransitions };
}

function retimeClip(timeline: Timeline, placement: Placement, version: string | undefined, options: Speed) {
  const { start, duration } = placement;
  const frame = timeline.frameDuration;
  const item = selectedStory(placement.item);
  if (!timeMapHosts.has(tag(item))) throw new Error(`<${tag(item)}> does not support retiming`);
  const existing = element(item, 'timeMap');
  const old = elements(existing, 'timept').map((point) => ({
    time: parseTime(attr(point, 'time') ?? ''), value: parseTime(attr(point, 'value') ?? ''),
  }));
  const end = add(start, duration);
  if (old.length && (old.length < 2 || compare(old[0]!.time, start) !== 0 || compare(old.at(-1)!.time, end) !== 0 ||
    old.some(({ time, value }, index) => index > 0 &&
      (compare(time, old[index - 1]!.time) <= 0 || compare(value, old[index - 1]!.value) <= 0)))) {
    throw new Error('Replacing a speed map requires an untrimmed, forward-moving timeMap');
  }
  const sourceStart = old[0]?.value ?? start;
  const sourceEnd = old.at(-1)?.value ?? end;
  const sourceLength = subtract(sourceEnd, sourceStart);
  if (compare(sourceLength, ZERO) <= 0) throw new Error('Retiming requires a positive source duration');
  const resource = timeline.resources.get(attr(item, 'ref') ?? '');
  if (resource && tag(resource) === 'asset') assertAssetRange(resource, sourceStart, sourceEnd);
  const format = timeline.resources.get(attr(resource, 'format') ?? '');
  const sourceFrame = parseTime(attr(format, 'frameDuration') ?? formatTime(frame));
  const points = speedPoints(start, sourceStart, sourceLength, frame, sourceFrame, options);
  const newEnd = points.at(-1)!.time;

  const conform = element(item, 'conform-rate');
  const sampling = options.frameSampling ?? attr(existing, 'frameSampling') ?? attr(conform, 'frameSampling');
  if (sampling && !supportsFrameSampling(sampling, version)) {
    throw new Error(`Frame sampling ${sampling} is unavailable in FCPXML ${version}`);
  }
  const attributes: Record<string, string> = {};
  if (sampling) {
    attributes.frameSampling = sampling;
    if (conform) attrs(conform)['@_frameSampling'] = sampling;
  }
  const pitch = attr(existing, 'preservesPitch');
  if (pitch !== undefined) attributes.preservesPitch = pitch;

  // Anchor times are on the adjusted axis. Project through the old and new segment boundaries.
  const retime = (time: Rational) => {
    const source = old.length ? interpolate(old, time, 'time', 'value') : time;
    return add(start, snap(subtract(interpolate(points, source, 'value', 'time'), start), frame));
  };
  retimeChildren(item, retime, start, newEnd, frame);
  const audioStart = attr(item, 'audioStart');
  const audioDuration = attr(item, 'audioDuration');
  if (audioStart !== undefined || audioDuration !== undefined) {
    const audioIn = audioStart === undefined ? start : parseTime(audioStart);
    const audioOut = add(audioIn, audioDuration === undefined ? duration : parseTime(audioDuration));
    const adjustedIn = retime(audioIn);
    attrs(item)['@_audioStart'] = formatTime(adjustedIn);
    attrs(item)['@_audioDuration'] = formatTime(max(frame, subtract(retime(audioOut), adjustedIn)));
  }
  attrs(item)['@_start'] = formatTime(start);
  attrs(item)['@_duration'] = formatTime(subtract(newEnd, start));
  replaceStoryChild(item, node('timeMap', attributes, points.map(({ time, value, interp }) =>
    node('timept', { time: formatTime(time), value: formatTime(value), interp: interp ?? 'linear' }))));
}

function speedPoints(
  start: Rational, sourceStart: Rational, length: Rational, frame: Rational, sourceFrame: Rational, options: Speed,
): Point[] {
  if (options.rate !== undefined) {
    const duration = max(frame, snap(divide(length, speedRate(options.rate)), frame));
    return [{ time: start, value: sourceStart }, { time: add(start, duration), value: add(sourceStart, length) }];
  }
  const segments = options.segments ?? [];
  const total = segments.reduce((sum, segment) => add(sum, fromSeconds(segment.sourceDurationSec)), ZERO);
  if (!segments.length || compare(snap(subtract(total, length), sourceFrame), ZERO) !== 0) {
    throw new Error('Speed segments must cover the visible source duration');
  }
  let rawSource = ZERO;
  let source = ZERO;
  let adjusted = ZERO;
  const points: Point[] = [{ time: start, value: sourceStart, interp: segments[0]?.interp }];
  for (const [index, segment] of segments.entries()) {
    rawSource = add(rawSource, fromSeconds(segment.sourceDurationSec));
    const nextSource = index === segments.length - 1 ? length : min(length, snap(rawSource, sourceFrame));
    if (compare(nextSource, source) <= 0) throw new Error('A speed segment is shorter than a source frame');
    adjusted = add(adjusted, divide(subtract(nextSource, source), speedRate(segment.rate)));
    const time = add(start, snap(adjusted, frame));
    if (compare(time, points.at(-1)!.time) <= 0) throw new Error('A speed segment is shorter than a timeline frame');
    points.push({ time, value: add(sourceStart, nextSource), interp: segment.interp });
    source = nextSource;
  }
  return points;
}

function interpolate(points: Point[], input: Rational, x: 'time' | 'value', y: 'time' | 'value') {
  const index = points.findIndex((point, index) => index > 0 && compare(input, point[x]) <= 0);
  const right = index < 0 ? points.length - 1 : index;
  const a = points[right - 1]!;
  const b = points[right]!;
  const fraction = divide(subtract(input, a[x]), subtract(b[x], a[x]));
  return add(a[y], multiply(fraction, subtract(b[y], a[y])));
}

function retimeChildren(item: XmlNode, retime: (time: Rational) => Rational, start: Rational, end: Rational, frame: Rational) {
  const last = max(start, subtract(end, frame));
  for (const child of children(item)) {
    const offset = attr(child, 'offset');
    if (offset !== undefined && Number(attr(child, 'lane') ?? 0) !== 0) {
      attrs(child)['@_offset'] = formatTime(min(retime(parseTime(offset)), last));
    } else if (markerTags.has(tag(child)) && attr(child, 'start') !== undefined) {
      const oldStart = parseTime(attr(child, 'start') ?? '');
      const newStart = clamp(retime(oldStart), start, last);
      attrs(child)['@_start'] = formatTime(newStart);
      const duration = attr(child, 'duration');
      if (duration !== undefined) {
        const length = parseTime(duration);
        const newEnd = clamp(retime(add(oldStart, length)), newStart, end);
        const minimum = compare(length, ZERO) > 0 ? min(length, frame) : ZERO;
        attrs(child)['@_duration'] = formatTime(max(minimum, subtract(newEnd, newStart)));
      }
      const poster = attr(child, 'posterOffset');
      if (poster !== undefined) {
        const newPoster = clamp(retime(add(oldStart, parseTime(poster))), newStart, last);
        attrs(child)['@_posterOffset'] = formatTime(subtract(newPoster, newStart));
      }
    }
  }
}
