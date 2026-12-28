# GroupGuide AI — Windows 10 PM2 Auto-Start Setup Script
# Run in PowerShell as Administrator from the project root directory.

$ErrorActionPreference = "Stop"

Write-Host "1. Installing PM2 globally..." -ForegroundColor Green
npm install -g pm2 pm2-windows-startup

Write-Host "2. Building GroupGuide AI (dashboard + server bundle)..." -ForegroundColor Green
npm run build

Write-Host "3. Starting GroupGuide AI under PM2 (single instance)..." -ForegroundColor Green
pm2 delete groupguide-ai 2>$null | Out-Null
pm2 start dist-server/server.js --name groupguide-ai --max-memory-restart 512M --restart-delay 5000

Write-Host "4. Saving PM2 process list..." -ForegroundColor Green
pm2 save

Write-Host "5. Registering PM2 startup on Windows boot..." -ForegroundColor Green
pm2-startup install

Write-Host ""
Write-Host "Done! GroupGuide AI will start automatically whenever Windows boots." -ForegroundColor Cyan
Write-Host "Check status anytime with: pm2 status" -ForegroundColor Gray
Write-Host "View live logs with:       pm2 logs groupguide-ai" -ForegroundColor Gray
