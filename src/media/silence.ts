import { execFile } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { findExecutable } from '../fs.js';
import { attr, attrs, children, clipStart, element, isStory, resourceMap, tag } from '../fcpxml/parser.js';
import type { Document, Timeline, XmlNode } from '../fcpxml/parser.js';
import type { Placement } from '../fcpxml/editor.js';
import { add, parseTime, subtract, toSeconds } from '../time/rational.js';

const run = promisify(execFile);

export interface Segment { startSec: number; endSec: number }

export function parseSilenceDetectOutput(stderr: string, totalDurationSec: number, paddingSec = 0) {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec < 0 || !Number.isFinite(paddingSec) || paddingSec < 0) {
    throw new Error('Duration and padding must be finite and non-negative');
  }
  const detected: Segment[] = [];
  let pending: number | undefined;
  for (const match of stderr.matchAll(/silence_(start|end):\s*(-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/gi)) {
    const timestamp = Number(match[2]);
    if (!Number.isFinite(timestamp)) continue;
    const time = Math.min(Math.max(timestamp, 0), totalDurationSec);
    if (match[1] === 'start') pending ??= time;
    else if (pending !== undefined) {
      if (time > pending) detected.push({ startSec: pending, endSec: time });
      pending = undefined;
    }
  }
  if (pending !== undefined && pending < totalDurationSec) detected.push({ startSec: pending, endSec: totalDurationSec });
  const silences: Segment[] = [];
  for (const range of detected.sort((a, b) => a.startSec - b.startSec)) {
    const previous = silences.at(-1);
    if (previous && range.startSec <= previous.endSec) previous.endSec = Math.max(previous.endSec, range.endSec);
    else silences.push(range);
  }

  const keepSegments: Segment[] = [];
  let cursor = 0;
  let totalRemovedSec = 0;
  for (const { startSec, endSec } of silences) {
    const start = startSec === 0 ? startSec : startSec + paddingSec;
    const end = endSec === totalDurationSec ? endSec : endSec - paddingSec;
    if (start >= end) continue;
    if (cursor < start) keepSegments.push({ startSec: cursor, endSec: start });
    totalRemovedSec += end - start;
    cursor = end;
  }
  if (cursor < totalDurationSec) keepSegments.push({ startSec: cursor, endSec: totalDurationSec });
  return { silences, keepSegments, totalRemovedSec };
}

export function resolveMediaPath(src: string, base: string): string | undefined {
  try {
    if (isAbsolute(src)) {
      if (/^[\\/]{2}/.test(src) || src.includes('\0')) return undefined;
      return resolve(src);
    }
    if (!/^[a-z][\w+.-]*:/i.test(src)) {
      if (!src || src.includes('\0')) return undefined;
      const url = new URL(src, pathToFileURL(resolve(base) + '/'));
      return url.protocol === 'file:' && !url.hostname ? fileURLToPath(url) : undefined;
    }
    const url = new URL(src);
    if (url.protocol !== 'file:' || url.hostname || url.username || url.password || url.search || url.hash) return undefined;
    // A file exported from macOS may be inspected on Windows before it is relinked.
    if (process.platform === 'win32' && !/^\/[a-z]:\//i.test(url.pathname)) {
      if (/%(?:2f|5c|00)/i.test(url.pathname)) return undefined;
      return decodeURIComponent(url.pathname);
    }
    return fileURLToPath(url);
  } catch {
    // Only local file URLs are supported by the analysis tools.
    return undefined;
  }
}

export function assetSource(asset: XmlNode): string | undefined {
  const representations = children(asset).filter((item) => tag(item) === 'media-rep');
  const original = representations.find((item) => attr(item, 'kind') === 'original-media');
  return attr(original, 'src') ?? attr(asset, 'src') ?? attr(representations[0], 'src');
}

export function rebaseMediaSources(document: Document, from: string, to: string) {
  if (from === to) return;
  for (const resource of resourceMap(document).values()) {
    if (tag(resource) !== 'asset') continue;
    for (const item of [resource, ...children(resource).filter((child) => tag(child) === 'media-rep')]) {
      const src = attr(item, 'src');
      if (!src || isAbsolute(src) || /^[a-z][\w+.-]*:/i.test(src)) continue;
      const file = resolveMediaPath(src, from);
      if (file) attrs(item)['@_src'] = pathToFileURL(file).href;
    }
  }
}

export type ClipMedia = { path: string; startSec: number } | { skipped: string };

