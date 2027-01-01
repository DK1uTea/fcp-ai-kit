import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const MAC_ONLY = 'macOS only: Final Cut Pro live control requires macOS';
const app = 'application id "com.apple.FinalCut"';

export const actionNames = [
  'play_pause', 'blade', 'blade_all', 'delete', 'add_default_transition', 'add_marker', 'undo', 'redo', 'export_xml', 'zoom_to_fit',
] as const;
export type Action = typeof actionNames[number];

export type Navigation =
  | { action: 'jump_to_timecode'; timecode: string }
  | { action: 'next_edit' | 'prev_edit' }
  | { action: 'step_frames'; frames: number };

export const timecodePattern = /^\d{2}:[0-5]\d:[0-5]\d[:;]\d{2}$/;

const shortcuts: Record<Action, string> = {
  play_pause: 'key code 49',
  blade: 'keystroke "b" using command down',
  blade_all: 'keystroke "b" using {shift down, command down}',
  delete: 'key code 51',
  add_default_transition: 'keystroke "t" using command down',
  add_marker: 'keystroke "m"',
  undo: 'keystroke "z" using command down',
  redo: 'keystroke "z" using {shift down, command down}',
  export_xml: 'click (first menu item of menu 1 of menu bar item "File" of menu bar 1 whose name starts with "Export XML")',
  zoom_to_fit: 'keystroke "z" using shift down',
};

function activeWindowScript(commands: string) {
  return `if not (${app} is running) then error "Open Final Cut Pro, then retry."
tell ${app} to activate
tell application "System Events"
  tell application process "Final Cut Pro"
    repeat 20 times
      if frontmost is true then exit repeat
      delay 0.1
    end repeat
    if frontmost is false then error "Final Cut Pro did not become frontmost."
    if not (exists window 1) then error "Open a Final Cut Pro project, then retry."
    ${commands}
  end tell
end tell`;
}

export function buildActionScript(action: Action): string {
  if (!Object.hasOwn(shortcuts, action)) throw new Error('Unknown Final Cut Pro action');
  return activeWindowScript(shortcuts[action]);
}

export function buildNavigationScript(navigation: Navigation): string {
  switch (navigation.action) {
    case 'next_edit': return activeWindowScript('key code 125');
    case 'prev_edit': return activeWindowScript('key code 126');
    case 'step_frames': {
      const { frames } = navigation;
      if (!Number.isInteger(frames) || frames === 0 || Math.abs(frames) > 120) {
        throw new Error('frames must be a nonzero integer between -120 and 120');
      }
      return activeWindowScript(`repeat ${Math.abs(frames)} times
      key code ${frames < 0 ? 123 : 124}
      delay 0.025
    end repeat`);
    }
    case 'jump_to_timecode': {
      if (!timecodePattern.test(navigation.timecode)) throw new Error('Expected timecode in HH:MM:SS:FF format');
      const digits = navigation.timecode.replace(/[:;]/g, '');
      return activeWindowScript(`keystroke "p" using control down
    delay 0.15
    keystroke "${digits}"
    key code 36`);
    }
    default: throw new Error('Unknown Final Cut Pro navigation action');
  }
}

type ScriptExecutor = (script: string) => Promise<string>;
async function osascript(script: string): Promise<string> {
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'AppleScript', '-e', script], { timeout: 25_000 });
  return stdout.trimEnd();
}

const automationHelp = 'In System Settings → Privacy & Security → Automation, allow the MCP host to control Final Cut Pro and System Events.';
const accessibilityHelp = 'In System Settings → Privacy & Security → Accessibility, enable the MCP host. Reopen the host and run fcp_live_status.';

function failure(error: unknown) {
  const err = error as Error & { stderr?: string };
  return (err.stderr?.trim() || err.message.split('\n').at(-1) || 'AppleScript failed').replace(/^\d+:\d+: /, '');
}

function remediation(message: string) {
  if (/-1743|not authorized to send Apple events/i.test(message)) return automationHelp;
  if (/-25211|assistive access|accessibility/i.test(message)) return accessibilityHelp;
  return undefined;
}

type Permission = { status: 'granted' | 'denied' | 'unchecked' | 'error'; error?: string; remediation?: string };

async function check(executor: ScriptExecutor, script: string, help: string): Promise<{ permission: Permission; output?: string }> {
  try {
    return { permission: { status: 'granted' }, output: await executor(script) };
  } catch (error) {
    const message = failure(error);
    const steps = remediation(message);
    return { permission: { status: steps ? 'denied' : 'error', error: message, remediation: steps ?? help } };
  }
}

export async function checkPermissions(executor = osascript, platform: NodeJS.Platform = process.platform) {
  if (platform !== 'darwin') return { ok: false as const, error: MAC_ONLY };
  try {
    const running = await executor(`return ${app} is running`) === 'true';
    if (!running) {
      const unchecked: Permission = { status: 'unchecked', remediation: 'Open Final Cut Pro to check permissions.' };
      return { ok: true as const, running, windowTitle: null, automation: unchecked, accessibility: unchecked };
    }
    const automation = await check(executor, `tell ${app} to get version`, automationHelp);
    const accessibility = await check(executor, `tell application "System Events"
  tell application process "Final Cut Pro"
    set windowCount to count windows
    if windowCount > 0 then return name of window 1
    return ""
  end tell
end tell`, accessibilityHelp);
    return {
      ok: true as const, running, windowTitle: accessibility.output || null,
      automation: automation.permission, accessibility: accessibility.permission,
    };
  } catch (error) {
    return { ok: false as const, error: failure(error) };
  }
}

// Serialize access so concurrent MCP requests cannot interleave keystrokes.
let pendingAction = Promise.resolve();
export async function performLive(script: () => string, executor = osascript, platform: NodeJS.Platform = process.platform) {
  if (platform !== 'darwin') return { ok: false, error: MAC_ONLY };
  const result = pendingAction.then(async () => {
    try {
      await executor(script());
      return { ok: true };
    } catch (error) {
      const message = failure(error);
      return { ok: false, error: message, remediation: remediation(message) };
    }
  });
  pendingAction = result.then(() => undefined);
  return result;
}

export async function openInFinalCut(path: string) {
  await run('/usr/bin/open', ['-a', 'Final Cut Pro', path], { timeout: 25_000 });
}
