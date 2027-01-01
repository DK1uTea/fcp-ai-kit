#!/bin/bash
set -e
SOURCE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
. "$SOURCE/common.sh"
kit_require_macos
if [ "$#" -eq 2 ] && [ "$1" = --prefix ]; then
  PREFIX=$2
elif [ "$#" -eq 0 ]; then
  PREFIX=$(kit_choose_prefix)
else
  printf '%s\n' 'Usage: uninstall.sh [--prefix DIR]' >&2
  exit 2
fi
if [ "$(id -u)" = 0 ]; then
  printf '%s\n' 'Run uninstall.sh as the macOS account that uses the AI agent.' >&2
  exit 1
fi
[ -f "$PREFIX/server.mjs" ] || { printf '%s\n' 'FCP AI Kit is already absent from this prefix.'; exit; }
PREFIX=$(cd -- "$PREFIX" && pwd -P)
if [ "$PREFIX" != "$KIT_SYSTEM_PREFIX" ] && ! grep -qFx 'fcp-ai-kit' "$PREFIX/.fcp-ai-kit-install" 2>/dev/null; then
  printf 'No FCP AI Kit installation marker was found in %s. Check --prefix.\n' "$PREFIX" >&2
  exit 1
fi
NODE=$(kit_saved_node "$PREFIX") || { printf '%s\n' 'Install Node.js 20 or later to remove agent entries and their assets.' >&2; exit 1; }
"$NODE" "$PREFIX/server.mjs" --uninstall --agents all

if [ "$PREFIX" = "$KIT_SYSTEM_PREFIX" ]; then
  printf '%s\n' 'User configuration removed. Removing the system package payload requires an administrator.'
  exit
fi

for BIN_DIR in "$HOME/.local/bin" /usr/local/bin; do
  for NAME in fcp-ai-kit fcp-ai-doctor; do
    SHIM="$BIN_DIR/$NAME"
    if [ ! -L "$SHIM" ] && [ -f "$SHIM" ] && grep -qFx '# Managed by FCP AI Kit user installer' "$SHIM" &&
        grep -qFx "$(printf '# Prefix %q' "$PREFIX")" "$SHIM"; then
      rm -- "$SHIM"
    fi
  done
done

rm -f -- "$PREFIX/server.mjs" "$PREFIX/node-path" "$PREFIX/.fcp-ai-kit-install" \
  "$PREFIX/examples/sample.fcpxml" "$PREFIX/docs/AI_AGENT_INSTALL_GUIDE.md" "$PREFIX/scripts/common.sh"
rmdir -- "$PREFIX/examples" "$PREFIX/docs" "$PREFIX/scripts" "$PREFIX" 2>/dev/null || true
printf '%s\n' 'FCP AI Kit was removed. Backups remain available.'
