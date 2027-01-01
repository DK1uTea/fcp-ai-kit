import { add, compare, formatTime, frameTime, frames, fromSeconds, min, rational, snap, subtract, ZERO } from '../time/rational.js';
import type { Rational } from '../time/rational.js';
import { atIndex, placements } from './editor.js';
import { attr, attrs, children, element, node, selectedStory, tag } from './parser.js';
import type { Timeline, XmlNode } from './parser.js';
import { audioAdjustmentHosts, paramNamed, replaceStoryChild, videoAdjustmentHosts } from './structure.js';

export type Pair = [number, number];
type Property = 'scale' | 'position' | 'rotation' | 'opacity' | 'amount';
type Fade = 'fade_in' | 'fade_out' | 'fade_in_out';
type Preset = 'zoom_in' | 'zoom_out' | 'ken_burns' | 'punch_in' | 'pan' | Fade | 'custom';
export interface CustomKeyframe { offsetSec: number; scale?: Pair; position?: Pair; rotation?: number; opacity?: number }
export interface Animation {
  preset: Preset;
  clipIndices?: number[];
  allClips?: boolean;
  startScale?: number;
  endScale?: number;
  startPosition?: Pair;
  endPosition?: Pair;
  startOffsetSec?: number;
  endOffsetSec?: number;
  scale?: number;
  position?: Pair;
  alternate?: boolean;
  fadeDurationSec?: number;
  applyTo?: 'video' | 'audio' | 'both';
  keyframes?: CustomKeyframe[];
}

const stringify = (value: number | Pair | string) => Array.isArray(value) ? value.join(' ') : String(value);
const uniform = (value: number): Pair => [value, value];
const adjustmentFor = (property: Property) =>
  property === 'opacity' ? 'adjust-blend' : property === 'amount' ? 'adjust-volume' : 'adjust-transform';
const attributeFor = (property: Property) => property === 'opacity' ? 'amount' : property;

function editProperty(item: XmlNode, property: Property, value: string, keys?: XmlNode[]) {
  const type = adjustmentFor(property);
  const adjustment = element(item, type) ?? node(type);
  const content = children(adjustment);
  // FCP identifies intrinsic opacity by the adjust-blend attribute name, "amount".
  const name = attributeFor(property);
  for (let index = content.length - 1; index >= 0; index--) {
    const child = content[index]!;
    const parameter = attr(child, 'name');
    if (tag(child) === 'param' && (parameter === name || parameter === property)) content.splice(index, 1);
  }
  const reserved = content.findIndex((child) => tag(child) === 'reserved');
  if (keys) content.splice(reserved < 0 ? content.length : reserved, 0,
    node('param', { name, value }, [node('keyframeAnimation', {}, keys)]));
  attrs(adjustment)[`@_${name}`] = value;
  if (type === 'adjust-transform' && attr(adjustment, 'enabled') === '0') attrs(adjustment)['@_enabled'] = '1';
  replaceStoryChild(item, adjustment);
}

function keyframe(time: Rational, value: number | Pair | string) {
  return node('keyframe', { time: formatTime(time), value: stringify(value), interp: 'linear', curve: 'linear' });
}

export function setTransform(item: XmlNode, scale?: number, position?: Pair) {
  if (scale !== undefined) editProperty(item, 'scale', stringify(uniform(scale)));
  if (position !== undefined) editProperty(item, 'position', stringify(position));
}

export function addFade(
  item: XmlNode, start: Rational, duration: Rational, frame: Rational, fade: Fade, seconds: number, property: 'opacity' | 'amount',
) {
  const half = rational(duration.numerator, duration.denominator * 2n);
  const halfFrames = half.numerator * frame.denominator / (half.denominator * frame.numerator);
  if (seconds <= 0 || halfFrames < 1n) return false;
  const requested = frames(fromSeconds(seconds), frame);
  const length = frameTime(requested < 1n ? 1n : requested > halfFrames ? halfFrames : requested, frame);
  const adjustment = element(item, adjustmentFor(property));
  const quiet = property === 'opacity' ? '0' : '-96dB';
  const full = attr(paramNamed(adjustment, 'amount') ?? paramNamed(adjustment, property), 'value') ??
    attr(adjustment, 'amount') ?? (property === 'opacity' ? '1' : '0dB');
  const first = snap(start, frame);
  const last = snap(add(start, duration), frame);
  const points = new Map<string, XmlNode>();
  const point = (time: Rational, value: string) => points.set(formatTime(time), keyframe(time, value));
  if (fade !== 'fade_out') {
    point(first, quiet);
    point(add(first, length), full);
  }
  if (fade !== 'fade_in') {
    point(subtract(last, length), full);
    point(last, quiet);
  }
  editProperty(item, property, full, [...points.values()]);
  return true;
}

