# FCP AI Kit

FCP AI Kit lets a local AI agent inspect Final Cut Pro timelines, assemble rough cuts, remove silence, and add markers, transitions, and subtitles. It runs on macOS as one Node.js stdio MCP server and reads `.fcpxml` files and `.fcpxmld` bundles in versions 1.9–1.13. Offline XML tools also run on Linux and Windows.

## Install on macOS

- **Ask your AI agent to install it.** Give it the [AI Agent Install Guide](docs/AI_AGENT_INSTALL_GUIDE.md) and ask it to run the setup and smoke test on your Mac.
- **PKG.** Download `FCP-AI-Kit-macOS.pkg` from the [latest release](https://github.com/DK1uTea/fcp-ai-kit/releases/latest) and open it in Finder. Have Node.js 20+ and ffmpeg installed first.
- **ZIP.** Extract `FCP-AI-Kit-macOS.zip` from the same release and double-click **Install FCP AI Kit.command**. It can install missing dependencies with Homebrew.
- **Terminal.** Use the installer to download the prebuilt release or build from the `develop` branch if no prebuilt release is available.

```bash
curl -fsSL https://raw.githubusercontent.com/DK1uTea/fcp-ai-kit/develop/scripts/install.sh | /bin/bash
```

User installs live at `~/.fcp-ai-kit` and put commands in `~/.local/bin`. The package installs to `/usr/local/lib/fcp-ai-kit` with shims in `/usr/local/bin`. Run `fcp-ai-doctor` to check dependencies and client configuration. Use `~/.local/bin/fcp-ai-doctor` if your shell has yet to load that directory on `PATH`.

### Bắt đầu nhanh

Tải bản ZIP, giải nén rồi mở **Install FCP AI Kit.command** trên Mac. Khởi động lại ứng dụng AI và yêu cầu chạy `fcp_doctor` để kiểm tra. Bạn cũng có thể gửi [hướng dẫn cài đặt](docs/AI_AGENT_INSTALL_GUIDE.md) cho AI agent và nhờ cài đặt, cấu hình và kiểm tra bằng file mẫu.

## AI agents

| Client | Setup name | What setup installs |
| --- | --- | --- |
| Antigravity | `antigravity` | Plugin with MCP config, editing rules, and skill |
| Claude Desktop | `claude-desktop` | User MCP config |
| Claude Code | `claude-code` | User MCP config and skill |
| OpenAI Codex | `codex` | User MCP TOML and universal skill |
| Cursor | `cursor` | Global MCP config |
| Any stdio MCP client | — | Generate paths with `fcp-ai-kit --print-config --format json\|toml\|cli` |

Use `fcp-ai-kit --setup --agents auto` to configure detected clients, `--agents all` for all five, or pass a comma-separated list. Restart the client after changing its configuration.

## MCP tools

| Tool | What it does |
| --- | --- |
| `fcp_inspect_timeline` | Lists projects and summarizes a project's runtime, frame rate, spine, markers, and transitions |
| `fcp_list_assets` | Lists media assets, local paths, duration, stream flags, and availability |
| `fcp_validate_fcpxml` | Checks XML structure, references, durations, and spine timing |
| `fcp_import_to_fcp` | Validates, backs up, and opens the file or bundle in Final Cut Pro |
| `fcp_backup_manage` | Lists snapshots or restores one by ID |
| `fcp_detect_silence` | Finds silent intervals and suggested keep ranges on a file or clip |
| `fcp_remove_silence` | Removes silence from selected audio clips or the primary storyline |
| `fcp_cut_and_trim` | Batches delete, keep-only, trim, split, and reorder operations |
| `fcp_insert_transitions` | Adds Cross Dissolve or a specified effect at cut points |
| `fcp_add_markers` | Adds standard, chapter, and to-do markers |
| `fcp_add_subtitles` | Adds lane-1 Basic Titles from SRT or structured captions |
| `fcp_extract_rough_cut` | Builds a single project from an ordered list of keep ranges |
| `fcp_live_status` | Checks Final Cut Pro, window title, and macOS permissions |
| `fcp_live_action` | Runs a supported shortcut or opens the Export XML dialog |
| `fcp_live_navigate` | Moves to timecode, neighboring edits, or by a signed number of frames |
| `fcp_doctor` | Checks Node, ffmpeg, Final Cut Pro, and MCP client configurations |

Primary storyline indices are zero-based and exclude transitions. A `cutIndices` entry is the index of the clip on the right of a cut. An edit batch uses the indices from the result of each preceding operation. `trim_start` and `trim_end` take the amount of time to remove, and `split_at` takes seconds from the start of the visible clip. Times for markers, subtitles, and unscoped keep ranges are seconds from project start. Keep ranges with a `clipIndex` are relative to that clip.

Edits default to `<name>.edited.fcpxml`, and rough cuts default to `<name>.rough-cut.fcpxml`. Pass `inPlace: true` to edit a source in place with an automatic snapshot. Bundle edits address `Info.fcpxml`. For best results, preview silence ranges and leave source handles for transitions. Inspect and validate before import. Live commands require macOS Automation and Accessibility approval and follow the active Final Cut Pro timeline and selection.

## Development

```bash
pnpm install --frozen-lockfile
pnpm verify
node dist/server.mjs --doctor
```

`pnpm verify` runs the type checker, ESLint, Vitest, and the standalone bundle build. On macOS, run `/bin/bash installer/build-macos-release.sh` to create the package, ZIP, and checksums under `release/`. Use [the sample timeline](examples/sample.fcpxml) to verify a fresh MCP connection.