export function getClipMedia(timeline: Timeline, placement: Placement, base: string): ClipMedia {
  let { item, start } = placement;
  // A generic clip can wrap one primary source. Compound, synced, and multicam audio can contain mixes.
  if (tag(item) === 'clip' && !element(item, 'timeMap') && attr(item, 'audioStart') === undefined &&
      attr(item, 'audioDuration') === undefined && attr(item, 'enabled') !== '0') {
    const sources = children(item).filter((child) => isStory(child) && Number(attr(child, 'lane') ?? 0) === 0);
    const source = sources[0];
    if (sources.length === 1 && source) {
      const offset = parseTime(attr(source, 'offset') ?? '0s');
      start = add(clipStart(source, timeline.resources), subtract(start, offset));
      item = source;
    }
  }
  if (!['asset-clip', 'audio', 'video'].includes(tag(item))) return { skipped: `No single media source for <${tag(item)}>` };
  if (attr(item, 'enabled') === '0' || attr(item, 'srcEnable') === 'video' || tag(item) === 'video') {
    return { skipped: 'Clip has no enabled audio source' };
  }
  if (element(item, 'timeMap') || attr(item, 'audioStart') !== undefined || attr(item, 'audioDuration') !== undefined) {
    return { skipped: 'Retimed or split audio requires an exported mix' };
  }
  const asset = timeline.resources.get(attr(item, 'ref') ?? '');
  if (!asset || tag(asset) !== 'asset' || attr(asset, 'hasAudio') === '0') return { skipped: 'Clip has no audio asset' };
  const src = assetSource(asset);
  const path = src && resolveMediaPath(src, base);
  if (!path) return { skipped: 'Clip has no local media path' };
  const startSec = toSeconds(subtract(start, parseTime(attr(asset, 'start') ?? '0s')));
  if (startSec < 0) return { skipped: 'Clip begins before its media source' };
  return { path, startSec };
}

export interface SilenceOptions {
  thresholdDb?: number;
  minDurationSec?: number;
  paddingSec?: number;
  startSec?: number;
  durationSec?: number;
}

export async function detectSilence(path: string, {
  thresholdDb = -35, minDurationSec = 0.4, paddingSec = 0.1, startSec = 0, durationSec,
}: SilenceOptions = {}) {
  if (!Number.isFinite(thresholdDb) || thresholdDb < -120 || thresholdDb > 0 ||
      !Number.isFinite(minDurationSec) || minDurationSec <= 0 ||
      !Number.isFinite(paddingSec) || paddingSec < 0 ||
      !Number.isFinite(startSec) || startSec < 0 ||
      (durationSec !== undefined && (!Number.isFinite(durationSec) || durationSec <= 0))) {
    throw new Error('Invalid silence detection options');
  }
  if (/^[\\/]{2}/.test(path)) throw new Error('Silence detection requires a local media file');
  const input = resolve(path);
  const execOptions = { timeout: 30 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true };
  const [ffprobe, ffmpeg] = await Promise.all([findExecutable('ffprobe'), findExecutable('ffmpeg')]);
  if (!ffprobe || !ffmpeg) throw new Error('ffmpeg and ffprobe are required. Install them with brew install ffmpeg.');
  try {
    const { stdout } = await run(ffprobe, [
      '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'a:0',
      '-show_entries', 'format=duration:stream=index,duration', '-of', 'json', '-i', input,
    ], execOptions);
    const probe = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { duration?: string }[] };
    const audio = probe.streams?.[0];
    if (!audio) throw new Error('No audio stream found');
    const streamDuration = Number(audio.duration);
    const audioDuration = Number.isFinite(streamDuration) && streamDuration > 0 ? streamDuration : Number(probe.format?.duration);
    const available = audioDuration - startSec;
    if (!Number.isFinite(available) || available <= 0) throw new Error('No measurable audio at the requested start');
    const length = durationSec ?? available;
    const scanLength = Math.min(length, available);
    const { stderr } = await run(ffmpeg, [
      '-hide_banner', '-nostdin', '-nostats', '-v', 'info', '-protocol_whitelist', 'file',
      '-ss', startSec.toFixed(9), '-i', input, '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-af', `atrim=duration=${scanLength.toFixed(9)},asetpts=PTS-STARTPTS,silencedetect=noise=${thresholdDb}dB:d=${minDurationSec.toFixed(9)}`,
      '-t', scanLength.toFixed(9), '-f', 'null', '-',
    ], execOptions);
    return { durationSec: length, ...parseSilenceDetectOutput(stderr, length, paddingSec) };
  } catch (error) {
    const failure = error as Error & { code?: string; stderr?: string };
    if (failure.code === 'ENOENT') throw new Error('ffmpeg and ffprobe are required. Install them with brew install ffmpeg.');
    const detail = failure.stderr?.trim().split(/\r?\n/).slice(-3).join(' ') || failure.message.split('\n')[0];
    throw new Error(`Silence detection failed: ${detail}`);
  }
}
