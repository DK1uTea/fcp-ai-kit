import { randomUUID } from 'node:crypto';
import { add, compare, formatTime, fromSeconds, min, parseTime, snap, subtract } from '../time/rational.js';
import type { Rational } from '../time/rational.js';
import { ensureEffect, insertAnnotation, placements } from '../fcpxml/editor.js';
import { attr, children, node, tag } from '../fcpxml/parser.js';
import type { Document, Timeline } from '../fcpxml/parser.js';

export interface Caption { startSec: number; endSec: number; text: string }

const timestampPattern = '(\\d{2,}:\\d{2}:\\d{2}[,.]\\d{3})';
const timing = new RegExp(`^${timestampPattern}[ \\t]+-->[ \\t]+${timestampPattern}(?:[ \\t]+.*)?$`);

function seconds(timestamp: string): number {
  const parts = timestamp.split(/[:,.]/).map(Number);
  const [hours = 0, minutes = 0, sec = 0, milli = 0] = parts;
  if (minutes >= 60 || sec >= 60) throw new Error(`Invalid SRT timestamp: ${timestamp}`);
  return hours * 3600 + minutes * 60 + sec + milli / 1000;
}

export function parseSrt(source: string): Caption[] {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('SRT contains no cues');
  return text.split(/\n(?:[ \t]*\n)+/).map((block, index) => {
    const lines = block.split('\n');
    if (/^\d+$/.test(lines[0]?.trim() ?? '')) lines.shift();
    const times = timing.exec(lines.shift()?.trim() ?? '');
    if (!times?.[1] || !times[2]) throw new Error(`Invalid SRT cue timing at block ${index + 1}`);
    const startSec = seconds(times[1]);
    const endSec = seconds(times[2]);
    const cue = lines.join('\n').trim();
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec >= endSec || !cue) {
      throw new Error(`SRT cue ${index + 1} needs text and a positive duration`);
    }
    return { startSec, endSec, text: cue };
  });
}

export function addSubtitles(document: Document, timeline: Timeline, captions: Caption[]) {
  const primary = placements(timeline);
  const last = primary.at(-1);
  if (!last) throw new Error('Subtitles require a primary storyline to attach to');
  const endOfTimeline = add(last.offset, last.duration);
  const existingTitles = primary.flatMap((host) => children(host.item)
    .filter((item) => tag(item) === 'title' && attr(item, 'lane') === '1')
    .map((item) => ({ item, host })));
  const ref = ensureEffect(document, 'Basic Title',
    '.../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti');
  let previousEnd: Rational | undefined;
  for (const caption of [...captions].sort((a, b) => a.startSec - b.startSec)) {
    if (caption.startSec < 0 || caption.startSec >= caption.endSec || !caption.text.trim()) {
      throw new Error('Captions need non-negative times, positive duration, and text');
    }
    const start = add(timeline.origin, snap(fromSeconds(caption.startSec), timeline.frameDuration));
    let end = min(endOfTimeline, add(timeline.origin, snap(fromSeconds(caption.endSec), timeline.frameDuration)));
    if (compare(end, start) <= 0 && compare(start, endOfTimeline) < 0) {
      end = min(endOfTimeline, add(start, timeline.frameDuration));
    }
    if (compare(start, endOfTimeline) >= 0 || compare(end, start) <= 0) throw new Error('Caption starts beyond the timeline');
    if (previousEnd && compare(start, previousEnd) < 0) throw new Error('Subtitle cues overlap on lane 1 after frame snapping');
    const host = primary.find(({ offset, duration }) => compare(start, offset) >= 0 && compare(start, add(offset, duration)) < 0);
    if (!host) throw new Error(`No storyline item at subtitle time ${caption.startSec}`);
    if (tag(host.item) === 'audition' || existingTitles.some((title) => titleOverlaps(title.item, title.host, start, end))) {
      throw new Error('Subtitle overlaps an existing lane-1 title or starts on an audition');
    }
    const id = `fcp-subtitle-${randomUUID()}`;
    const title = node('title', {
      ref, lane: '1', name: caption.text.split('\n')[0]?.slice(0, 100) ?? 'Subtitle',
      start: '3600s', offset: formatTime(add(host.start, subtract(start, host.offset))),
      duration: formatTime(subtract(end, start)), role: 'titles',
    }, [
      node('text', {}, [node('text-style', { ref: id }, [{ '#text': caption.text }])]),
      node('text-style-def', { id }, [
        node('text-style', { font: 'Helvetica', fontSize: '48', fontColor: '1 1 1 1', alignment: 'center' }),
      ]),
    ]);
    insertAnnotation(host.item, title, true);
    previousEnd = end;
  }
  return captions.length;
}

function titleOverlaps(
  item: ReturnType<typeof node>, host: ReturnType<typeof placements>[number], start: Rational, end: Rational,
) {
  const offset = attr(item, 'offset');
  const duration = attr(item, 'duration');
  if (!offset || !duration) return true;
  const begin = add(host.offset, subtract(parseTime(offset), host.start));
  const finish = add(begin, parseTime(duration));
  return compare(begin, end) < 0 && compare(finish, start) > 0;
}
