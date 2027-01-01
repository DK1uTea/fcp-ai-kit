import { describe, expect, it, vi } from 'vitest';
import { actionNames, buildActionScript, buildNavigationScript, checkPermissions, MAC_ONLY, performLive } from '../../src/macos/applescript.js';
import type { Action } from '../../src/macos/applescript.js';

describe('whitelisted AppleScript', () => {
  it('builds one command per named action and rejects unknown keys', () => {
    for (const action of actionNames) expect(buildActionScript(action)).toContain('tell application process "Final Cut Pro"');
    expect(buildActionScript('delete')).toContain('key code 51');
    expect(buildActionScript('blade_all')).toContain('{shift down, command down}');
    expect(buildActionScript('export_xml')).toContain('Export XML');
    expect(() => buildActionScript('constructor' as Action)).toThrow(/unknown/i);
  });

  it('accepts constrained timecode or signed steps and rejects injection', () => {
    expect(buildNavigationScript({ action: 'jump_to_timecode', timecode: '01:02:03;04' })).toContain('keystroke "01020304"');
    expect(buildNavigationScript({ action: 'step_frames', frames: -4 })).toContain('key code 123');
    expect(buildNavigationScript({ action: 'step_frames', frames: 4 })).toContain('repeat 4 times');
    expect(() => buildNavigationScript({ action: 'step_frames', frames: 121 })).toThrow();
    expect(() => buildNavigationScript({ action: 'jump_to_timecode', timecode: '01:02:03:04" & do shell script "echo x"' })).toThrow();
  });

  it('returns a structured non-macOS result without executing commands', async () => {
    const execute = vi.fn();
    expect(await checkPermissions(execute, 'win32')).toEqual({ ok: false, error: MAC_ONLY });
    expect(await performLive(() => buildActionScript('undo'), execute, 'linux')).toEqual({ ok: false, error: MAC_ONLY });
    expect(execute).not.toHaveBeenCalled();
  });

  it('checks Automation and Accessibility independently and returns remediation', async () => {
    const execute = vi.fn()
      .mockResolvedValueOnce('true')
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { stderr: '7:15: Not authorized to send Apple events (-1743)' }))
      .mockResolvedValueOnce('Rough Cut');
    expect(await checkPermissions(execute, 'darwin')).toMatchObject({
      running: true, windowTitle: 'Rough Cut',
      automation: { status: 'denied', remediation: expect.stringContaining('Automation') },
      accessibility: { status: 'granted' },
    });
    execute.mockReset().mockResolvedValue('false');
    expect(await checkPermissions(execute, 'darwin')).toMatchObject({ running: false, automation: { status: 'unchecked' } });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
