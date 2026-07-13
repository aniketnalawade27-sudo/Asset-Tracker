#!/bin/zsh
set -u

APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERVER_HOST="${ASSETFLOW_WEB_HOST:-127.0.0.1}"
PORT="${ASSETFLOW_WEB_PORT:-4173}"
BROWSER_HOST="$SERVER_HOST"
OPEN_BROWSER="${ASSETFLOW_OPEN_BROWSER:-1}"

if [ "${1:-}" = "--no-open" ]; then
  OPEN_BROWSER="0"
fi

if [ "$BROWSER_HOST" = "0.0.0.0" ]; then
  BROWSER_HOST="127.0.0.1"
fi

URL="http://${BROWSER_HOST}:${PORT}/"
LOG_DIR="$HOME/Library/Logs/AssetFlow"
LOG_FILE="$LOG_DIR/web.log"
PID_FILE="$LOG_DIR/web.pid"

mkdir -p "$LOG_DIR"

show_error() {
  local message="$1"
  echo "$message" >> "$LOG_FILE"
  if command -v osascript >/dev/null 2>&1; then
    /usr/bin/osascript -e "display alert \"AssetFlow Web\" message \"${message}\" as warning" >/dev/null 2>&1
  fi
}

open_browser() {
  if [ "$OPEN_BROWSER" = "1" ]; then
    /usr/bin/open "$URL"
  fi
}

site_is_ready() {
  /usr/bin/curl -fsS --max-time 2 "$URL" >/dev/null 2>&1
}

wait_for_site() {
  local tries=40
  local count=0
  while [ "$count" -lt "$tries" ]; do
    if site_is_ready; then
      return 0
    fi
    sleep 0.5
    count=$((count + 1))
  done
  return 1
}

cd "$APP_ROOT" || {
  show_error "Could not find the AssetFlow project folder: $APP_ROOT"
  exit 1
}

echo "" >> "$LOG_FILE"
echo "[$(/bin/date '+%Y-%m-%d %H:%M:%S')] Launch requested" >> "$LOG_FILE"

if site_is_ready; then
  echo "AssetFlow Web is already running at $URL" >> "$LOG_FILE"
  open_browser
  exit 0
fi

if [ ! -f "$APP_ROOT/dist/index.html" ]; then
  echo "dist/index.html is missing. Building the web app first." >> "$LOG_FILE"
  export PATH="/opt/homebrew/opt/node@22/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"
  if ! npm run build >> "$LOG_FILE" 2>&1; then
    show_error "AssetFlow Web could not build. Check the log at $LOG_FILE"
    exit 1
  fi
fi

ELECTRON_APP="$APP_ROOT/node_modules/electron/dist/Electron.app"
ELECTRON_BIN="$ELECTRON_APP/Contents/MacOS/Electron"
if [ ! -x "$ELECTRON_BIN" ]; then
  show_error "Electron was not found at $ELECTRON_BIN. Open the desktop app once or run npm install in the project folder."
  exit 1
fi

echo "Starting AssetFlow Web at http://${SERVER_HOST}:${PORT}" >> "$LOG_FILE"
if [ "$SERVER_HOST" = "127.0.0.1" ] && [ "$PORT" = "4173" ]; then
  /usr/bin/open -na "$ELECTRON_APP" --args "$APP_ROOT/web/server.js" >> "$LOG_FILE" 2>&1
else
  ASSETFLOW_WEB_HOST="$SERVER_HOST" ASSETFLOW_WEB_PORT="$PORT" nohup "$ELECTRON_BIN" "$APP_ROOT/web/server.js" >> "$LOG_FILE" 2>&1 &
  echo "$!" > "$PID_FILE"
fi

if wait_for_site; then
  echo "AssetFlow Web is ready at $URL" >> "$LOG_FILE"
  open_browser
  exit 0
fi

show_error "AssetFlow Web did not start on $URL. Check the log at $LOG_FILE"
exit 1
