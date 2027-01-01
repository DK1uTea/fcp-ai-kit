import { add, compare, formatTime, frames, frameTime, parseTime, rational, snap, subtract, ZERO } from '../time/rational.js';
import { attr, children, clipDuration, element, isStory, parseDocument, resourceMap, spineItems, tag, walk } from './parser.js';
import type { Document, XmlNode } from './parser.js';
import { anchorHosts, audioAdjustmentHosts, storyChildOrder, supportsFrameSampling, timeMapHosts, videoAdjustmentHosts } from './structure.js';

export interface Validation {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateDocument(document: Document): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const version = attr(document.root, 'version');
  if (!version || !/^1\.(9|10|11|12|13)$/.test(version)) {
    errors.push(`Unsupported FCPXML version: ${version ?? '(missing)'}`);
  }

  const resources = resourceMap(document);
  const ids = new Set<string>();
  const genericRefs = new Set<string>();
  for (const item of walk(children(document.root))) {
    const name = tag(item);
    const id = attr(item, 'id');
    if (id) {
      if (ids.has(id)) errors.push(`Duplicate ID: ${id}`);
      ids.add(id);
    }
    for (const attribute of ['duration', 'audioDuration', 'frameDuration']) {
      const value = attr(item, attribute);
      if (value === undefined) continue;
      try {
        const duration = parseTime(value);
        if (compare(duration, ZERO) < 0 || (attribute === 'frameDuration' && compare(duration, ZERO) === 0)) {
          errors.push(`Invalid ${attribute} on <${name}>: ${value}`);
        }
      } catch (error) {
        errors.push(`<${name}> ${attribute}: ${(error as Error).message}`);
      }
    }
    const ref = attr(item, 'ref');
    if (ref) {
      if (name === 'text-style') genericRefs.add(ref);
      else if (!resources.has(ref)) errors.push(`<${name}> references missing resource ${ref}`);
    }
    const format = attr(item, 'format');
    if (format && tag(resources.get(format) ?? {}) !== 'format') errors.push(`<${name}> references missing format ${format}`);
  }
  for (const ref of genericRefs) {
    if (!ids.has(ref)) errors.push(`<text-style> references missing ID ${ref}`);
  }
  const nodes = [...walk(children(document.root))];
  const rootSpines = new Set(nodes.filter((item) => tag(item) === 'sequence').map((sequence) => element(sequence, 'spine')));
  for (const parent of nodes) {
    validateMotion(parent, version, resources, errors);
    if (tag(parent) === 'project' && !element(element(parent, 'sequence'), 'spine')) {
      errors.push('Project is missing its sequence or spine');
    }
    if (tag(parent) === 'sequence' || tag(parent) === 'spine') {
      if (tag(parent) === 'sequence') validateSpine(element(parent, 'spine'), parent);
      else if (!rootSpines.has(parent)) validateSpine(parent);
    }
  }

  function validateSpine(spine: XmlNode | undefined, sequence?: XmlNode) {
    if (!spine) {
      errors.push('Sequence is missing its spine');
      return;
    }
    try {
      const items = spineItems(spine);
      const origin = parseTime(sequence
        ? attr(sequence, 'tcStart') ?? '0s'
        : attr(spine, 'start') ?? attr(items.find(isStory), 'offset') ?? '0s');
      const frameValue = attr(resources.get(attr(spine, 'format') ?? attr(sequence, 'format') ?? ''), 'frameDuration');
      const frame = frameValue === undefined ? undefined : parseTime(frameValue);
      let position = origin;
      let lastCutEnd = origin;
      let transition: { offset: ReturnType<typeof parseTime>; duration: ReturnType<typeof parseTime>; index: number } | undefined;
      let previousStart = origin;
      let seenStory = false;
      items.forEach((item, index) => {
        const duration = clipDuration(item, resources);
        const lead = !seenStory ? ZERO : isStory(items[index + 1] ?? {}) ? halfTransition(duration, frame) : duration;
        const fallback = isStory(item) ? position : subtract(position, lead);
        const offset = parseTime(attr(item, 'offset') ?? formatTime(fallback));
        const label = `Spine item ${index} <${tag(item)}>`;
        if (frame && compare(frame, ZERO) > 0) {
          if (compare(snap(subtract(offset, origin), frame), subtract(offset, origin)) !== 0) warnings.push(`${label} offset is off the frame grid`);
          if (compare(snap(duration, frame), duration) !== 0) warnings.push(`${label} duration is off the frame grid`);
        }
        if (!isStory(item)) {
          if (transition) errors.push(`${label} follows another transition`);
          transition = { offset, duration, index };
          return;
        }
        // Audition is an anchored container with timing on its selected item.
        if (compare(offset, position) !== 0) {
          errors.push(`${label} ${compare(offset, position) < 0 ? 'overlaps' : 'leaves a hole before'} the expected offset ${formatTime(position)}`);
        }
        const end = add(offset, duration);
        if (transition) {
          const transitionEnd = add(transition.offset, transition.duration);
          if (compare(transition.duration, ZERO) <= 0 ||
              compare(transition.offset, seenStory ? previousStart : origin) < 0 ||
              compare(transition.offset, lastCutEnd) < 0 ||
              compare(transition.offset, offset) > 0 || compare(transitionEnd, offset) < 0 ||
              compare(transitionEnd, end) > 0) {
            errors.push(`Spine transition ${transition.index} does not fit its adjacent edit`);
          }
          lastCutEnd = transitionEnd;
          transition = undefined;
        }
        previousStart = offset;
        position = end;
        seenStory = true;
      });
      if (transition) {
        const end = add(transition.offset, transition.duration);
        if (!seenStory || compare(transition.duration, ZERO) <= 0 ||
            compare(transition.offset, previousStart) < 0 || compare(transition.offset, lastCutEnd) < 0 ||
            compare(transition.offset, position) > 0 || compare(end, position) !== 0) {
          errors.push(`Spine transition ${transition.index} does not fit the end of the storyline`);
        }
      }
      const declared = attr(sequence, 'duration');
      if (declared && compare(parseTime(declared), subtract(position, origin)) !== 0) {
        errors.push(`Sequence duration ${declared} does not match spine duration ${formatTime(subtract(position, origin))}`);
      }
    } catch (error) {
      errors.push((error as Error).message);
    }
  }

