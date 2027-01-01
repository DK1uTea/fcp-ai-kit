# Install FCP AI Kit on macOS

Follow this runbook from the Mac and macOS account that will run the AI agent. Use the **Detect**, **Install**, **Reload**, and **Verify** sections in order. Stop for the user at macOS authentication and permission prompts, then resume after they approve.

## Detect the Mac and its tools

Run these commands from the user's Terminal or from the local agent shell.

```bash
sw_vers
uname -m
sysctl -in hw.optional.arm64 2>/dev/null || true
for dir in /opt/homebrew/bin /usr/local/bin; do
  if [ -x "$dir/brew" ]; then "$dir/brew" --version; fi
done
command -v node && node -p 'process.version + " " + process.execPath'
command -v ffmpeg && ffmpeg -version | head -n 1
command -v ffprobe && ffprobe -version | head -n 1
test -d "/Applications/Final Cut Pro.app" && echo "Final Cut Pro is installed"
for agent in agy antigravity claude codex cursor; do command -v "$agent" || true; done
for app in Antigravity Claude Codex Cursor; do
  for dir in /Applications "$HOME/Applications"; do
    test ! -d "$dir/$app.app" || printf '%s\n' "$dir/$app.app"
  done
done
for file in "$HOME/.gemini/config" "$HOME/.claude.json" "$HOME/.claude" \
  "$HOME/Library/Application Support/Claude" "$HOME/.codex" "$HOME/.cursor"; do
  test ! -e "$file" || printf '%s\n' "$file"
done
```

Use Node.js **20 or later**. The ZIP and source installers can install Homebrew, Node.js, and ffmpeg. The package needs Node.js already available. The MCP environment's `PATH` is `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`. Install or expose ffmpeg and ffprobe in one of those locations. The configurator saves the absolute Node executable and server paths.

Final Cut Pro is needed for live controls and import. Install it from the App Store or Apple Creator Studio and open it at least once. The offline XML smoke test works before Final Cut Pro is installed.

## Install

### Path A — Prebuilt GitHub Release

