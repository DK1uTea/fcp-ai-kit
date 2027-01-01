#!/bin/bash
set -e

ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
. "$ROOT/scripts/common.sh"
kit_require_macos
NODE=$(kit_find_node) || { printf '%s\n' 'Packaging requires Node.js 20 or later.' >&2; exit 1; }
VERSION=$(cd "$ROOT" && "$NODE" -p 'require("./package.json").version')

WORK=$(mktemp -d "${TMPDIR:-/tmp}/fcp-ai-release.XXXXXXXX")
trap 'rm -rf -- "$WORK"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
OUTPUT="$ROOT/release"
case "${1:-}" in
  '') ;;
  --dry-run) OUTPUT="$WORK/release" ;;
  *) printf '%s\n' 'Usage: build-macos-release.sh [--dry-run]' >&2; exit 2 ;;
esac

if [ ! -f "$ROOT/dist/server.mjs" ]; then
  (cd "$ROOT" && pnpm build)
fi

DIST="$WORK/FCP-AI-Kit-macOS"
SYSROOT="$WORK/payload"
PREFIX="$SYSROOT/usr/local/lib/fcp-ai-kit"
mkdir -p "$DIST/dist" "$DIST/docs" "$PREFIX/scripts" "$PREFIX/examples" "$PREFIX/docs" "$SYSROOT/usr/local/bin" "$WORK/pkg-scripts" "$OUTPUT"

/usr/bin/install -m 755 "$ROOT/dist/server.mjs" "$DIST/dist/server.mjs"
/usr/bin/install -m 755 "$ROOT/dist/server.mjs" "$PREFIX/server.mjs"
for DIR in plugin skills rules examples; do
  /usr/bin/ditto --norsrc "$ROOT/$DIR" "$DIST/$DIR"
done
mkdir -p "$DIST/scripts"
for SCRIPT in common.sh install.sh uninstall.sh doctor.sh; do
  /usr/bin/install -m 755 "$ROOT/scripts/$SCRIPT" "$DIST/scripts/$SCRIPT"
done
/usr/bin/install -m 644 "$ROOT/scripts/common.sh" "$PREFIX/scripts/common.sh"
/usr/bin/install -m 644 "$ROOT/examples/sample.fcpxml" "$PREFIX/examples/sample.fcpxml"
/usr/bin/install -m 644 "$ROOT/docs/AI_AGENT_INSTALL_GUIDE.md" "$PREFIX/docs/AI_AGENT_INSTALL_GUIDE.md"
/usr/bin/install -m 644 "$ROOT/docs/AI_AGENT_INSTALL_GUIDE.md" "$DIST/docs/AI_AGENT_INSTALL_GUIDE.md"
for LAUNCHER in "$ROOT"/installer/*.command; do
  /usr/bin/install -m 755 "$LAUNCHER" "$DIST/$(basename -- "$LAUNCHER")"
done

/usr/bin/install -m 755 "$ROOT/installer/package/postinstall" "$WORK/pkg-scripts/postinstall"
for NAME in fcp-ai-kit fcp-ai-doctor; do
  /usr/bin/install -m 755 "$ROOT/installer/package/$NAME" "$SYSROOT/usr/local/bin/$NAME"
done
/usr/bin/pkgbuild --root "$SYSROOT" --install-location / --ownership recommended \
  --scripts "$WORK/pkg-scripts" --identifier io.github.dk1utea.fcp-ai-kit --version "$VERSION" "$WORK/component.pkg"
/usr/bin/productbuild --package "$WORK/component.pkg" "$WORK/FCP-AI-Kit-macOS.pkg"
/usr/bin/ditto -c -k --norsrc --keepParent "$DIST" "$WORK/FCP-AI-Kit-macOS.zip"

# Validate both artifact layouts without installing into the runner's system.
pkgutil --expand-full "$WORK/FCP-AI-Kit-macOS.pkg" "$WORK/expanded"
find "$WORK/expanded" -type f -path '*/usr/local/lib/fcp-ai-kit/server.mjs' > "$WORK/pkg-server"
[ -s "$WORK/pkg-server" ]
/usr/bin/ditto -x -k "$WORK/FCP-AI-Kit-macOS.zip" "$WORK/unpacked"
ARCHIVE="$WORK/unpacked/FCP-AI-Kit-macOS"
[ -x "$ARCHIVE/Install FCP AI Kit.command" ]
[ -f "$ARCHIVE/examples/sample.fcpxml" ]
"$NODE" "$ARCHIVE/dist/server.mjs" --help >/dev/null

(
  cd "$WORK"
  shasum -a 256 FCP-AI-Kit-macOS.pkg FCP-AI-Kit-macOS.zip > SHA256SUMS.txt
  shasum -a 256 -c SHA256SUMS.txt
)
for FILE in FCP-AI-Kit-macOS.pkg FCP-AI-Kit-macOS.zip SHA256SUMS.txt; do
  mv -f -- "$WORK/$FILE" "$OUTPUT/$FILE"
done
if [ "${1:-}" = --dry-run ]; then
  printf '%s\n' 'Verified the macOS package and ZIP.'
else
  printf 'Release files written to %s\n' "$OUTPUT"
fi
