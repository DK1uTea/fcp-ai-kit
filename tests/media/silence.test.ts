import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseSilenceDetectOutput, resolveMediaPath } from '../../src/media/silence.js';

describe('silencedetect parser', () => {
  it('leaves a padding margin around speech and clamps silence to the clip', () => {
    const stderr = `[silencedetect @ 0xabc] silence_start: -0.002
[silencedetect @ 0xabc] silence_end: 1 | silence_duration: 1
[silencedetect @ 0xabc] silence_start: 4
[silencedetect @ 0xabc] silence_end: 6 | silence_duration: 2
[silencedetect @ 0xabc] silence_start: 9`;
    const result = parseSilenceDetectOutput(stderr, 10, 0.25);
    expect(result).toEqual({
      silences: [{ startSec: 0, endSec: 1 }, { startSec: 4, endSec: 6 }, { startSec: 9, endSec: 10 }],
      keepSegments: [{ startSec: 0.75, endSec: 4.25 }, { startSec: 5.75, endSec: 9.25 }],
      totalRemovedSec: 3,
    });
  });

  it('handles empty, wholly silent, scientific notation, and overlapping reports', () => {
    expect(parseSilenceDetectOutput('warning', 3).keepSegments).toEqual([{ startSec: 0, endSec: 3 }]);
    expect(parseSilenceDetectOutput('silence_start: 0\nsilence_end: 4', 3, 0.1).keepSegments).toEqual([]);
    const merged = parseSilenceDetectOutput('silence_start: 1e-1\nsilence_end: 1\nsilence_start: 0.5\nsilence_end: 1.5', 2);
    expect(merged.silences).toEqual([{ startSec: 0.1, endSec: 1.5 }]);
    expect(merged.totalRemovedSec).toBeCloseTo(1.4);
  });

  it('keeps short gaps whose padding covers their full duration', () => {
    expect(parseSilenceDetectOutput('silence_start: 1\nsilence_end: 1.1', 3, 0.1).totalRemovedSec).toBe(0);
    expect(() => parseSilenceDetectOutput('', -1)).toThrow();
  });
});

describe('local FCPXML media paths', () => {
  it('decodes percent escapes and resolves a path relative to Info.fcpxml', () => {
    const root = resolve('folder space', 'Source.fcpxmld');
    const absolute = join(root, 'B-roll #1.mov');
    expect(resolveMediaPath(pathToFileURL(absolute).href, root)).toBe(absolute);
    expect(resolveMediaPath('./B-roll%20%231.mov', root)).toBe(absolute);
  });

  it('rejects remote, encoded separators, and unsupported schemes', () => {
    expect(resolveMediaPath('file://remote.test/file.mov', process.cwd())).toBeUndefined();
    expect(resolveMediaPath('https://example.test/media.mov', process.cwd())).toBeUndefined();
    expect(resolveMediaPath('file:///bad%2fpath.mov', process.cwd())).toBeUndefined();
  });
});
