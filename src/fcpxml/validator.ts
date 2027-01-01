import { add, compare, formatTime, frames, frameTime, parseTime, rational, snap, subtract, ZERO } from '../time/rational.js';
import { attr, children, clipDuration, element, isStory, parseDocument, resourceMap, spineItems, tag, walk } from './parser.js';
import type { Document, XmlNode } from './parser.js';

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

export function validateXml(xml: string): Validation {
  try {
    return validateDocument(parseDocument(xml));
  } catch (error) {
    return { valid: false, errors: [(error as Error).message], warnings: [] };
  }
}
