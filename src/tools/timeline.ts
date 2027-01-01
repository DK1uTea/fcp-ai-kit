import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { fileExists } from '../fs.js';
import { createBackup, listBackups, restoreBackup } from '../fcpxml/backup.js';
import { readXml, resolveXmlPath, writeEdit } from '../fcpxml/io.js';
import { addMarkers, batchEdit, insertTransitions, roughCut } from '../fcpxml/editor.js';
import { attr, getTimeline, projects, resourceMap, spineItems, summarizeTimeline, tag } from '../fcpxml/parser.js';
import { validateDocument, validateXml } from '../fcpxml/validator.js';
import { assetSource, resolveMediaPath } from '../media/silence.js';
import { MAC_ONLY, openInFinalCut } from '../macos/applescript.js';
import { addSubtitles, parseSrt } from '../subtitles/srt.js';
import { toSeconds, parseTime } from '../time/rational.js';
import { editInput, index, page, path, readOnly, register, seconds, timelineInput } from './register.js';

const indexes = z.array(index).min(1);
const name = z.string().min(1).max(500);
const positiveSec = z.number().positive();
const actionList = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('delete'), clipIndices: indexes }),
  z.strictObject({ action: z.literal('keep_only'), clipIndices: indexes }),
  z.strictObject({ action: z.literal('reorder'), clipIndices: indexes }),
  z.strictObject({ action: z.literal('trim_start'), clipIndex: index, seconds: positiveSec }),
  z.strictObject({ action: z.literal('trim_end'), clipIndex: index, seconds: positiveSec }),
  z.strictObject({ action: z.literal('split_at'), clipIndex: index, seconds: positiveSec }),
]);
const marker = z.strictObject({
  timeSec: seconds, label: name, note: z.string().max(4000).optional(),
  kind: z.enum(['standard', 'chapter', 'todo']).optional(), completed: z.boolean().optional(),
});
const caption = z.strictObject({ startSec: seconds, endSec: positiveSec, text: z.string().min(1).max(16000) });
const keepRange = z.strictObject({
  clipIndex: index.optional(), startSec: seconds, endSec: positiveSec, label: name.optional(),
});
const backupInput = z.strictObject({
  path, action: z.enum(['list', 'restore']), backupId: z.string().min(1).optional(), ...page,
}).refine(({ action, backupId }) => (action === 'restore') === (backupId !== undefined), 'backupId is required only for restore');

function counts(timeline: ReturnType<typeof getTimeline>) {
  const items = spineItems(timeline.spine);
  const transitions = items.filter((item) => tag(item) === 'transition').length;
  return {
    clipCount: items.length - transitions,
    transitions,
    durationSec: toSeconds(parseTime(attr(timeline.sequence, 'duration') ?? '0s')),
  };
}

