#!/bin/bash
set -e

REPO='https://github.com/DK1uTea/fcp-ai-kit'
LATEST="$REPO/releases/latest/download"
ORIGINAL_ARGS=("$@")
AGENTS=auto
YES=0
OPEN_PRIVACY=0
PREFIX="$HOME/.fcp-ai-kit"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --agents|--prefix)
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        printf 'Missing value for %s\n' "$1" >&2
        exit 2
      fi
      if [ "$1" = --agents ]; then AGENTS=$2; else PREFIX=$2; fi
      shift 2 ;;
    --yes) YES=1; shift ;;
    --open-privacy) OPEN_PRIVACY=1; shift ;;
    --help|-h)
      printf '%s\n' 'Usage: install.sh [--agents auto|all|LIST] [--yes] [--open-privacy] [--prefix DIR]'
      exit ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; exit 2 ;;
  esac
done

if [ "$(uname -s)" != Darwin ]; then
  printf '%s\n' 'FCP AI Kit installation requires macOS.' >&2
  exit 1
fi
if [ "$(id -u)" = 0 ]; then
  printf '%s\n' 'Run install.sh as the macOS account that will use the AI agent.' >&2
  exit 1
fi

TEMP=$(mktemp -d "${TMPDIR:-/tmp}/fcp-ai-kit.XXXXXXXX")
trap 'rm -rf -- "$TEMP"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

SOURCE=''
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SOURCE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
fi

if [ -z "$SOURCE" ] || [ ! -f "$SOURCE/scripts/common.sh" ]; then
  if curl -fsSL --retry 2 "$LATEST/FCP-AI-Kit-macOS.zip" -o "$TEMP/FCP-AI-Kit-macOS.zip"; then
    curl -fsSL --retry 2 "$LATEST/SHA256SUMS.txt" -o "$TEMP/SHA256SUMS.txt"
    while read -r checksum filename; do
      if [ "$filename" = FCP-AI-Kit-macOS.zip ] && [[ "$checksum" =~ ^[[:xdigit:]]{64}$ ]]; then
        printf '%s  %s\n' "$checksum" "$filename"
      fi
    done < "$TEMP/SHA256SUMS.txt" > "$TEMP/ZIP.SHA256"
    (cd "$TEMP" && test -s ZIP.SHA256 && shasum -a 256 -c ZIP.SHA256)
    /usr/bin/ditto -x -k "$TEMP/FCP-AI-Kit-macOS.zip" "$TEMP/unpacked"
    SOURCE="$TEMP/unpacked/FCP-AI-Kit-macOS"
  else
    printf '%s\n' 'Prebuilt release unavailable. Building from the develop branch.'
    command -v git >/dev/null 2>&1 || { printf '%s\n' 'Install Git or Xcode Command Line Tools, then retry.' >&2; exit 1; }
    git clone --depth 1 --branch develop "$REPO.git" "$TEMP/source"
    SOURCE="$TEMP/source"
  fi
  /bin/bash "$SOURCE/scripts/install.sh" "${ORIGINAL_ARGS[@]}"
  exit
fi

# shellcheck source=scripts/common.sh
. "$SOURCE/scripts/common.sh"
export PATH="$PATH:$KIT_MAC_PATH"

confirm() {
  if [ "$YES" = 1 ]; then return; fi
  local answer=''
  if [ ! -t 1 ] || ! { printf '%s [y/N] ' "$1" >/dev/tty && IFS= read -r answer </dev/tty; }; then
    printf '%s\n' 'Rerun with --yes to install missing dependencies non-interactively.' >&2
    return 1
  fi
  case "$answer" in y|Y|yes|YES) return 0 ;; *) return 1 ;; esac
}

NODE=$(kit_find_node) || NODE=''
if [ -z "$NODE" ] || ! kit_media_ready; then
  BREW=$(kit_find_brew) || BREW=''
  if [ -z "$BREW" ]; then
    confirm 'Install Homebrew to provide Node.js and ffmpeg?' || exit 1
    curl -fsSL --retry 2 'https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh' -o "$TEMP/homebrew.sh"
    if [ "$YES" = 1 ]; then
      NONINTERACTIVE=1 /bin/bash "$TEMP/homebrew.sh"
    else
      /bin/bash "$TEMP/homebrew.sh" </dev/tty
    fi
    BREW=$(kit_find_brew)
  fi
  if [ -z "$NODE" ]; then
    confirm 'Install Node.js using Homebrew?' || exit 1
    "$BREW" install node
    NODE=$(kit_find_node)
  fi
  if ! kit_media_ready; then
    confirm 'Install ffmpeg and ffprobe using Homebrew?' || exit 1
    "$BREW" install ffmpeg
    kit_media_ready || { printf '%s\n' 'ffmpeg and ffprobe must be available in the standard macOS MCP PATH.' >&2; exit 1; }
  fi
