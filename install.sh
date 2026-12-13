#!/usr/bin/env bash
# Claude Eyez installer for macOS and Linux, from a cloned repository (no sudo).
# Users who did not clone the repo should use:  npx -y claude-eyez-mcp@latest setup
#
#   ./install.sh                     build + register the native host
#   ./install.sh --install-plugin    also install the Claude Code plugin (skill + MCP server)
#   ./install.sh --register-mcp      only register the MCP server in Claude Code
#   ./install.sh --with-media-tools  also install yt-dlp + ffmpeg (brew / pipx)
#   ./install.sh --skip-build        reuse an existing build
#   ./install.sh --extension-id ID   also allow another Chrome extension ID (e.g. a store build)
#   ./install.sh --uninstall
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_SCRIPT="$ROOT/mcp-server/dist/claude-eyez-mcp.mjs"
EXTENSION_ID="" SKIP_BUILD=0 INSTALL_PLUGIN=0 REGISTER_MCP=0 MEDIA=0 UNINSTALL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --skip-build) SKIP_BUILD=1 ;;
    --install-plugin) INSTALL_PLUGIN=1 ;;
    --register-mcp) REGISTER_MCP=1 ;;
    --with-media-tools) MEDIA=1 ;;
    --uninstall) UNINSTALL=1 ;;
    --extension-id) shift; EXTENSION_ID="$1" ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
  shift
done

step() { printf '\033[36m==> %s\033[0m\n' "$1"; }

step "Checking Node.js"
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node.js >= 20 is required: https://nodejs.org" >&2; exit 1; }
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 20 ] || { echo "Node.js >= 20 is required (found $("$NODE" -v))" >&2; exit 1; }

if [ "$UNINSTALL" = 1 ]; then
  if [ -f "$SERVER_SCRIPT" ]; then "$NODE" "$SERVER_SCRIPT" uninstall; else npx -y claude-eyez-mcp@latest uninstall; fi
  if command -v claude >/dev/null 2>&1; then
    claude plugin uninstall "claude-eyez@claude-eyez" >/dev/null 2>&1 || true
    claude mcp remove claude-eyez --scope user >/dev/null 2>&1 || true
  fi
  echo "Uninstalled. Remove the extension from your browser(s) manually."
  exit 0
fi

if [ "$SKIP_BUILD" = 0 ]; then
  step "Installing dependencies and building"
  (cd "$ROOT" && { [ -f package-lock.json ] && npm ci || npm install; } && npm run build)
fi
[ -f "$SERVER_SCRIPT" ] || { echo "Build output not found: $SERVER_SCRIPT" >&2; exit 1; }

step "Registering the Native Messaging host (current user only)"
if [ -n "$EXTENSION_ID" ]; then "$NODE" "$SERVER_SCRIPT" setup --extension-id "$EXTENSION_ID"; else "$NODE" "$SERVER_SCRIPT" setup; fi
if [ "$(uname -s)" = Linux ] && { [ -d /snap/firefox ] || command -v flatpak >/dev/null 2>&1; }; then
  echo "    Note: Snap/Flatpak builds of Firefox/Chromium may block native messaging hosts; prefer the .deb/.rpm or official tarball."
fi

if [ "$INSTALL_PLUGIN" = 1 ]; then
  step "Installing the Claude Code plugin (skill + MCP server)"
  if command -v claude >/dev/null 2>&1; then
    claude plugin marketplace add "$ROOT"
    claude plugin install "claude-eyez@claude-eyez"
  else
    echo "    claude CLI not found: install the plugin from Claude Code with /plugin (see README)."
  fi
elif [ "$REGISTER_MCP" = 1 ]; then
  step "Registering the MCP server in Claude Code (user scope, without the skill)"
  command -v claude >/dev/null 2>&1 && claude mcp add --scope user claude-eyez -- "$NODE" "$SERVER_SCRIPT" || echo "    claude CLI not found."
fi

if [ "$MEDIA" = 1 ]; then
  step "Installing yt-dlp and ffmpeg"
  if command -v brew >/dev/null 2>&1; then
    brew install yt-dlp ffmpeg
  else
    command -v pipx >/dev/null 2>&1 && pipx install yt-dlp || echo "    Install yt-dlp: https://github.com/yt-dlp/yt-dlp#installation"
    command -v ffmpeg >/dev/null 2>&1 || echo "    Install ffmpeg with your package manager (e.g. sudo apt install ffmpeg)"
  fi
  echo "    Optional (videos without captions): pipx install whisper-ctranslate2  or  pip install faster-whisper"
fi

cat <<EOF

Done. Next steps:
  1. Chrome/Brave/Edge: chrome://extensions -> Developer mode -> "Load unpacked" -> $ROOT/extension/dist/chrome
  2. Firefox: about:debugging#/runtime/this-firefox -> "Load Temporary Add-on" -> $ROOT/extension/dist/firefox/manifest.json
  3. Restart Claude Code, click the Claude Eyez icon (Alt+Shift+E) on a tab and ask:
     "use Claude Eyez to read my current tab".
EOF
