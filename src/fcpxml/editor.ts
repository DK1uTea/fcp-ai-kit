import { randomUUID } from 'node:crypto';
import {
  add, clamp, compare, formatTime, frameTime, frames, fromSeconds, max, min, parseTime, snap, subtract, ZERO,
} from '../time/rational.js';
import type { Rational } from '../time/rational.js';
import {
  attr, attrs, children, clipDuration, clipStart, element, getTimeline, isSpineItem, isStory, markerTags, node, spineItems, tag, walk,
} from './parser.js';
import type { Document, Timeline, XmlNode } from './parser.js';

export interface Placement {
  item: XmlNode;
  offset: Rational;
  duration: Rational;
  start: Rational;
}

export function placements(timeline: Timeline): Placement[] {
  let cursor = timeline.origin;
  return children(timeline.spine).filter(isStory).map((item) => {
    const offset = parseTime(attr(item, 'offset') ?? formatTime(cursor));
    const duration = clipDuration(item, timeline.resources);
    cursor = add(offset, duration);
    return { item, offset, duration, start: clipStart(item, timeline.resources) };
  });
}

const tailTags = new Set(['audio-channel-source', 'audio-role-source', 'sync-source', 'filter-video', 'filter-video-mask', 'filter-audio', 'metadata', 'reserved']);

export function insertAnnotation(parent: XmlNode, annotation: XmlNode, anchor = false) {
  const items = children(parent);
  const index = items.findIndex((item) => tailTags.has(tag(item)) || (anchor && markerTags.has(tag(item))));
  items.splice(index < 0 ? items.length : index, 0, annotation);
}

function cloneStory(item: XmlNode): XmlNode {
  const copy = structuredClone(item);
  const nodes = [...walk([copy])];
  const ids = new Map<string, string>();
  for (const entry of nodes) {
    const id = attr(entry, 'id');
    if (id) {
      const replacement = `fcp-${randomUUID()}`;
      ids.set(id, replacement);
      attrs(entry)['@_id'] = replacement;
    }
  }
  for (const entry of nodes) {
    const replacement = ids.get(attr(entry, 'ref') ?? '');
    if (replacement) attrs(entry)['@_ref'] = replacement;
  }
  return copy;
}

function trimChildren(item: XmlNode, start: Rational, end: Rational, trimEnd: boolean, timeline: Timeline) {
  const content = children(item);
  for (let index = content.length - 1; index >= 0; index--) {
    const child = content[index];
    if (!child) continue;
    if (markerTags.has(tag(child)) && attr(child, 'start') !== undefined) {
      const markerStart = parseTime(attr(child, 'start') ?? '0s');
      const duration = parseTime(attr(child, 'duration') ?? '0s');
      const markerEnd = add(markerStart, duration);
      if (compare(markerStart, end) >= 0 ||
          (compare(markerStart, start) < 0 && compare(markerEnd, start) <= 0)) {
        content.splice(index, 1);
      } else if (compare(duration, ZERO) > 0) {
        const clippedStart = max(markerStart, start);
        attrs(child)['@_start'] = formatTime(clippedStart);
        attrs(child)['@_duration'] = formatTime(subtract(min(markerEnd, end), clippedStart));
      }
    } else if (attr(child, 'lane') && attr(child, 'lane') !== '0' && attr(child, 'offset') !== undefined) {
      const offset = parseTime(attr(child, 'offset') ?? '0s');
      if (compare(offset, end) >= 0) {
        content.splice(index, 1);
        continue;
      }
      const explicit = attr(child, 'duration');
      const duration = explicit ? parseTime(explicit) :
        isStory(child) ? clipDuration(child, timeline.resources) : undefined;
      if (duration === undefined) {
        if (compare(offset, start) < 0) throw new Error(`Trim would move the anchor of a complex connected <${tag(child)}>`);
        continue;
      }
      const childEnd = add(offset, duration);
      if (compare(childEnd, start) <= 0) {
        content.splice(index, 1);
        continue;
      }
      // Keep a connected tail where the host's end survives the edit.
      const newOffset = max(start, offset);
      const newEnd = trimEnd ? min(end, childEnd) : childEnd;
      if (compare(newOffset, offset) !== 0 || compare(newEnd, childEnd) !== 0) {
        trimStory(child, subtract(newOffset, offset), subtract(newEnd, offset), duration, timeline);
        attrs(child)['@_offset'] = formatTime(newOffset);
      }
    }
  }
}

