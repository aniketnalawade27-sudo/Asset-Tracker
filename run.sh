#!/bin/zsh
# Launch the Asset Tracker app in development mode.
# Double-click in Finder, or run ./run.sh from Terminal.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
if [ ! -d node_modules ]; then
  echo "Installing dependencies (first run only)…"
  npm install --registry https://registry.npmmirror.com
fi
npm run dev
