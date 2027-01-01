import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { dirname } from 'node:path';
import { z } from 'zod';
import { animateClips } from '../fcpxml/animation.js';
import { addBroll } from '../fcpxml/broll.js';
import { readXml, writeEdit } from '../fcpxml/io.js';
import { attr, getTimeline } from '../fcpxml/parser.js';
import { setSpeed } from '../fcpxml/speed.js';
import { toSeconds, parseTime } from '../time/rational.js';
import { editInput, index, path, register, seconds } from './register.js';

const indexes = z.array(index).min(1);
const positive = z.number().positive();
const position = z.tuple([z.number(), z.number()]);
const keyframe = z.strictObject({
  offsetSec: seconds,
  scale: z.tuple([z.number(), z.number()]).optional(),
  position: position.optional(),
  rotation: z.number().optional(),
  opacity: z.number().min(0).max(1).optional(),
}).refine(({ scale, position, rotation, opacity }) =>
  scale !== undefined || position !== undefined || rotation !== undefined || opacity !== undefined, 'Supply a keyframe value');

const animationInput = z.strictObject({
  ...editInput,
  clipIndices: indexes.optional(),
  allClips: z.boolean().optional(),
  preset: z.enum(['zoom_in', 'zoom_out', 'ken_burns', 'punch_in', 'pan', 'fade_in', 'fade_out', 'fade_in_out', 'custom']),
  startScale: positive.optional(), endScale: positive.optional(),
  startPosition: position.optional(), endPosition: position.optional(),
  startOffsetSec: seconds.optional(), endOffsetSec: seconds.optional(),
  scale: positive.optional(), position: position.optional(), alternate: z.boolean().optional(),
  fadeDurationSec: positive.optional(), applyTo: z.enum(['video', 'audio', 'both']).optional(),
  keyframes: z.array(keyframe).min(1).max(500).optional(),
}).refine(({ clipIndices, allClips }) => (clipIndices !== undefined) !== (allClips === true), 'Select clipIndices or allClips: true')
  .refine(({ preset, keyframes }) => (preset === 'custom') === (keyframes !== undefined), 'Provide keyframes only for custom animation');

const speedInput = z.strictObject({
  ...editInput,
  clipIndices: indexes,
  rate: positive.optional(),
  segments: z.array(z.strictObject({
    sourceDurationSec: positive, rate: positive, interp: z.enum(['linear', 'smooth2']).optional(),
  })).min(1).max(500).optional(),
  frameSampling: z.enum(['floor', 'frame-blending', 'optical-flow', 'optical-flow-frc']).optional(),
}).refine(({ rate, segments }) => (rate !== undefined) !== (segments !== undefined), 'Provide a rate or source-duration segments');

const overlay = z.strictObject({
  assetRef: z.string().min(1).optional(), mediaPath: path.optional(), mediaDurationSec: positive.optional(),
  timelineStartSec: seconds, durationSec: positive, sourceStartSec: seconds.optional(),
  lane: index.min(1).optional(), muteAudio: z.boolean().optional(), scale: positive.optional(), position: position.optional(),
  fadeSec: seconds.optional(), name: z.string().min(1).max(500).optional(),
}).refine(({ assetRef, mediaPath }) => (assetRef !== undefined) !== (mediaPath !== undefined), 'Provide assetRef or mediaPath');

export function motionTools(server: McpServer) {
  const localEdit = { openWorldHint: false };
  register(server, 'fcp_animate_clips', 'Apply a transform, fade or custom keyframes to primary clips. Keyframe offsets are clip-relative.', animationInput,
    async ({ path, projectIndex, inPlace, outputPath, ...options }) => {
      const source = await readXml(path);
      const changed = animateClips(getTimeline(source.document, projectIndex), options);
      return { ...await writeEdit(source, source.document, { inPlace, outputPath }), changed };
    }, localEdit);

  register(server, 'fcp_set_speed', 'Retime primary clips and ripple the spine. Provide a rate or segments covering the visible source.', speedInput,
    async ({ path, projectIndex, inPlace, outputPath, ...options }) => {
      const source = await readXml(path);
      const timeline = getTimeline(source.document, projectIndex);
      const { changed, removedTransitions } = setSpeed(timeline, attr(source.document.root, 'version'), options);
      const durationSec = toSeconds(parseTime(attr(timeline.sequence, 'duration') ?? '0s'));
      return { ...await writeEdit(source, source.document, { inPlace, outputPath }), changed, durationSec, removedTransitions: removedTransitions || undefined };
    }, localEdit);

  register(server, 'fcp_add_broll', 'Connect B-roll at project-relative seconds. Use a free positive lane. Lane 1 and muted audio are defaults.',
    z.strictObject({ ...editInput, placements: z.array(overlay).min(1).max(1000) }),
    async ({ path, projectIndex, placements, ...output }) => {
      const source = await readXml(path);
      const timeline = getTimeline(source.document, projectIndex);
      const result = await addBroll(source.document, timeline, dirname(source.xmlPath), placements);
      return { ...await writeEdit(source, source.document, output), ...result };
    }, localEdit);
}