export function sliceClip(timeline: Timeline, item: XmlNode, start: Rational, end: Rational, label?: string): XmlNode {
  const duration = clipDuration(item, timeline.resources);
  if (compare(start, ZERO) < 0 || compare(end, duration) > 0 || compare(start, end) >= 0) {
    throw new Error('Clip range must span at least one frame inside the clip');
  }
  const copy = cloneStory(item);
  if (label !== undefined) {
    const markerHost = tag(copy) === 'audition' ? children(copy).find(isStory) : copy;
    if (markerHost) {
      const markerStart = add(clipStart(markerHost, timeline.resources), start);
      insertAnnotation(markerHost, node('marker', { value: label, start: formatTime(markerStart) }));
    }
  }
  if (compare(start, ZERO) === 0 && compare(end, duration) === 0) return copy;
  trimStory(copy, start, end, duration, timeline);
  return copy;
}

function trimStory(item: XmlNode, start: Rational, end: Rational, duration: Rational, timeline: Timeline) {
  if (element(item, 'timeMap') || ['audition', 'spine'].includes(tag(item))) {
    throw new Error(`Partial edits require a linear clip: <${tag(item)}>`);
  }

  const originalStart = clipStart(item, timeline.resources);
  const sourceStart = add(originalStart, start);
  const sourceEnd = add(originalStart, end);
  const timing = attrs(item);
  timing['@_start'] = formatTime(sourceStart);
  timing['@_duration'] = formatTime(subtract(end, start));

  const audioStart = attr(item, 'audioStart');
  const audioDuration = attr(item, 'audioDuration');
  if (audioStart || audioDuration) {
    const oldAudioStart = audioStart ? parseTime(audioStart) : originalStart;
    const oldAudioEnd = add(oldAudioStart, audioDuration ? parseTime(audioDuration) : duration);
    const newAudioStart = compare(start, ZERO) === 0 ? oldAudioStart : max(oldAudioStart, sourceStart);
    const newAudioEnd = compare(end, duration) === 0 ? oldAudioEnd : min(oldAudioEnd, sourceEnd);
    if (compare(newAudioEnd, newAudioStart) <= 0) throw new Error('Trim would remove the full audio range of a split edit');
    timing['@_audioStart'] = formatTime(newAudioStart);
    timing['@_audioDuration'] = formatTime(subtract(newAudioEnd, newAudioStart));
  }

  trimChildren(item, sourceStart, sourceEnd, compare(end, duration) < 0, timeline);
}

interface Transition {
  item: XmlNode;
  left?: XmlNode;
  right?: XmlNode;
  lead: Rational;
}

function transitionLead(duration: Rational, frame: Rational): Rational {
  return frameTime(frames(duration, frame) / 2n, frame);
}

export function readTransitions(timeline: Timeline): Transition[] {
  const items = spineItems(timeline.spine);
  const primary = placements(timeline);
  let cut = 0;
  return items.flatMap((item) => {
    if (isStory(item)) {
      cut++;
      return [];
    }
    const left = primary[cut - 1];
    const right = primary[cut];
    const boundary = right?.offset ?? (left ? add(left.offset, left.duration) : timeline.origin);
    const offset = attr(item, 'offset');
    const duration = clipDuration(item, timeline.resources);
    const lead = offset === undefined
      ? left ? right ? transitionLead(duration, timeline.frameDuration) : duration : ZERO
      : subtract(boundary, parseTime(offset));
    return [{ item, left: left?.item, right: right?.item, lead }];
  });
}

export function replaceSpine(timeline: Timeline, primary: XmlNode[], transitions = readTransitions(timeline)) {
  const atCut = new Map(transitions.map((transition) => [transition.right, transition]));
  const ordered: XmlNode[] = [];
  let cursor = timeline.origin;
  let lastTransitionEnd = timeline.origin;

  function placeTransition(left?: XmlNode, right?: XmlNode) {
    const transition = atCut.get(right);
    if (!transition || transition.left !== left) return;
    const duration = clipDuration(transition.item, timeline.resources);
    const begin = subtract(cursor, transition.lead);
    const end = add(begin, duration);
    const leftStart = left ? subtract(cursor, clipDuration(left, timeline.resources)) : cursor;
    const rightEnd = right ? add(cursor, clipDuration(right, timeline.resources)) : cursor;
    if (compare(begin, max(leftStart, lastTransitionEnd)) < 0 || compare(end, rightEnd) > 0) return;
    attrs(transition.item)['@_offset'] = formatTime(begin);
    ordered.push(transition.item);
    lastTransitionEnd = end;
  }

  primary.forEach((item, index) => {
    placeTransition(primary[index - 1], item);
    attrs(item)['@_offset'] = formatTime(cursor);
    ordered.push(item);
    cursor = add(cursor, clipDuration(item, timeline.resources));
  });
  if (primary.length > 0) placeTransition(primary.at(-1));
  let index = 0;
  const updated = children(timeline.spine).flatMap((item) => {
    if (!isSpineItem(item)) return [item];
    const replacement = ordered[index++];
    return replacement ? [replacement] : [];
  });
  updated.push(...ordered.slice(index));
  timeline.spine.spine = updated;
  attrs(timeline.sequence)['@_duration'] = formatTime(subtract(cursor, timeline.origin));
}

