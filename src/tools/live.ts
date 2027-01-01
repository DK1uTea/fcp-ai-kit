import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { doctor } from '../doctor/doctor.js';
import { actionNames, buildActionScript, buildNavigationScript, checkPermissions, performLive, timecodePattern } from '../macos/applescript.js';
import { readOnly, register } from './register.js';

const timecode = z.string().regex(timecodePattern);
const frames = z.number().int().min(-120).max(120).refine((value) => value !== 0);
const navigationRules = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('jump_to_timecode'), timecode }),
  z.strictObject({ action: z.literal('next_edit') }),
  z.strictObject({ action: z.literal('prev_edit') }),
  z.strictObject({ action: z.literal('step_frames'), frames }),
]);

export function liveTools(server: McpServer) {
  register(server, 'fcp_live_status', 'Check Final Cut Pro window and macOS permissions.', z.strictObject({}), async () => checkPermissions(), readOnly);

  register(server, 'fcp_live_action', 'Send a supported editing shortcut or open the Export XML dialog.', z.strictObject({
    action: z.enum(actionNames),
  }), async ({ action }) => performLive(() => buildActionScript(action)), { openWorldHint: false });

  register(server, 'fcp_live_navigate', 'Move the playhead to timecode, an adjacent edit, or by signed frames.', z.strictObject({
    action: z.enum(['jump_to_timecode', 'next_edit', 'prev_edit', 'step_frames']),
    timecode: timecode.optional(), frames: frames.optional(),
  }).refine((args) => navigationRules.safeParse(args).success, 'Provide timecode for jump_to_timecode or frames for step_frames'),
  async (navigation) => performLive(() => buildNavigationScript(navigationRules.parse(navigation))),
  { destructiveHint: false, openWorldHint: false });

  register(server, 'fcp_doctor', 'Check Node, ffmpeg, Final Cut Pro, permissions, and agent configs.', z.strictObject({}), async () => doctor(), readOnly);
}