Open [FCP AI Kit releases](https://github.com/DK1uTea/fcp-ai-kit/releases/latest). Download `FCP-AI-Kit-macOS.zip` or `FCP-AI-Kit-macOS.pkg` and `SHA256SUMS.txt`. Verify the selected file from the download directory using the published checksum.

```bash
cd "$HOME/Downloads"
# Set this to FCP-AI-Kit-macOS.pkg when using the package.
ARTIFACT=FCP-AI-Kit-macOS.zip
while read -r checksum filename; do
  if [ "$filename" = "$ARTIFACT" ]; then
    printf '%s  %s\n' "$checksum" "$filename"
  fi
done < SHA256SUMS.txt > FCP-AI-Kit.verify
test -s FCP-AI-Kit.verify && shasum -a 256 -c FCP-AI-Kit.verify
```

Proceed only if the checksum command reports `OK`.

- **ZIP** — Extract using Finder or `ditto -x -k FCP-AI-Kit-macOS.zip .`. Open `FCP-AI-Kit-macOS/Install FCP AI Kit.command` in Finder, or run `/bin/bash "$HOME/Downloads/FCP-AI-Kit-macOS/scripts/install.sh" --yes --agents auto`. The installer configures detected clients and writes the kit under `~/.fcp-ai-kit`.
- **PKG** — Install Node.js 20+ and ffmpeg first. With Homebrew available, run `brew install node ffmpeg` if needed. Open `FCP-AI-Kit-macOS.pkg` in Finder. The user must approve the Installer authorization dialog. The package installs to `/usr/local/lib/fcp-ai-kit`, exposes `/usr/local/bin/fcp-ai-kit`, and configures the logged-in console user's agents. If the package cannot find Node or no user is logged in, run `/usr/local/bin/fcp-ai-kit --setup --agents auto` from the intended account after installation.

For an unsigned artifact that the user has approved after verifying the checksum, ask the user to use **System Settings → Privacy & Security → Open Anyway** if macOS blocks it. For the approved ZIP folder and PKG only, the corresponding Terminal commands are as follows. Pause for the user to confirm this step.

```bash
xattr -cr "$HOME/Downloads/FCP-AI-Kit-macOS"
# For the package instead, clear attributes only on the verified package file.
xattr -cr "$HOME/Downloads/FCP-AI-Kit-macOS.pkg"
```

### Path B — Clone and build

```bash
git clone --branch develop https://github.com/DK1uTea/fcp-ai-kit.git
cd fcp-ai-kit
/bin/bash scripts/install.sh --yes --agents auto
```

Run the script from an existing checkout if one is already available. The source installer uses the `pnpm` version declared in `package.json`, with `npx` as a fallback.

The installer also supports `--agents all` or a comma-separated list such as `--agents antigravity,claude-code,codex`. For either path, use the explicitly named client when it has just been installed and auto-detection misses it. If no supported client is detected, setup installs the universal skill and prints generic stdio MCP configuration. Use `--prefix "<absolute directory>"` for a custom user installation.

## Upgrade from v1.0.0

- **ZIP or PKG.** Download the v1.1.0 package for your existing install type, verify the checksum as above, and rerun the installer over the same installation. For a custom user prefix, pass the original `--prefix`.
- **Source checkout.** From the checkout on `develop`, pull the branch and rebuild the bundle before rerunning setup.

  ```bash
  git pull --ff-only origin develop
  npx --yes pnpm@10.33.0 install --frozen-lockfile
  npx --yes pnpm@10.33.0 build
  /bin/bash scripts/install.sh --yes --agents auto
  ```

Restart the MCP client and confirm it lists 19 tools, including `fcp_animate_clips`, `fcp_set_speed`, and `fcp_add_broll`. Inspect and validate the sample timeline to verify the upgraded connection.

## Reload the MCP client

For a user installation use `"$HOME/.local/bin/fcp-ai-kit"`. For the package use `/usr/local/bin/fcp-ai-kit`. To inspect setup, run the appropriate command with `--doctor`. Look for `configured: true` and `ready: true` on the intended clients. Setup creates timestamped `.bak` files beside configs it edits. Codex TOML is reserialized on changes, so keep the backup if you want to recover comments or formatting.

| Client | User configuration | Reload and verify |
| --- | --- | --- |
| Antigravity | `~/.gemini/config/plugins/fcp-ai-kit/` | Reload the workspace or restart Antigravity. Inspect Plugins or `/mcp` and confirm the plugin and its MCP tools are enabled. The server may be shown with a plugin-prefixed name. |
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` | Quit Claude Desktop with Command-Q and reopen. Check Settings → Developer and the tool picker in a fresh chat. |
| Claude Code | `~/.claude.json` and `~/.claude/skills/fcp-rough-cut/SKILL.md` | Start a new Claude Code session and open `/mcp`. Verify `fcp-ai-kit` is connected and approve the tool if the client asks. |
| OpenAI Codex | `~/.codex/config.toml` and `~/.agents/skills/fcp-rough-cut/SKILL.md` | Run `codex mcp list`. Start a new Codex session and check the MCP menu or `/mcp` for the server. |
| Cursor | `~/.cursor/mcp.json` | Reload the window, then open Cursor Settings → MCP (Tools & MCP in some versions) and check that the server is enabled. |
| Any other stdio MCP client | Client-specific file or settings | Start with `fcp-ai-kit --print-config --format json`. Merge into the client's MCP configuration. Copy `command`, `args`, and `env` into its stdio fields. Use the client's root key, for example `servers` and `"type": "stdio"` in VS Code. For TOML use `--format toml`. For a POSIX launch command use `--format cli`. Restart or reload the client. |

Client documentation. [Antigravity plugins](https://antigravity.google/docs/plugins/) · [Claude Code MCP](https://code.claude.com/docs/en/mcp) · [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [Cursor MCP](https://cursor.com/docs/context/mcp) · [VS Code MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)

## Grant live-control permissions

Perform these steps from the AI agent that will send the live commands. The diagnostic launched from Terminal may ask for Terminal's permissions. Open Final Cut Pro, open a project, and have the agent call `fcp_live_status`.

1. If macOS asks to allow the MCP host to control **Final Cut Pro** or **System Events**, pause for the user to click **Allow**. Open **System Settings → Privacy & Security → Automation**, locate the requester shown by macOS, and allow **Final Cut Pro** and **System Events**.
2. In **System Settings → Privacy & Security → Accessibility**, have the user enable that requester. Use the **+** button to add it if needed. The requester can be the GUI client, a Terminal app, or the executable identified by the macOS prompt. Administrator authentication is a user step.
3. Quit and relaunch the requester, reload the MCP server, and run `fcp_live_status` again. Confirm `running: true`, a window title when a window is open, and `granted` when each permission is available.

The editing actions use the default keyboard shortcuts. The Export XML action opens the English File → Export XML dialog so the user can choose a destination and format. Focus the intended project timeline before running an action. [Final Cut Pro keyboard shortcuts](https://support.apple.com/guide/final-cut-pro/keyboard-shortcuts-ver90ba5929/mac) · [Manage app security on Mac](https://support.apple.com/en-us/102445)

## Verify from the connected AI agent

1. Call `fcp_doctor` with `{}`. Confirm `node.ok`, `ffmpeg.ok`, and `ffprobe.ok` are true and the intended agent has `ready: true` when auto-configured. For live control confirm Final Cut Pro and its permissions too.
2. Resolve the installed sample to an **absolute path**. For the user install that is `"$HOME/.fcp-ai-kit/examples/sample.fcpxml"`. For the package use `/usr/local/lib/fcp-ai-kit/examples/sample.fcpxml`. A checkout's `examples/sample.fcpxml` also works. Call `fcp_inspect_timeline` with `{"path":"<absolute sample path>","projectIndex":0}`.
3. Check that the response shows version `1.11`, project `Interview Rough Cut`, 24 fps, 10 seconds, and three primary storyline items (two asset clips and a gap). The first clip has the `First answer` marker. Call `fcp_validate_fcpxml` with the same path and confirm `valid: true`. The sample's demonstration media paths are placeholders, so missing media is expected.
4. Report which client connected, whether both MCP calls worked, and any missing dependencies or pending permission approvals.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| Server fails to start with a missing executable | Run the installed CLI with `--print-config`. Compare its absolute paths with your client settings. After changing Node versions, rerun `--setup` from the working Node installation and reload the client. |
| Agent installed but missing from setup output | Run the installed CLI with `--setup --agents <client-name>`, then reload. Use the names in the README. |
| Setup reports invalid JSON or TOML | Open the reported config in its client or an editor, correct the syntax, and rerun setup. Use that config's timestamped `.bak` file if you need to restore a prior state. |
| ffmpeg or ffprobe unavailable | Run `brew install ffmpeg` and check both executables within the standard MCP `PATH`. |
| macOS-only, denied, or window unavailable | Run on the Mac with Final Cut Pro open. Complete the Automation and Accessibility steps using the requester shown by macOS. |
| A newer XML version cannot be parsed | In Final Cut Pro, export XML as version 1.9–1.13 when offered. A Final Cut Pro version that supports that export may be needed. |
| Paths are missing or analysis skips a complex clip | Relink media or export a single mixed audio file and analyze it by `mediaPath`. Silence detection follows one enabled local source and linear clip timing. |
| A custom transition cannot be created | Export an example containing that transition so the kit can reuse its effect resource, or supply the installed effect's UID. Leave media handles at the edit for dissolves. |
| A saved draft includes a stale lock file | Check that no FCP AI Kit edit is active on that file, then remove the specific `.fcp-ai-kit.lock` file named in the error and retry. |

## Uninstall

For a ZIP or source install run its `scripts/uninstall.sh` or double-click **Uninstall FCP AI Kit.command**. Pass the same `--prefix` if you installed to a custom location. Agent configuration, user CLI shims, and user-installed kit files are removed. XML backups, config backups, and customized skill files are retained.

For a system package run `/usr/local/bin/fcp-ai-kit --uninstall --agents all` for each account that configured the kit. An administrator can remove the package-owned `/usr/local/lib/fcp-ai-kit` directory and the package-owned `/usr/local/bin/fcp-ai-kit` and `/usr/local/bin/fcp-ai-doctor` shims. Check ownership of those paths before removal.
