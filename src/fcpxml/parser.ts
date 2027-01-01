import { randomUUID } from 'node:crypto';
import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import { add, compare, formatTime, parseTime, subtract, timecode, toSeconds, ZERO } from '../time/rational.js';
import type { Rational } from '../time/rational.js';

export interface XmlNode {
  [key: string]: XmlNode[] | Record<string, string> | string | undefined;
  ':@'?: Record<string, string>;
}

export interface Document {
  nodes: XmlNode[];
  root: XmlNode;
}

export const attrs = (node: XmlNode) => node[':@'] ??= {};
export const attr = (node: XmlNode | undefined, key: string) => node?.[':@']?.[`@_${key}`];
export const tag = (node: XmlNode) => Object.keys(node).find((key) => key !== ':@') ?? '';
export const children = (node: XmlNode): XmlNode[] => {
  const value = node[tag(node)];
  return Array.isArray(value) ? value : [];
};
export const element = (node: XmlNode | undefined, name: string) => node && children(node).find((child) => tag(child) === name);
export const elements = (node: XmlNode | undefined, name: string) => node ? children(node).filter((child) => tag(child) === name) : [];

export function node(name: string, attributes: Record<string, string> = {}, content: XmlNode[] = []): XmlNode {
  return { [name]: content, ':@': Object.fromEntries(Object.entries(attributes).map(([key, value]) => [`@_${key}`, value])) };
}

export function* walk(nodes: XmlNode[]): Generator<XmlNode> {
  for (const item of nodes) {
    yield item;
    yield* walk(children(item));
  }
}

const options = { preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '@_' };
const parser = new XMLParser({
  ...options, parseTagValue: false, trimValues: false, commentPropName: '#comment', cdataPropName: '#cdata',
  maxNestedTags: 150,
});
const builder = new XMLBuilder({ ...options, commentPropName: '#comment', cdataPropName: '#cdata', suppressEmptyNode: true });

// The parser consumes DOCTYPE declarations. Keep the FCPXML declaration on the document tree explicitly.
const declarations = /<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>|<\?[^]*?\?>|<!DOCTYPE[^>]*>/g;