export type EditOperation =
  | { action: 'delete' | 'keep_only' | 'reorder'; clipIndices: number[] }
  | { action: 'trim_start' | 'trim_end' | 'split_at'; clipIndex: number; seconds: number };

export function atIndex<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Invalid clip index: ${index}`);
  return item;
}

export function batchEdit(timeline: Timeline, operations: EditOperation[]) {
  let primary = placements(timeline).map(({ item }) => item);
  const transitions = readTransitions(timeline);

  for (const operation of operations) {
    if ('clipIndices' in operation) {
      const selected = operation.clipIndices.map((index) => atIndex(primary, index));
      const unique = new Set(selected);
      if (unique.size !== selected.length) throw new Error('Clip indices must be unique within an operation');
      if (operation.action === 'reorder') {
        if (selected.length !== primary.length) throw new Error('Reorder requires every clip index exactly once');
        primary = selected;
      } else {
        primary = primary.filter((item) => unique.has(item) === (operation.action === 'keep_only'));
      }
      continue;
    }

    const item = atIndex(primary, operation.clipIndex);
    const duration = clipDuration(item, timeline.resources);
    const point = snap(fromSeconds(operation.seconds), timeline.frameDuration);
    if (compare(point, ZERO) <= 0 || compare(point, duration) >= 0) {
      throw new Error(`Edit point must fall inside clip ${operation.clipIndex} after frame snapping`);
    }
    const replacements = operation.action === 'trim_start' ? [sliceClip(timeline, item, point, duration)]
      : operation.action === 'trim_end' ? [sliceClip(timeline, item, ZERO, subtract(duration, point))]
      : [sliceClip(timeline, item, ZERO, point), sliceClip(timeline, item, point, duration)];
    if (operation.action !== 'trim_end') {
      transitions.filter((transition) => transition.left === item).forEach((transition) => { transition.left = replacements.at(-1); });
    }
    if (operation.action !== 'trim_start') {
      transitions.filter((transition) => transition.right === item).forEach((transition) => { transition.right = replacements[0]; });
    }
    primary.splice(operation.clipIndex, 1, ...replacements);
  }

  replaceSpine(timeline, primary, transitions);
}

export interface KeepRange { clipIndex?: number; startSec: number; endSec: number; label?: string }

export function rangeWithinClip(timeline: Timeline, duration: Rational, start: Rational, end: Rational) {
  return {
    start: clamp(snap(start, timeline.frameDuration), ZERO, duration),
    end: compare(end, duration) === 0 ? duration : clamp(snap(end, timeline.frameDuration), ZERO, duration),
  };
}

export function roughCut(document: Document, projectIndex: number, ranges: KeepRange[], name?: string): Document {
  const timeline = getTimeline(document, projectIndex);
  const placed = placements(timeline);
  const primary: XmlNode[] = [];
  const projectDuration = parseTime(attr(timeline.sequence, 'duration') ?? '0s');
  for (const range of ranges) {
    const start = fromSeconds(range.startSec);
    const end = fromSeconds(range.endSec);
    const targets = range.clipIndex === undefined ? placed : [atIndex(placed, range.clipIndex)];
    const limit = range.clipIndex === undefined ? projectDuration : (targets[0]?.duration ?? ZERO);
    // Round externally supplied seconds onto the project grid before checking the endpoint.
    if (compare(start, end) >= 0 || compare(snap(end, timeline.frameDuration), snap(limit, timeline.frameDuration)) > 0) {
      throw new Error('Keep range is outside the selected timeline or clip');
    }
    let added = false;
    for (const placement of targets) {
      const offset = range.clipIndex === undefined ? subtract(placement.offset, timeline.origin) : ZERO;
      const { start: a, end: b } = rangeWithinClip(timeline, placement.duration, subtract(start, offset), subtract(end, offset));
      if (compare(a, b) >= 0) continue;
      primary.push(sliceClip(timeline, placement.item, a, b, added ? undefined : range.label));
      added = true;
    }
    if (!added) throw new Error('Keep range does not span a frame on the timeline');
  }

  const copy = structuredClone(document);
  const resources = element(copy.root, 'resources');
  const spine = node('spine', attr(timeline.spine, 'format') ? { format: attr(timeline.spine, 'format') ?? '' } : {});
  const sequence = { sequence: [spine], ':@': { ...timeline.sequence[':@'], '@_tcStart': '0s' } };
  const project = node('project', { name: name ?? `${attr(timeline.project, 'name') ?? 'Project'} Rough Cut` }, [sequence]);
  copy.root.fcpxml = resources ? [resources, project] : [project];
  replaceSpine({ ...timeline, project, sequence, spine, origin: ZERO }, primary, []);
  return copy;
}

export function ensureEffect(document: Document, name: string, uid?: string): string {
  let resources = element(document.root, 'resources');
  if (!resources) {
    resources = node('resources');
    const root = children(document.root);
    const options = root.findIndex((item) => tag(item) === 'import-options');
    root.splice(options + 1, 0, resources);
  }
  const existing = children(resources).find((item) => tag(item) === 'effect' &&
    (uid ? attr(item, 'uid') === uid : attr(item, 'name') === name));
  const currentId = attr(existing, 'id');
  if (currentId) return currentId;
  if (!uid) throw new Error(`Effect "${name}" is not in this FCPXML. Supply its Final Cut Pro effect UID.`);
  const used = new Set([...walk(children(document.root))].map((item) => attr(item, 'id')));
  let index = 1;
  while (used.has(`r${index}`)) index++;
  const id = `r${index}`;
  children(resources).push(node('effect', { id, name, uid }));
  return id;
}

export function insertTransitions(
  document: Document, timeline: Timeline,
  { cutIndices, name = 'Cross Dissolve', uid, durationSec = 1 }: {
    cutIndices?: number[]; name?: string; uid?: string; durationSec?: number;
  },
): number {
  const primary = placements(timeline);
  const transitions = readTransitions(timeline);
  const cuts = cutIndices ?? primary.slice(1).flatMap((right, index) =>
    tag(right.item) === 'gap' || tag(primary[index]?.item ?? {}) === 'gap' ? [] : [index + 1]);
  const duration = snap(fromSeconds(durationSec), timeline.frameDuration);
  if (cuts.length === 0) return 0;
  if (compare(duration, ZERO) <= 0) throw new Error('Transition duration must span at least one frame');
  const lead = transitionLead(duration, timeline.frameDuration);
  const tail = subtract(duration, lead);
  const ref = ensureEffect(document, name, uid ?? (name === 'Cross Dissolve' ? 'FxPlug:4731E73A-8DAC-4113-9A30-AE85B1761265' : undefined));
  let added = 0;
  for (const index of new Set(cuts)) {
    const left = atIndex(primary, index - 1);
    const right = atIndex(primary, index);
    if (transitions.some((transition) => transition.right === right.item)) continue;
    if (compare(lead, left.duration) > 0 || compare(tail, right.duration) > 0) {
      throw new Error(`Transition is too long for cut before clip ${index}`);
    }
    const offset = subtract(add(left.offset, left.duration), lead);
    const end = add(offset, duration);
    const overlaps = transitions.some((transition) => {
      const rightSide = primary.find(({ item }) => item === transition.right);
      const leftSide = primary.find(({ item }) => item === transition.left);
      const cut = rightSide?.offset ?? (leftSide ? add(leftSide.offset, leftSide.duration) : timeline.origin);
      const start = subtract(cut, transition.lead);
      return compare(start, end) < 0 && compare(offset, add(start, clipDuration(transition.item, timeline.resources))) < 0;
    });
    if (overlaps) throw new Error(`Transition at clip ${index} overlaps another transition`);
    const item = node('transition', { name, duration: formatTime(duration) }, [node('filter-video', { ref, name })]);
    transitions.push({ item, left: left.item, right: right.item, lead });
    added++;
  }

  replaceSpine(timeline, primary.map(({ item }) => item), transitions);
  return added;
}

export interface TimelineMarker {
  timeSec: number;
  label: string;
  note?: string;
  kind?: 'standard' | 'chapter' | 'todo';
  completed?: boolean;
}

export function addMarkers(timeline: Timeline, markers: TimelineMarker[]) {
  const primary = placements(timeline);
  for (const marker of markers) {
    const point = add(timeline.origin, snap(fromSeconds(marker.timeSec), timeline.frameDuration));
    const host = primary.find(({ offset, duration }) => compare(point, offset) >= 0 && compare(point, add(offset, duration)) < 0);
    if (!host) throw new Error(`No clip at ${marker.timeSec} seconds after frame snapping`);
    const target = tag(host.item) === 'audition' ? children(host.item).find(isStory) : host.item;
    if (!target) throw new Error('Audition has no active item');
    const data: Record<string, string> = {
      start: formatTime(add(clipStart(target, timeline.resources), subtract(point, host.offset))),
      duration: formatTime(min(timeline.frameDuration, subtract(add(host.offset, host.duration), point))),
      value: marker.label,
    };
    if (marker.note !== undefined) data.note = marker.note;
    if (marker.kind === 'todo') data.completed = marker.completed ? '1' : '0';
    if (marker.kind === 'chapter') data.posterOffset = '0s';
    insertAnnotation(target, node(marker.kind === 'chapter' ? 'chapter-marker' : 'marker', data));
  }
  return markers.length;
}
