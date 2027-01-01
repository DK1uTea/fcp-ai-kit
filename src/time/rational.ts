export type Rational = Readonly<{ numerator: bigint; denominator: bigint }>;

const abs = (value: bigint) => value < 0n ? -value : value;

export function rational(numerator: bigint, denominator = 1n): Rational {
  if (denominator === 0n) throw new Error('Time denominator cannot be zero');
  let a = abs(numerator);
  let b = abs(denominator);
  while (b !== 0n) [a, b] = [b, a % b];
  return {
    numerator: denominator < 0n ? -numerator / a : numerator / a,
    denominator: abs(denominator) / a,
  };
}

export const ZERO = rational(0n);

export function parseTime(value: string): Rational {
  const match = /^(-?\d+)(?:\/(\d+))?s$/.exec(value.trim());
  if (!match?.[1]) throw new Error(`Invalid FCPXML time: ${value}`);
  return rational(BigInt(match[1]), BigInt(match[2] ?? 1));
}

export function formatTime(time: Rational): string {
  const { numerator, denominator } = time;
  return denominator === 1n ? `${numerator}s` : `${numerator}/${denominator}s`;
}

export function add(a: Rational, b: Rational): Rational {
  return rational(a.numerator * b.denominator + b.numerator * a.denominator, a.denominator * b.denominator);
}

export function subtract(a: Rational, b: Rational): Rational {
  return add(a, rational(-b.numerator, b.denominator));
}

export function multiply(a: Rational, b: Rational): Rational {
  return rational(a.numerator * b.numerator, a.denominator * b.denominator);
}

export function divide(a: Rational, b: Rational): Rational {
  return rational(a.numerator * b.denominator, a.denominator * b.numerator);
}

export function compare(a: Rational, b: Rational): number {
  const delta = a.numerator * b.denominator - b.numerator * a.denominator;
  return delta === 0n ? 0 : delta > 0n ? 1 : -1;
}

export const min = (a: Rational, b: Rational) => compare(a, b) <= 0 ? a : b;
export const max = (a: Rational, b: Rational) => compare(a, b) >= 0 ? a : b;
export const clamp = (value: Rational, low: Rational, high: Rational) => min(max(value, low), high);
export const toSeconds = (time: Rational) => Number(time.numerator) / Number(time.denominator);

export function fromSeconds(seconds: number): Rational {
  if (!Number.isFinite(seconds)) throw new Error('Seconds must be finite');
  const [mantissa, exponent = '0'] = seconds.toString().split('e');
  const [integer, fraction = ''] = (mantissa ?? '0').split('.');
  const numerator = BigInt(`${integer}${fraction}`);
  const scale = fraction.length - Number(exponent);
  return scale >= 0 ? rational(numerator, 10n ** BigInt(scale)) : rational(numerator * 10n ** BigInt(-scale));
}

export function frames(time: Rational, frameDuration: Rational): bigint {
  if (frameDuration.numerator <= 0n) throw new Error('Frame duration must be positive');
  const n = time.numerator * frameDuration.denominator;
  const d = time.denominator * frameDuration.numerator;
  const count = (abs(n) * 2n + d) / (d * 2n);
  return n < 0n ? -count : count;
}

export function frameTime(count: bigint, frameDuration: Rational): Rational {
  return rational(count * frameDuration.numerator, frameDuration.denominator);
}

export function snap(time: Rational, frameDuration: Rational): Rational {
  return frameTime(frames(time, frameDuration), frameDuration);
}

const pad = (value: bigint, width = 2) => value.toString().padStart(width, '0');

export function timecode(time: Rational, frameDuration: Rational): string {
  const count = frames(time, frameDuration);
  const nominalRate = max(rational(1n), rational(frames(rational(1n), frameDuration))).numerator;
  const whole = abs(count) / nominalRate;
  return `${count < 0n ? '-' : ''}${pad(whole / 3600n)}:${pad(whole / 60n % 60n)}:${pad(whole % 60n)}:${pad(abs(count) % nominalRate)}`;
}

export function clockTime(time: Rational): string {
  const ms = frames(time, rational(1n, 1000n));
  const magnitude = abs(ms);
  return `${ms < 0n ? '-' : ''}${pad(magnitude / 60000n)}:${pad(magnitude / 1000n % 60n)}.${pad(magnitude % 1000n, 3)}`;
}
