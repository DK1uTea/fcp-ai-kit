#!/bin/bash

KIT_MAC_PATH='/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'
KIT_SYSTEM_PREFIX='/usr/local/lib/fcp-ai-kit'

kit_require_macos() {
  if [ "$(uname -s)" != Darwin ]; then
    printf '%s\n' 'FCP AI Kit installation requires macOS.' >&2
    return 1
  fi
}

kit_homebrew_paths() {
  if [ "$(uname -m)" = arm64 ] || [ "$(sysctl -in hw.optional.arm64 2>/dev/null)" = 1 ]; then
    printf '%s\n' /opt/homebrew/bin /usr/local/bin
  else
    printf '%s\n' /usr/local/bin /opt/homebrew/bin
  fi
}

kit_find_brew() {
  local candidate directory
  while IFS= read -r directory; do
    if [ -x "$directory/brew" ]; then
      printf '%s\n' "$directory/brew"
      return
    fi
  done < <(kit_homebrew_paths)
  candidate=$(type -P brew) || return 1
  [ -x "$candidate" ] && printf '%s\n' "$candidate"
}

kit_find_node() {
  local candidate directory
  candidate=$(type -P node) || candidate=''
  for candidate in "$candidate" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node /bin/node; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      if "$candidate" -e 'if (+process.versions.node.split(".")[0] < 20) process.exit(1); console.log(process.execPath)' 2>/dev/null; then
        return
      fi
    fi
  done
  while IFS= read -r directory; do
    for candidate in "$directory"/../opt/node@*/bin/node; do
      if [ -x "$candidate" ] && "$candidate" -e 'if (+process.versions.node.split(".")[0] < 20) process.exit(1); console.log(process.execPath)' 2>/dev/null; then
        return
      fi
    done
  done < <(kit_homebrew_paths)
  return 1
}

kit_media_ready() {
  PATH="$KIT_MAC_PATH" /bin/bash -c 'ffmpeg -version && ffprobe -version' >/dev/null 2>&1
}

kit_choose_prefix() {
  if [ -f "$HOME/.fcp-ai-kit/server.mjs" ]; then
    printf '%s\n' "$HOME/.fcp-ai-kit"
  elif [ -f "$KIT_SYSTEM_PREFIX/server.mjs" ]; then
    printf '%s\n' "$KIT_SYSTEM_PREFIX"
  else
    printf '%s\n' "$HOME/.fcp-ai-kit"
  fi
}

kit_saved_node() {
  local node_path=''
  if [ -f "$1/node-path" ]; then
    IFS= read -r node_path < "$1/node-path"
  fi
  if [ -n "$node_path" ] && [ -x "$node_path" ]; then
    printf '%s\n' "$node_path"
  else
    kit_find_node
  fi
}
