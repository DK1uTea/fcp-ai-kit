import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileExists } from '../fs.js';
import { fromSeconds, rational } from '../time/rational.js';
import type { Rational } from '../time/rational.js';

const run = promisify(execFile);
interface Stream {
  codec_type?: string;
  duration?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  channels?: number;
  sample_rate?: string;
  disposition?: { attached_pic?: number };
}

export async function probeMedia(ffprobe: string | undefined, path: string) {
  if (!ffprobe || !await fileExists(path)) return undefined;
  try {
    const { stdout } = await run(ffprobe, [
      '-v', 'error', '-protocol_whitelist', 'file', '-show_entries',
      'format=duration:stream=codec_type,duration,width,height,avg_frame_rate,channels,sample_rate:stream_disposition=attached_pic',
      '-of', 'json', '-i', path,
    ], { timeout: 15_000, windowsHide: true, maxBuffer: 256 * 1024 });
    const { format, streams = [] } = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Stream[] };
    const video = streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
    const audio = streams.filter((stream) => stream.codec_type === 'audio');
    const positiveDuration = [video?.duration, format?.duration].map(Number).find((value) => Number.isFinite(value) && value > 0);
    const fps = /^([1-9]\d*)\/([1-9]\d*)$/.exec(video?.avg_frame_rate ?? '');
    const frameDuration: Rational | undefined = fps ? rational(BigInt(fps[2]!), BigInt(fps[1]!)) : undefined;
    return {
      video, audioSources: audio.length, audioChannels: audio[0]?.channels, audioRate: audio[0]?.sample_rate,
      frameDuration, duration: positiveDuration === undefined ? undefined : fromSeconds(positiveDuration),
    };
  } catch {
    return undefined;
  }
}