export function animateClips(timeline: Timeline, options: Animation) {
  const primary = placements(timeline);
  const indices = options.allClips
    ? primary.flatMap(({ item }, index) => tag(item) === 'gap' ? [] : [index])
    : [...new Set(options.clipIndices)].sort((a, b) => a - b);
  if (!indices.length) throw new Error('Select clipIndices or set allClips: true');
  let changed = 0;
  for (const [order, index] of indices.entries()) {
    const { item: target, start, duration } = atIndex(primary, index);
    if (options.preset === 'punch_in' && options.alternate && order % 2 === 0) continue;
    const item = selectedStory(target);
    if (animateClip(timeline, item, start, duration, options)) changed++;
  }
  return changed;
}

function animateClip(timeline: Timeline, item: XmlNode, start: Rational, duration: Rational, options: Animation) {
  const { frameDuration: frame } = timeline;
  const { preset } = options;
  const name = tag(item);
  const asset = timeline.resources.get(attr(item, 'ref') ?? '');
  const source = tag(asset ?? {}) === 'asset' ? asset : undefined;
  const video = videoAdjustmentHosts.has(name) && attr(item, 'srcEnable') !== 'audio' && attr(source, 'hasVideo') !== '0';
  const audio = audioAdjustmentHosts.has(name) && attr(item, 'srcEnable') !== 'video' && attr(source, 'hasAudio') !== '0';
  if (preset === 'fade_in' || preset === 'fade_out' || preset === 'fade_in_out') {
    const applyVideo = video && options.applyTo !== 'audio';
    const applyAudio = audio && options.applyTo !== 'video';
    if (!applyVideo && !applyAudio) throw new Error(`Requested fade has no compatible track on <${name}>`);
    const length = options.fadeDurationSec ?? 0.5;
    const videoChanged = applyVideo && addFade(item, start, duration, frame, preset, length, 'opacity');
    const audioChanged = applyAudio && addFade(item, start, duration, frame, preset, length, 'amount');
    return videoChanged || audioChanged;
  }

  if (!video) throw new Error(`<${name}> does not support this video animation`);
  if (preset === 'punch_in') {
    setTransform(item, options.scale ?? 1.15, options.position ?? [0, 0]);
    return true;
  }

  function timeAt(offset: Rational) {
    if (compare(offset, ZERO) < 0 || compare(offset, duration) > 0) throw new Error('Keyframe offset is outside the clip');
    return snap(add(start, offset), frame);
  }
  if (preset === 'custom') {
    const custom = [...(options.keyframes ?? [])].sort((a, b) => a.offsetSec - b.offsetSec);
    if (!custom.length) throw new Error('Custom animation requires keyframes');
    for (const property of ['scale', 'position', 'rotation', 'opacity'] as const) {
      const points = custom.flatMap((point) => {
        const value = point[property];
        return value === undefined ? [] : [keyframe(timeAt(fromSeconds(point.offsetSec)), value)];
      });
      if (!points.length) continue;
      const times = points.map((point) => attr(point, 'time'));
      if (new Set(times).size !== times.length) throw new Error(`Custom ${property} keyframes collide after frame snapping`);
      editProperty(item, property, attr(points[0], 'value') ?? '', points);
    }
    return true;
  }

  const first = timeAt(fromSeconds(options.startOffsetSec ?? 0));
  const last = timeAt(options.endOffsetSec === undefined ? duration : min(duration, fromSeconds(options.endOffsetSec)));
  if (compare(first, last) >= 0) throw new Error('Animation needs distinct start and end frames');
  function animate(property: Property, from: Pair, to: Pair) {
    editProperty(item, property, stringify(from), [keyframe(first, from), keyframe(last, to)]);
  }
  if (preset !== 'pan') {
    animate('scale', uniform(options.startScale ?? (preset === 'zoom_out' ? 1.12 : 1)),
      uniform(options.endScale ?? (preset === 'zoom_out' ? 1 : 1.12)));
  } else {
    setTransform(item, options.scale ?? 1.1);
  }
  if (preset === 'ken_burns' || preset === 'pan') {
    animate('position', options.startPosition ?? [0, 0], options.endPosition ?? (preset === 'pan' ? [5, 0] : [-4, 3]));
  }
  return true;
}
