import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { checkPermissions } from '../macos/applescript.js';
import { findExecutable } from '../fs.js';
import { agentStatus } from '../setup/agents.js';

const run = promisify(execFile);
const app = '/Applications/Final Cut Pro.app';

async function binary(name: string) {
  const path = await findExecutable(name);
  if (!path) return { ok: false, remedy: 'brew install ffmpeg' };
  try {
    const { stdout } = await run(path, ['-version'], { timeout: 5000, windowsHide: true });
    return { ok: true, path, version: stdout.split(/\r?\n/)[0] };
  } catch {
    return { ok: false, path, remedy: 'Check the binary or reinstall with brew reinstall ffmpeg' };
  }
}

export async function doctor() {
  const macOS = process.platform === 'darwin';
  const [ffmpeg, ffprobe, agents, installed] = await Promise.all([
    binary('ffmpeg'), binary('ffprobe'), agentStatus(),
    macOS ? stat(app).then((info) => info.isDirectory(), () => false) : false,
  ]);
  const permissions = installed ? await checkPermissions() : undefined;
  return {
    platform: process.platform,
    arch: process.arch,
    node: { ok: Number(process.versions.node.split('.')[0]) >= 20, version: process.version, path: process.execPath },
    ffmpeg, ffprobe,
    finalCutPro: { installed, path: app, permissions, note: macOS ? undefined : 'Final Cut Pro requires macOS' },
    agents,
  };
}
