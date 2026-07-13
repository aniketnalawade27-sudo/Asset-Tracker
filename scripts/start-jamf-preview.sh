#!/bin/zsh
set -e

APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

export ASSETFLOW_DATA_DIR="${ASSETFLOW_DATA_DIR:-$APP_ROOT/.dev-data}"
export ASSETFLOW_WEB_HOST="${ASSETFLOW_WEB_HOST:-127.0.0.1}"
export ASSETFLOW_WEB_PORT="${ASSETFLOW_WEB_PORT:-4174}"
export ASSETFLOW_AUDIT_USER="${ASSETFLOW_AUDIT_USER:-Jamf Preview Engineer}"
export ASSETFLOW_JAMF_FIXTURE="${ASSETFLOW_JAMF_FIXTURE:-$APP_ROOT/fixtures/jamf-sample.json}"

cd "$APP_ROOT"
npm run build
exec "./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" web/server.js
