import { attr, children, isStory, markerTags, tag } from './parser.js';
import type { XmlNode } from './parser.js';

export const videoAdjustmentHosts = new Set(['asset-clip', 'clip', 'ref-clip', 'sync-clip', 'video', 'title', 'live-drawing', 'mc-source']);
export const audioAdjustmentHosts = new Set([
  'asset-clip', 'clip', 'ref-clip', 'sync-clip', 'mc-clip', 'audio', 'audio-channel-source', 'audio-role-source',
]);
export const timeMapHosts = new Set(['asset-clip', 'clip', 'ref-clip', 'sync-clip', 'mc-clip', 'audio', 'video']);
export const anchorHosts = new Set([...timeMapHosts, 'gap', 'title', 'live-drawing']);

const intrinsicOrder = [
  'note', 'conform-rate', 'timeMap', 'object-tracker', 'adjust-crop', 'adjust-corners', 'adjust-conform',
  'adjust-transform', 'adjust-blend', 'adjust-stabilization', 'adjust-rollingShutter', 'adjust-360-transform',
  'adjust-reorient', 'adjust-orientation', 'adjust-cinematic', 'adjust-colorConform', 'adjust-stereo-3D',
  'adjust-volume', 'adjust-panner', 'mc-source',
];
const tailOrder = [
  'audio-channel-source', 'audio-role-source', 'sync-source', 'filter-video',
  'filter-audio', 'metadata', 'reserved',
];

export function storyChildOrder(parent: XmlNode, child: XmlNode): number | undefined {
  const name = tag(child);
  if (['param', 'text', 'text-style-def'].includes(name)) return -1;
  const intrinsic = intrinsicOrder.indexOf(name);
  if (intrinsic >= 0) return intrinsic;
  if (isStory(child) || name === 'spine' || name === 'caption') return intrinsicOrder.length;
  if (markerTags.has(name)) return intrinsicOrder.length + 1;
  // Masked and unmasked video filters may be interleaved.
  const tail = tailOrder.indexOf(name === 'filter-video-mask' ? 'filter-video' : name);
  if (tail >= 0) return intrinsicOrder.length + 2 + tail;
  // Audio enhancements precede volume and panner on audio component elements.
  if (['audio-channel-source', 'audio-role-source'].includes(tag(parent)) && name.startsWith('adjust-')) return -1;
  return undefined;
}

export function replaceStoryChild(parent: XmlNode, replacement: XmlNode) {
  const items = children(parent);
  const type = tag(replacement);
  for (let index = items.length - 1; index >= 0; index--) {
    if (tag(items[index] ?? {}) === type) items.splice(index, 1);
  }
  const rank = storyChildOrder(parent, replacement) ?? Infinity;
  const index = items.findIndex((item) => (storyChildOrder(parent, item) ?? -Infinity) > rank);
  items.splice(index < 0 ? items.length : index, 0, replacement);
}

export function supportsFrameSampling(method: string, version: string | undefined) {
  if (method === 'optical-flow-frc') return version === '1.12' || version === '1.13';
  return ['floor', 'nearest-neighbor', 'frame-blending', 'optical-flow-classic', 'optical-flow'].includes(method);
}

export const paramNamed = (adjustment: XmlNode | undefined, name: string) =>
  children(adjustment ?? {}).find((item) => tag(item) === 'param' && attr(item, 'name') === name);
