#!/usr/bin/env bash
set -euo pipefail

echo "1. Installing PM2 globally..."
npm install -g pm2

echo "2. Building GroupGuide AI (dashboard + server bundle)..."
npm run build

echo "3. Starting GroupGuide AI under PM2 (single instance)..."
pm2 delete groupguide-ai >/dev/null 2>&1 || true
pm2 start ecosystem.config.js

echo "4. Saving PM2 process list..."
pm2 save

echo "5. Configure startup hook (run the printed command with sudo if prompted):"
pm2 startup
