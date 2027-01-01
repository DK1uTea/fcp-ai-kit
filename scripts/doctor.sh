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
  printf '%s\n' 'Usage: doctor.sh [--prefix DIR]' >&2
  exit 2
fi
[ -f "$PREFIX/server.mjs" ] || { printf '%s\n' 'Install FCP AI Kit first.' >&2; exit 1; }
NODE=$(kit_saved_node "$PREFIX") || { printf '%s\n' 'Install Node.js 20 or later, then retry.' >&2; exit 1; }
exec "$NODE" "$PREFIX/server.mjs" --doctor
