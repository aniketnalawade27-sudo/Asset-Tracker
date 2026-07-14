#!/bin/zsh
set -e

APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

export ASSETFLOW_DATA_DIR="$APP_ROOT/.dev-data/live-current"
export ASSETFLOW_WEB_HOST="127.0.0.1"
export ASSETFLOW_WEB_PORT="4175"
export ASSETFLOW_AUDIT_USER="Jamf Live Test Engineer"
unset ASSETFLOW_JAMF_FIXTURE

cd "$APP_ROOT"
npm run build
exec "./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" web/server.js