export function parseDocument(xml: string): Document {
  let doctype: string | undefined;
  const placeholderText = `fcp-ai-kit-doctype-${randomUUID()}`;
  const input = xml.replace(declarations, (declaration) => {
    if (!declaration.startsWith('<!DOCTYPE')) return declaration;
    if (doctype || !/^<!DOCTYPE\s+fcpxml\s*>$/.test(declaration)) {
      throw new Error('Expected a single <!DOCTYPE fcpxml> declaration without an external or internal subset');
    }
    doctype = declaration;
    return `<!--${placeholderText}-->`;
  });
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`Malformed XML at line ${valid.err.line}: ${valid.err.msg}`);
  const nodes = parser.parse(input) as XmlNode[];
  if (doctype) {
    // The placeholder can only identify the declaration when outside the root.
    const placeholder = nodes.find((entry) => tag(entry) === '#comment' && children(entry)[0]?.['#text'] === placeholderText);
    if (!placeholder) throw new Error('DOCTYPE must be outside the root element');
    delete placeholder['#comment'];
    placeholder['#doctype'] = doctype;
  }
  const roots = nodes.filter((item) => !/^[?#]/.test(tag(item)));
  const root = roots[0];
  if (roots.length !== 1 || !root || tag(root) !== 'fcpxml') throw new Error('Expected a single <fcpxml> root element');
  return { nodes, root };
}

export function serializeDocument(document: Document): string {
  return document.nodes.map((item) => item['#doctype'] ?? builder.build([item])).join('\n').trimEnd() + '\n';
}

export function resourceMap(document: Document): Map<string, XmlNode> {
  const resources = element(document.root, 'resources');
  return new Map(children(resources ?? {}).flatMap((item) => {
    const id = attr(item, 'id');
    return id ? [[id, item] as const] : [];
  }));
}

export const storyTags = new Set([
  'asset-clip', 'clip', 'gap', 'mc-clip', 'sync-clip', 'title', 'ref-clip', 'audio', 'video', 'audition', 'live-drawing',
]);
export const isStory = (item: XmlNode) => storyTags.has(tag(item));
export const selectedStory = (item: XmlNode) => tag(item) === 'audition' ? children(item).find(isStory) ?? item : item;
export const isSpineItem = (item: XmlNode) => isStory(item) || tag(item) === 'transition';
export const spineItems = (spine: XmlNode) => children(spine).filter(isSpineItem);
export const markerTags = new Set(['marker', 'chapter-marker', 'rating', 'keyword', 'analysis-marker', 'hidden-clip-marker']);

export function clipDuration(item: XmlNode, resources: Map<string, XmlNode>): Rational {
  const explicit = attr(item, 'duration');
  if (explicit !== undefined) return parseTime(explicit);
  if (tag(item) === 'audition') {
    const selected = children(item).find(isStory);
    if (selected) return clipDuration(selected, resources);
  }
  if (tag(item) === 'asset-clip') {
    const implicit = attr(resources.get(attr(item, 'ref') ?? ''), 'duration');
    if (implicit !== undefined) return parseTime(implicit);
  }
  throw new Error(`Missing duration for <${tag(item)}>`);
}

export function clipStart(item: XmlNode, resources: Map<string, XmlNode>): Rational {
  item = selectedStory(item);
  return parseTime(attr(item, 'start') ??
    (tag(item) === 'asset-clip' ? attr(resources.get(attr(item, 'ref') ?? ''), 'start') : undefined) ?? '0s');
}

export function assertAssetRange(asset: XmlNode, start: Rational, end: Rational) {
  const origin = parseTime(attr(asset, 'start') ?? '0s');
  const length = parseTime(attr(asset, 'duration') ?? '0s');
  // Still and offline assets can have a zero or unspecified media duration.
  if (compare(start, origin) < 0 || (compare(length, ZERO) > 0 && compare(end, add(origin, length)) > 0)) {
    throw new Error(`Source range ${formatTime(start)}–${formatTime(end)} does not fit asset ${attr(asset, 'id')}`);
  }
}

export interface Timeline {
  project: XmlNode;
  sequence: XmlNode;
  spine: XmlNode;
  origin: Rational;
  frameDuration: Rational;
  resources: Map<string, XmlNode>;
}

export const projects = (document: Document) => [...walk(children(document.root))].filter((item) => tag(item) === 'project');

export function getTimeline(document: Document, index = 0): Timeline {
  const project = projects(document)[index];
  const sequence = element(project, 'sequence');
  const spine = element(sequence, 'spine');
  if (!project || !sequence || !spine) throw new Error(`Project ${index} has no timeline spine`);
  const resources = resourceMap(document);
  const format = resources.get(attr(spine, 'format') ?? attr(sequence, 'format') ?? '');
  const frame = attr(format, 'frameDuration');
  if (frame === undefined) throw new Error(`Project ${index} has no format with a frame duration`);
  const frameDuration = parseTime(frame);
  if (compare(frameDuration, ZERO) <= 0) throw new Error('Frame duration must be positive');
  return { project, sequence, spine, origin: parseTime(attr(sequence, 'tcStart') ?? '0s'), frameDuration, resources };
}

export function summarizeTimeline(timeline: Timeline, window?: { start: number; limit: number }) {
  const { spine, sequence, origin, frameDuration, resources } = timeline;
  const duration = parseTime(attr(sequence, 'duration') ?? '0s');
  const items = spineItems(spine);
  const primary = items.filter(isStory);
  let fallbackOffset = origin;
  const spineSummary = primary.map((item, clipIndex) => {
    const length = clipDuration(item, resources);
    const offset = parseTime(attr(item, 'offset') ?? formatTime(fallbackOffset));
    fallbackOffset = add(offset, length);
    const start = clipStart(item, resources);
    const offsetSec = toSeconds(subtract(offset, origin));
    const active = selectedStory(item);
    const adjustments = children(active).filter((child) => ['adjust-transform', 'adjust-blend', 'adjust-volume'].includes(tag(child)));
    const broll = elements(active, 'asset-clip').filter((child) => Number(attr(child, 'lane')) > 0).length;
    return {
      clipIndex, type: tag(item), name: attr(item, 'name'), ref: attr(item, 'ref'),
      offsetSec, durationSec: toSeconds(length), startSec: toSeconds(start),
      transform: element(active, 'adjust-transform') ? true : undefined,
      animated: [...walk(adjustments)].some((child) => tag(child) === 'keyframe') ? true : undefined,
      retimed: element(active, 'timeMap') ? true : undefined,
      broll: broll || undefined,
      markers: children(active).filter((child) => ['marker', 'chapter-marker'].includes(tag(child))).map((marker) => ({
        type: tag(marker),
        label: attr(marker, 'value'),
        note: attr(marker, 'note'),
        timeSec: offsetSec + toSeconds(subtract(parseTime(attr(marker, 'start') ?? '0s'), start)),
        completed: attr(marker, 'completed'),
      })),
    };
  });
  return {
    fps: 1 / toSeconds(frameDuration), frameDuration: formatTime(frameDuration), durationSec: toSeconds(duration),
    timecode: timecode(duration, frameDuration),
    clipCount: primary.length,
    spine: window ? spineSummary.slice(window.start, window.start + window.limit) : spineSummary,
    transitions: items.filter((item) => tag(item) === 'transition').map((item) => ({
      name: attr(item, 'name'),
      offsetSec: attr(item, 'offset') === undefined ? undefined : toSeconds(subtract(parseTime(attr(item, 'offset') ?? '0s'), origin)),
      durationSec: toSeconds(clipDuration(item, resources)),
    })),
  };
}
