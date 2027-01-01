import { describe, expect, it } from 'vitest';
import { add, clamp, clockTime, compare, formatTime, fromSeconds, max, min, parseTime, rational, snap, subtract, timecode, toSeconds } from '../../src/time/rational.js';

describe('FCPXML rational time', () => {
  it.each([['0s', '0s'], ['1001/30000s', '1001/30000s'], ['2400/24000s', '1/10s'], ['5s', '5s'], ['-48/24s', '-2s']])('normalizes %s', (input, expected) => {
    expect(formatTime(parseTime(input))).toBe(expected);
  });

  it('rejects malformed times and normalizes negative denominators', () => {
    for (const value of ['3', '0.5s', '3/0s', '1/2 seconds']) expect(() => parseTime(value)).toThrow();
    expect(rational(2n, -4n)).toEqual({ numerator: -1n, denominator: 2n });
  });

  it('adds NTSC frames without drift', () => {
    const frame = parseTime('1001/30000s');
    let position = parseTime('3600s');
    for (let index = 0; index < 30_000; index++) position = add(position, frame);
    expect(formatTime(position)).toBe('4601s');
    expect(compare(subtract(position, frame), position)).toBe(-1);
  });

  it('converts decimal seconds and snaps symmetrically to whole frames', () => {
    const frame = parseTime('1/24s');
    expect(formatTime(fromSeconds(1e-7))).toBe('1/10000000s');
    expect(formatTime(snap(fromSeconds(0.021), frame))).toBe('1/24s');
    expect(formatTime(snap(fromSeconds(-0.021), frame))).toBe('-1/24s');
    expect(toSeconds(snap(fromSeconds(1.017), frame))).toBe(1);
  });

  it('bounds intervals and renders clock and NDF timecode', () => {
    const zero = parseTime('0s');
    const second = parseTime('1s');
    expect(clamp(parseTime('-1s'), zero, second)).toBe(zero);
    expect(min(second, zero)).toBe(zero);
    expect(max(second, zero)).toBe(second);
    expect(clockTime(fromSeconds(65.2344))).toBe('01:05.234');
    expect(clockTime(fromSeconds(-0.001))).toBe('-00:00.001');
    expect(timecode(parseTime('1001/1000s'), parseTime('1001/30000s'))).toBe('00:00:01:00');
  });
});
