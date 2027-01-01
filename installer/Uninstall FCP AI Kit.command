#!/bin/bash
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
if [ ! -d "$HERE/scripts" ]; then HERE=$(dirname -- "$HERE"); fi
/bin/bash "$HERE/scripts/uninstall.sh" "$@"
STATUS=$?
if [ -t 0 ]; then read -r -p 'Press Return to close this window. ' UNUSED; fi
exit "$STATUS"
