import { dirname } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { placements, rangeWithinClip, replaceSpine, sliceClip } from '../fcpxml/editor.js';
import { readXml, writeEdit } from '../fcpxml/io.js';
import { clipDuration, getTimeline } from '../fcpxml/parser.js';
import type { XmlNode } from '../fcpxml/parser.js';
import { detectSilence, getClipMedia } from '../media/silence.js';
import { compare, fromSeconds, toSeconds, ZERO } from '../time/rational.js';
import { editInput, index, path, readOnly, register } from './register.js';

const silenceOptions = {
  thresholdDb: z.number().min(-120).max(0).optional(),
  minDurationSec: z.number().positive().optional(),
  paddingSec: z.number().nonnegative().optional(),
};

export function silenceTools(server: McpServer) {
  const detectInput = z.strictObject({
    ...silenceOptions, mediaPath: path.optional(), path: path.optional(), projectIndex: index.optional(), clipIndex: index.optional(),
  }).refine(({ mediaPath, path, clipIndex, projectIndex }) =>
    mediaPath !== undefined ? path === undefined && clipIndex === undefined && projectIndex === undefined
      : path !== undefined && clipIndex !== undefined, 'Provide mediaPath or path and clipIndex');

  register(server, 'fcp_detect_silence', 'Analyze a local media file or one timeline clip. Times are relative to the analyzed range.', detectInput, async (args) => {
    if (args.mediaPath) return detectSilence(args.mediaPath, args);
    if (args.path === undefined || args.clipIndex === undefined) throw new Error('Provide path and clipIndex');
    const source = await readXml(args.path);
    const timeline = getTimeline(source.document, args.projectIndex);
    const placement = placements(timeline)[args.clipIndex];
    if (!placement) throw new Error(`Invalid clip index: ${args.clipIndex}`);
    const media = getClipMedia(timeline, placement, dirname(source.xmlPath));
    if ('skipped' in media) throw new Error(media.skipped);
    return detectSilence(media.path, { ...args, startSec: media.startSec, durationSec: toSeconds(placement.duration) });
  }, readOnly);

  register(server, 'fcp_remove_silence', 'Remove silence from selected clips or the storyline and save validated FCPXML.', z.strictObject({
    ...editInput, ...silenceOptions, clipIndices: z.array(index).min(1).optional(),
  }), async ({ path, projectIndex, clipIndices, outputPath, inPlace, ...options }) => {
    const source = await readXml(path);
    const timeline = getTimeline(source.document, projectIndex);
    const placed = placements(timeline);
    const chosen = clipIndices ? new Set(clipIndices) : undefined;
    for (const clipIndex of chosen ?? []) {
      if (!placed[clipIndex]) throw new Error(`Invalid clip index: ${clipIndex}`);
    }
    const result: XmlNode[] = [];
    const skipped: { clipIndex: number; reason: string }[] = [];
    let removedSec = 0;
    let analyzed = 0;
    for (const [clipIndex, placement] of placed.entries()) {
      if (chosen && !chosen.has(clipIndex)) {
        result.push(placement.item);
        continue;
      }
      const media = getClipMedia(timeline, placement, dirname(source.xmlPath));
      if ('skipped' in media) {
        result.push(placement.item);
        skipped.push({ clipIndex, reason: media.skipped });
        continue;
      }
      const length = toSeconds(placement.duration);
      if (length <= 0) {
        result.push(placement.item);
        skipped.push({ clipIndex, reason: 'Clip has no duration' });
        continue;
      }
      const detection = await detectSilence(media.path, { ...options, startSec: media.startSec, durationSec: length });
      analyzed++;
      if (detection.totalRemovedSec <= 0) {
        result.push(placement.item);
        continue;
      }
      let kept = 0;
      const segments: XmlNode[] = [];
      for (const { startSec, endSec } of detection.keepSegments) {
        const end = endSec === length ? placement.duration : fromSeconds(endSec);
        const range = rangeWithinClip(timeline, placement.duration, fromSeconds(startSec), end);
        if (compare(range.start, range.end) >= 0) continue;
        if (compare(range.start, ZERO) === 0 && compare(range.end, placement.duration) === 0) {
          segments.push(placement.item);
          kept = length;
          break;
        }
        const item = sliceClip(timeline, placement.item, range.start, range.end);
        segments.push(item);
        kept += toSeconds(clipDuration(item, timeline.resources));
      }
      result.push(...segments);
      removedSec += Math.max(0, length - kept);
    }
    if (analyzed === 0) return { ok: false, error: 'No eligible audio clips were analyzed', skipped };
    replaceSpine(timeline, result);
    return { ...await writeEdit(source, source.document, { outputPath, inPlace }), analyzed, removedSec, skipped };
  }, { openWorldHint: false });
}