fi

# Make the validated Node.js available to pnpm and its child processes.
PATH="$(dirname -- "$NODE"):$PATH"
export PATH

if [ ! -f "$SOURCE/dist/server.mjs" ]; then
  (
    cd "$SOURCE"
    PNPM_VERSION=$("$NODE" -p 'require("./package.json").packageManager')
    if command -v pnpm >/dev/null 2>&1 && [ "pnpm@$(pnpm --version)" = "$PNPM_VERSION" ]; then
      PNPM=(pnpm)
    elif command -v npx >/dev/null 2>&1; then
      PNPM=(npx --yes "$PNPM_VERSION")
    else
      printf '%s\n' 'Place pnpm or npm/npx on PATH to build from source.' >&2
      exit 1
    fi
    "${PNPM[@]}" install --frozen-lockfile
    "${PNPM[@]}" build
  )
fi

mkdir -p -- "$PREFIX"
PREFIX=$(cd -- "$PREFIX" && pwd -P)
if [ "$PREFIX" = "$KIT_SYSTEM_PREFIX" ]; then
  printf '%s\n' 'Use the macOS package to install to the system prefix.' >&2
  exit 1
fi
if [ -e "$PREFIX/server.mjs" ] && ! grep -qFx 'fcp-ai-kit' "$PREFIX/.fcp-ai-kit-install" 2>/dev/null; then
  printf 'Another server.mjs exists in %s. Choose a separate --prefix.\n' "$PREFIX" >&2
  exit 1
fi
mkdir -p -- "$PREFIX/examples" "$PREFIX/docs" "$PREFIX/scripts" "$HOME/.local/bin"
printf '%s\n' 'fcp-ai-kit' > "$PREFIX/.fcp-ai-kit-install"
STAGED_SERVER=$(mktemp "$PREFIX/.fcp-ai-kit.XXXXXXXX")
/usr/bin/install -m 755 "$SOURCE/dist/server.mjs" "$STAGED_SERVER"
mv -f -- "$STAGED_SERVER" "$PREFIX/server.mjs"
printf '%s\n' "$NODE" > "$PREFIX/node-path"
/usr/bin/install -m 644 "$SOURCE/scripts/common.sh" "$PREFIX/scripts/common.sh"
/usr/bin/install -m 644 "$SOURCE/examples/sample.fcpxml" "$PREFIX/examples/sample.fcpxml"
/usr/bin/install -m 644 "$SOURCE/docs/AI_AGENT_INSTALL_GUIDE.md" "$PREFIX/docs/AI_AGENT_INSTALL_GUIDE.md"

install_shim() {
  local destination="$1/$2" option="$3" staged
  if [ -L "$destination" ] || { [ -e "$destination" ] && ! grep -qFx '# Managed by FCP AI Kit user installer' "$destination"; }; then
    printf 'Existing command preserved at %s\n' "$destination" >&2
    return
  fi
  staged=$(mktemp "$1/.fcp-ai-kit.XXXXXXXX")
  {
    printf '%s\n' '#!/bin/bash' '# Managed by FCP AI Kit user installer'
    printf '# Prefix %q\n' "$PREFIX"
    printf 'PREFIX=%q\n' "$PREFIX"
    printf '%s\n' '. "$PREFIX/scripts/common.sh"' \
      'NODE=$(kit_saved_node "$PREFIX") || { printf "%s\n" "Node.js 20 or later is required." >&2; exit 1; }'
    printf '%s' 'exec "$NODE" "$PREFIX/server.mjs"'
    if [ -n "$option" ]; then printf ' %s' "$option"; fi
    printf ' "$@"\n'
  } > "$staged"
  chmod 755 "$staged"
  mv -f -- "$staged" "$destination"
}

for BIN_DIR in "$HOME/.local/bin" /usr/local/bin; do
  if [ -d "$BIN_DIR" ] && [ -w "$BIN_DIR" ]; then
    install_shim "$BIN_DIR" fcp-ai-kit ''
    install_shim "$BIN_DIR" fcp-ai-doctor --doctor
  fi
done

SETUP_STATUS=0
"$NODE" "$PREFIX/server.mjs" --setup --agents "$AGENTS" || SETUP_STATUS=$?
"$NODE" "$PREFIX/server.mjs" --doctor

if [ "$OPEN_PRIVACY" = 1 ]; then
  /usr/bin/open 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation'
fi

printf 'Reload your MCP client. Installed server: %s/server.mjs\n' "$PREFIX"
printf 'For a custom MCP client, run: %q %q --print-config\n' "$NODE" "$PREFIX/server.mjs"
printf 'Install guide: %s/docs/AI_AGENT_INSTALL_GUIDE.md\n' "$PREFIX"
exit "$SETUP_STATUS"
