import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { attr, children, getTimeline, parseDocument, resourceMap, serializeDocument, spineItems, tag } from '../../src/fcpxml/parser.js';
import { validateXml } from '../../src/fcpxml/validator.js';
import { addSubtitles, parseSrt } from '../../src/subtitles/srt.js';

const sample = await readFile(new URL('../../examples/sample.fcpxml', import.meta.url), 'utf8');

describe('SRT and Basic Titles', () => {
  it('accepts BOM, CRLF, cue IDs, multiline text, and optional positioning', () => {
    expect(parseSrt('\uFEFF1\r\n00:00:01,500 --> 00:00:02,750 X1:0\r\nFirst\r\nline\r\n\r\n00:01:05.010 --> 00:01:06.000\r\nNext')).toEqual([
      { startSec: 1.5, endSec: 2.75, text: 'First\nline' },
      { startSec: 65.01, endSec: 66, text: 'Next' },
    ]);
  });

  it('reports malformed and backwards cues', () => {
    expect(() => parseSrt('Hi')).toThrow(/cue timing/);
    expect(() => parseSrt('00:61:00,000 --> 00:00:02,000\nHi')).toThrow(/timestamp/);
    expect(() => parseSrt('00:00:02,000 --> 00:00:01,000\nHi')).toThrow(/duration/);
  });

  it('creates one effect, valid escaped text and style definitions, and anchored offsets', () => {
    const document = parseDocument(sample);
    const timeline = getTimeline(document);
    expect(addSubtitles(document, timeline, [
      { startSec: 1.03, endSec: 2, text: 'Fish & chips\n<Good>' },
      { startSec: 5.5, endSec: 6.5, text: 'Across the cut' },
    ])).toBe(2);
    const first = spineItems(timeline.spine)[0];
    expect(first).toBeDefined();
    const title = children(first ?? {}).find((item) => tag(item) === 'title');
    expect(attr(title, 'lane')).toBe('1');
    expect(attr(title, 'offset')).toBe('73/24s');
    const effects = [...resourceMap(document).values()].filter((item) => attr(item, 'name') === 'Basic Title');
    expect(effects).toHaveLength(1);
    const xml = serializeDocument(document);
    expect(xml).toContain('Fish &amp; chips\n&lt;Good&gt;');
    expect(validateXml(xml).valid).toBe(true);
  });

  it('rejects overlapping cues or cues beyond the project', () => {
    const document = parseDocument(sample);
    const timeline = getTimeline(document);
    expect(() => addSubtitles(document, timeline, [
      { startSec: 0, endSec: 2, text: 'First' },
      { startSec: 1, endSec: 3, text: 'Second' },
    ])).toThrow(/overlap/);
    expect(() => addSubtitles(document, timeline, [{ startSec: 11, endSec: 12, text: 'Late' }])).toThrow(/beyond/);
  });

  it('detects existing titles continuing from an earlier host', () => {
    const document = parseDocument(sample);
    const timeline = getTimeline(document);
    addSubtitles(document, timeline, [{ startSec: 4, endSec: 6.5, text: 'First' }]);
    expect(() => addSubtitles(document, timeline, [{ startSec: 6, endSec: 7, text: 'Second' }])).toThrow(/existing lane-1/);
  });
});