  return { valid: errors.length === 0, errors, warnings };

  function halfTransition(duration: ReturnType<typeof parseTime>, frame: typeof duration | undefined) {
    return frame && compare(frame, ZERO) > 0
      ? frameTime(frames(duration, frame) / 2n, frame)
      : rational(duration.numerator, duration.denominator * 2n);
  }
}

const adjustmentTypes = new Set(['adjust-transform', 'adjust-blend', 'adjust-volume']);
const timingTypes = new Set(['conform-rate', 'timeMap']);
const elementChildren = (item: XmlNode) => children(item).filter((child) => !/^[?#]/.test(tag(child)) ||
  (tag(child) === '#text' && String(child['#text']).trim() !== ''));

function validateMotion(parent: XmlNode, version: string | undefined, resources: Map<string, XmlNode>, errors: string[]) {
  const host = tag(parent);
  const content = elementChildren(parent);
  const seen = new Set<string>();
  const orderedHost = anchorHosts.has(host);
  let previous = -Infinity;
  let outOfOrder = false;
  let hasMotion = false;
  for (const item of content) {
    const type = tag(item);
    if (orderedHost) {
      const rank = storyChildOrder(parent, item);
      if (rank !== undefined) {
        outOfOrder ||= rank < previous;
        previous = Math.max(rank, previous);
      }
    }
    if (adjustmentTypes.has(type) || timingTypes.has(type)) {
      hasMotion = true;
      if (seen.has(type)) errors.push(`Duplicate <${type}> in <${host}>`);
      seen.add(type);
      const hosts = timingTypes.has(type) ? timeMapHosts : type === 'adjust-volume' ? audioAdjustmentHosts : videoAdjustmentHosts;
      if (!hosts.has(host)) errors.push(`<${type}> is invalid in <${host}>`);
      if (timingTypes.has(type)) validateRetiming(item, version, errors);
      else validateAdjustment(item, errors);
    }
    if (type === 'asset-clip' && attr(item, 'lane') !== undefined && Number(attr(item, 'lane')) !== 0) {
      hasMotion = true;
      validateConnectedAsset(item, resources, errors);
      if (host === 'spine') errors.push('A connected <asset-clip> must be anchored to a story item');
    }
  }
  if (hasMotion && outOfOrder) errors.push(`Invalid FCPXML child order in <${host}>`);
}

function validateTimeAttribute(item: XmlNode, key: string, errors: string[], required = false) {
  const value = attr(item, key);
  if (value === undefined && !required) return undefined;
  try {
    return parseTime(value ?? '');
  } catch {
    errors.push(`Invalid ${key} on <${tag(item)}>: ${value ?? '(missing)'}`);
    return undefined;
  }
}

function validateRetiming(item: XmlNode, version: string | undefined, errors: string[]) {
  const type = tag(item);
  const method = attr(item, 'frameSampling');
  if (method !== undefined && !supportsFrameSampling(method, version)) {
    errors.push(`Invalid frameSampling on <${type}> for FCPXML ${version}: ${method}`);
  }
  const pitch = attr(item, 'preservesPitch');
  if (pitch !== undefined && (type !== 'timeMap' || !['0', '1'].includes(pitch))) errors.push(`Invalid preservesPitch on <${type}>`);
  let previous: ReturnType<typeof parseTime> | undefined;
  for (const point of elementChildren(item)) {
    if (type !== 'timeMap' || tag(point) !== 'timept') {
      errors.push(`Unexpected <${tag(point)}> in <${type}>`);
      continue;
    }
    const time = validateTimeAttribute(point, 'time', errors, true);
    validateTimeAttribute(point, 'value', errors, true);
    validateTimeAttribute(point, 'inTime', errors);
    validateTimeAttribute(point, 'outTime', errors);
    if (time) {
      if (previous && compare(time, previous) <= 0) errors.push('timeMap times must be strictly increasing');
      previous = time;
    }
    const interp = attr(point, 'interp');
    if (interp !== undefined && !['linear', 'smooth2', 'smooth'].includes(interp)) errors.push(`Invalid timept interpolation: ${interp}`);
  }
}

const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const numeric = (value: string) => number.test(value.trim()) && Number.isFinite(Number(value));
function validateAdjustment(item: XmlNode, errors: string[]) {
  const type = tag(item);
  const isPair = (value: string) => {
    const parts = value.trim().split(/\s+/);
    return parts.length === 2 && parts.every(numeric);
  };
  const isOpacity = (value: string) => numeric(value) && Number(value) >= 0 && Number(value) <= 1;
  const properties: Record<string, (value: string) => boolean> = type === 'adjust-transform'
    ? { position: isPair, scale: isPair, anchor: isPair, rotation: numeric, enabled: (value) => value === '0' || value === '1' }
    : type === 'adjust-blend' ? { amount: isOpacity } : {};
  for (const [key, test] of Object.entries(properties)) {
    const value = attr(item, key);
    if (value !== undefined && !test(value)) errors.push(`Invalid ${key} on <${type}>: ${value}`);
  }
  let reserved = false;
  for (const child of elementChildren(item)) {
    if (type === 'adjust-blend' && tag(child) === 'reserved' && !reserved) reserved = true;
    else if (tag(child) === 'param' && !reserved) validateParam(child, errors);
    else errors.push(`Unexpected <${tag(child)}> in <${type}>`);
  }
}

function validateParam(param: XmlNode, errors: string[]) {
  if (attr(param, 'name') === undefined) errors.push('Missing name on adjustment <param>');
  const order = ['fadeIn', 'fadeOut', 'keyframeAnimation', 'param'];
  let previous = -1;
  for (const item of elementChildren(param)) {
    const type = tag(item);
    const index = order.indexOf(type);
    if (index < 0 || index < previous || (index === previous && type !== 'param')) {
      errors.push(`Unexpected <${type}> in adjustment <param>`);
      continue;
    }
    previous = index;
    if (type === 'param') validateParam(item, errors);
    else if (type === 'keyframeAnimation') {
      for (const key of elementChildren(item)) {
        if (tag(key) !== 'keyframe') errors.push(`Unexpected <${tag(key)}> in <keyframeAnimation>`);
        else {
          validateTimeAttribute(key, 'time', errors, true);
          if (attr(key, 'value') === undefined) errors.push('Missing value on <keyframe>');
          const interp = attr(key, 'interp');
          const curve = attr(key, 'curve');
          if (interp !== undefined && !['linear', 'ease', 'easeIn', 'easeOut'].includes(interp)) errors.push(`Invalid keyframe interp: ${interp}`);
          if (curve !== undefined && !['linear', 'smooth'].includes(curve)) errors.push(`Invalid keyframe curve: ${curve}`);
        }
      }
    } else validateTimeAttribute(item, 'duration', errors, true);
  }
}

function validateConnectedAsset(item: XmlNode, resources: Map<string, XmlNode>, errors: string[]) {
  const lane = attr(item, 'lane') ?? '';
  if (!/^[+-]?\d+$/.test(lane.trim())) errors.push(`Invalid connected <asset-clip> lane: ${lane}`);
  const ref = attr(item, 'ref');
  const asset = resources.get(ref ?? '');
  if (!asset || tag(asset) !== 'asset') errors.push(`Connected <asset-clip> requires an asset ref: ${ref ?? '(missing)'}`);
  // Connected offsets are signed parent-local coordinates, including legal prelaps.
  validateTimeAttribute(item, 'offset', errors);
  const sourceStart = validateTimeAttribute(item, 'start', errors);
  if (sourceStart && compare(sourceStart, ZERO) < 0 && !element(item, 'timeMap') &&
      !attr(asset, 'start')?.trim().startsWith('-')) {
    errors.push('Connected <asset-clip> source start is negative for a non-negative asset');
  }
}

export function validateXml(xml: string): Validation {
  try {
    return validateDocument(parseDocument(xml));
  } catch (error) {
    return { valid: false, errors: [(error as Error).message], warnings: [] };
  }
}