export function timelineTools(server: McpServer) {
  register(server, 'fcp_inspect_timeline', 'Summarize paged spine items, markers, transitions, motion, speed, and overlays.', z.strictObject({
    ...timelineInput, ...page,
  }), async ({ path, projectIndex, start, limit }) => {
    const { document } = await readXml(path);
    const listing = projects(document).map((project, projectIndex) => ({ projectIndex, name: attr(project, 'name') }));
    const timeline = listing.length ? summarizeTimeline(getTimeline(document, projectIndex), { start, limit }) : undefined;
    return { version: attr(document.root, 'version'), projects: listing, projectIndex: timeline ? projectIndex : undefined, timeline };
  }, readOnly);

  register(server, 'fcp_list_assets', 'Page through media assets, decoded local paths, and file availability.', z.strictObject({ path, ...page }), async ({ path, start, limit }) => {
    const { document, xmlPath } = await readXml(path);
    const all = [...resourceMap(document).entries()].filter(([, item]) => tag(item) === 'asset');
    const assets = await Promise.all(all.slice(start, start + limit).map(async ([id, item]) => {
      const src = assetSource(item);
      const media = src ? resolveMediaPath(src, dirname(xmlPath)) : undefined;
      const duration = attr(item, 'duration');
      return {
        id, name: attr(item, 'name'), path: media ?? null,
        durationSec: duration === undefined ? null : toSeconds(parseTime(duration)),
        hasVideo: attr(item, 'hasVideo') === '1', hasAudio: attr(item, 'hasAudio') === '1',
        existsOnDisk: media ? await fileExists(media) : false,
      };
    }));
    return { total: all.length, start, assets };
  }, readOnly);

  register(server, 'fcp_validate_fcpxml', 'Check FCPXML structure, resources, spine timing, keyframes, retimes, and connected clips.', z.strictObject({ path }), async ({ path }) => {
    const location = await resolveXmlPath(path);
    return { ...validateXml(await readFile(location.xmlPath, 'utf8')) };
  }, readOnly);

  register(server, 'fcp_import_to_fcp', 'Validate, back up, and open FCPXML in Final Cut Pro on macOS.', z.strictObject({ path }), async ({ path }) => {
    if (process.platform !== 'darwin') return { ok: false, error: MAC_ONLY };
    const source = await readXml(path);
    const validation = validateDocument(source.document);
    if (!validation.valid) return { ok: false, ...validation };
    const backupPath = await createBackup(source);
    await openInFinalCut(source.inputPath);
    return { ok: true, path: source.inputPath, backupPath, warnings: validation.warnings };
  }, { destructiveHint: false, openWorldHint: false });

  register(server, 'fcp_backup_manage', 'List backup snapshots or restore one by ID, saving the current FCPXML first.', backupInput, async (args) => {
    const location = await resolveXmlPath(args.path, true);
    if (args.backupId) return restoreBackup(location, args.backupId);
    const backups = await listBackups(location);
    return { total: backups.length, backups: backups.slice(args.start, args.start + args.limit) };
  }, { openWorldHint: false });

  register(server, 'fcp_cut_and_trim', 'Batch delete, keep, trim, split, or reorder. Indices update after each operation.', z.strictObject({
    ...editInput, operations: z.array(actionList).min(1).max(1000),
  }), async ({ path, projectIndex, operations, ...output }) => {
    const source = await readXml(path);
    const timeline = getTimeline(source.document, projectIndex);
    const before = counts(timeline);
    batchEdit(timeline, operations);
    return { ...await writeEdit(source, source.document, output), before, after: counts(timeline) };
  }, { openWorldHint: false });

  register(server, 'fcp_insert_transitions', 'Add transitions before right-hand clip indices, or at all non-gap cuts.', z.strictObject({
    ...editInput, cutIndices: z.array(index.min(1)).min(1).optional(), name: name.optional(),
    uid: z.string().min(1).max(2000).optional(), durationSec: positiveSec.optional(),
  }), async ({ path, projectIndex, outputPath, inPlace, ...transition }) => {
    const source = await readXml(path);
    const timeline = getTimeline(source.document, projectIndex);
    const added = insertTransitions(source.document, timeline, transition);
    return { ...await writeEdit(source, source.document, { outputPath, inPlace }), added };
  }, { openWorldHint: false });

  register(server, 'fcp_add_markers', 'Add standard, chapter, or to-do markers at project-relative seconds.', z.strictObject({
    ...editInput, markers: z.array(marker).min(1).max(1000),
  }), async ({ path, projectIndex, markers, ...output }) => {
    const source = await readXml(path);
    const added = addMarkers(getTimeline(source.document, projectIndex), markers);
    return { ...await writeEdit(source, source.document, output), added };
  }, { openWorldHint: false });

  register(server, 'fcp_add_subtitles', 'Add lane-1 Basic Titles from one SRT file, SRT string, or caption array.', z.strictObject({
    ...editInput, srtPath: path.optional(), srtText: z.string().min(1).max(2_000_000).optional(),
    captions: z.array(caption).min(1).max(5000).optional(),
  }).refine(({ srtPath, srtText, captions }) => [srtPath, srtText, captions].filter(Boolean).length === 1, 'Provide exactly one subtitle source'), async ({
    path, projectIndex, srtPath, srtText, captions, ...output
  }) => {
    const source = await readXml(path);
    const input = captions ?? parseSrt(srtPath ? await readFile(srtPath, 'utf8') : srtText ?? '');
    const added = addSubtitles(source.document, getTimeline(source.document, projectIndex), input);
    return { ...await writeEdit(source, source.document, output), added };
  }, { openWorldHint: false });

  register(server, 'fcp_extract_rough_cut', 'Create one project from keep ranges in supplied order. Times are project- or clip-relative.', z.strictObject({
    ...timelineInput, outputPath: path.optional(), name: name.optional(), keepRanges: z.array(keepRange).min(1).max(5000),
  }), async ({ path, projectIndex, outputPath, name, keepRanges }) => {
    const source = await readXml(path);
    const document = roughCut(source.document, projectIndex, keepRanges, name);
    const summary = counts(getTimeline(document));
    return { ...await writeEdit(source, document, { outputPath, suffix: 'rough-cut' }), ...summary };
  }, { destructiveHint: false, openWorldHint: false });
}
