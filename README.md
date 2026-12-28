# GroupGuide AI — WhatsApp Group Guide Bot

**GroupGuide AI** is a full-stack WhatsApp Group Guide Bot built with Node.js, Express, Socket.IO, native SQLite (`node:sqlite`), React, Tailwind CSS, and `@whiskeysockets/baileys`.

It pairs with your WhatsApp account via a live QR code rendered directly inside the password-protected dark web dashboard, persists your session securely on disk, manages multiple WhatsApp groups independently, executes **37 real commands**, and supports legal MP3 audio delivery.

---

## Features

- **Real WhatsApp QR & Pairing Code Linking**: Connect either by scanning a live QR code (`qrcode` + `@whiskeysockets/baileys`) or by entering an 8-character **Pairing Code** linked to your phone number (**WhatsApp → Linked Devices → Link a Device → Link with phone number instead**). Credentials persist securely inside `auth_session/`.
- **Auto-Reconnect & Resilience**: Safely handles disconnects with exponential backoff and keeps the server alive without crashing on network hiccups or remote logouts.
- **Persistent SQLite Database**: Stores global settings, per-group rules/toggles, warning history, member reports, command usage counts, daily analytics, activity logs, and local audio metadata in `data/groupguide.sqlite`.
- **Command Access Policy (Owner & Group Admin)**:
  - **Owner**: Full bot control (all 37 commands, global settings, dashboard login, immune to moderation).
  - **Group Admin**: Access to all 37 bot commands (General, Moderation, Utility, and Music) inside their group.
  - **Member**: Blocked from executing bot commands (receives an access-denied notice).
- **Real-Time Socket.IO Dashboard**: Home overview, QR Connection page, Group Management, Commands directory, Music Queue & local MP3 library, Warnings & Reports, Activity Logs, Statistics (Recharts), and Global Settings.

---

## All 37 Commands

### General (1–10)
1. `!help` — Display all available commands.
2. `!menu` — Display the bot menu.
3. `!ping` — Check if the bot is online and measure response time.
4. `!info` — Show bot information.
5. `!groupinfo` — Display group information and active protection flags.
6. `!rules` — Display custom group rules.
7. `!admins` — List group administrators.
8. `!members` — Show group member count.
9. `!owner` — Show bot owner information.
10. `!about` — Explain what GroupGuide AI does.

### Moderation (11–20, Admin Required)
11. `!warn @user [reason]` — Warn a member (auto-kicks at `maxWarnings` when bot is admin).
12. `!warnings @user` — Check a member's warning history.
13. `!resetwarn @user` — Reset a member's warnings.
14. `!kick @user` — Remove a member *(requires Bot Admin)*.
15. `!promote @user` — Promote a member to admin *(requires Bot Admin)*.
16. `!demote @user` — Remove admin privileges *(requires Bot Admin)*.
17. `!tagall [message]` — Mention all group members.
18. `!mute` — Restrict messaging to admins only *(requires Bot Admin)*.
19. `!unmute` — Restore normal group messaging *(requires Bot Admin)*.
20. `!delete` — Delete a quoted message *(requires Bot Admin for other members' messages)*.

### Utility (21–30)
21. `!poll Question | Option 1 | Option 2` — Create a native WhatsApp poll.
22. `!announce <message>` — Send an announcement mentioning everyone *(Admin)*.
23. `!welcome on/off` — Toggle welcome messages *(Admin)*.
24. `!goodbye on/off` — Toggle goodbye messages *(Admin)*.
25. `!antispam on/off` — Toggle anti-spam flood protection *(Admin)*.
26. `!antilink on/off` — Toggle unwanted link protection *(Admin)*.
27. `!setrules <rules>` — Set custom group rules *(Admin)*.
28. `!report @user [reason]` — Report a member to group admins.
29. `!groupstats` — Show group activity statistics.
30. `!botstatus` — Show connection and runtime status.

### Music (31–37, Authorized Legal Audio Only)
31. `!play <song name>` — Search authorized MP3 sources (local uploaded MP3s, Audius public API, or Creative Commons Internet Archive audio), validate MP3 headers & size limit, and send audio directly to WhatsApp.
32. `!skip` — Skip the active track and move to the next queued song *(Admin)*.
33. `!stop` — Clear and stop the music queue *(Admin)*.
34. `!queue` — Display requested songs waiting in queue.
35. `!nowplaying` — Show the currently active track.
36. `!pause` — Mark queue state as paused *(Admin)*.
37. `!resume` — Resume paused queue state *(Admin)*.

> **Music Licensing Notice**: GroupGuide AI strictly refuses to download copyrighted music from unauthorized sources. If a song cannot legally be obtained as an MP3 from Audius, licensed Internet Archive entries, or your uploaded local library (`music_library/`), the bot explains that it is unavailable.

---

## Security & Safeguards

- **Dashboard Authentication**: Protected by salted `scrypt` password hashing. On first run (when `DASHBOARD_ADMIN_PASSCODE` is empty), claim your owner password via the inline setup screen. Tokens are kept strictly in memory and verified on both REST APIs and Socket.IO handshakes.
- **Session File Protection**: `auth_session/`, `data/`, `music_library/`, and `logs/` are gitignored and never exposed over HTTP endpoints.
- **Input Validation & Parameterized SQL**: All REST inputs are validated with `zod`, all SQLite queries are parameterized, and file uploads verify `.mp3` extension, MP3 frame headers, size limits, and strict path containment.
- **Anti-Spam Protection**: Built-in command cooldowns prevent bot abuse and reduce account-restriction risk.

---

## Unofficial Library Risks & Limitations (Baileys)

GroupGuide AI uses **`@whiskeysockets/baileys`**, an open-source WhatsApp Web Multi-Device client.
- It is **not** an official Meta API and is **not** affiliated with WhatsApp.
- Automated accounts risk temporary or permanent restrictions if used for spam, unsolicited bulk messages, or aggressive polling.
- Recommended best practices: run on a dedicated phone number, respect WhatsApp rate limits, keep command cooldowns active, and keep `auth_session/` private.
- For commercial/enterprise SLAs and official compliance, use the **WhatsApp Business Platform Cloud API**.

---

## Running Locally on Windows 10

### Prerequisites
- **Node.js v22 LTS** or newer (required for built-in `node:sqlite`): https://nodejs.org/
- Git (optional, or extract the ZIP directly).

### Step-by-Step Setup

1. Open **PowerShell** or **Command Prompt** inside the project folder.
2. Copy the example environment file:
   ```cmd
   copy .env.example .env
   ```
3. *(Optional)* Open `.env` in Notepad and set:
   - `OWNER_NUMBER` (digits only, e.g., `27821234567`)
   - `OWNER_NAME`
   - `DASHBOARD_ADMIN_PASSCODE` (leave blank to claim a password in the browser on first visit)
4. Install dependencies:
   ```cmd
   npm install
   ```
5. Start the bot and web dashboard:
   ```cmd
   npm run dev
   ```
6. Open your browser to:
   ```
   http://localhost:3000
   ```
7. Claim your owner password (or enter `DASHBOARD_ADMIN_PASSCODE`).
8. Navigate to **QR Connection**, click **Generate QR Code**, and scan it on your phone via **WhatsApp → Linked Devices → Link a Device**.
9. Once connected, click **Sync Groups** in the dashboard to configure rules, moderation flags, and announcements for each group.

### Auto Start System (PM2 on Windows 10)

GroupGuide AI includes a production-ready **Auto Start System** managed by PM2:
- **`ecosystem.config.js`**: Runs a single fork instance (`instances: 1`) with automatic crash recovery, memory restart limit (`512M`), and persistent logs inside `logs/`.
- **Single-Instance Lockfile (`data/groupguide.lock`)**: Prevents duplicate processes from starting and colliding over `auth_session/`.
- **Saved Session Guarantee**: WhatsApp session credentials are **never** automatically deleted on disconnects, restarts, or logged-out events.
- **Reconnect Policy**: Retries failed connections **every 10 seconds** for the first **10 consecutive retries**, then continues retrying with progressive extended delays (`30s`, `60s`, `120s`, `300s`).
- **State Restoration**: Restores SQLite database, group settings, command stats, and active music queues automatically on boot.
- **Dashboard Controls**: Use **Start Bot**, **Stop Bot**, **Restart Bot**, **Auto Start: ON/OFF** (default **ON**), and live **Connection Status** directly in the web dashboard.

Run in **PowerShell as Administrator** on Windows 10:
```powershell
npm run build
powershell -ExecutionPolicy Bypass -File scripts\setup-pm2-windows.ps1
```

Useful PM2 commands:
```cmd
pm2 status
pm2 logs groupguide-ai
pm2 restart groupguide-ai
pm2 stop groupguide-ai
```

On **Linux / macOS**:
```bash
chmod +x scripts/setup-pm2-linux.sh
./scripts/setup-pm2-linux.sh
```

### Manual Production Build (without PM2)
```cmd
npm run build
set NODE_ENV=production&& npm start
```

---

## Project Structure

```
server.ts                  # Express + HTTP + Socket.IO + Vite entrypoint
src/
  server/
    config.ts              # Environment variables & path confinement
    database.ts            # SQLite schema & parameterized queries
    logger.ts              # File + SQLite + Socket.IO event logger
    auth.ts                # Owner setup/login (scrypt + Bearer tokens)
    permissions.ts         # RBAC, cooldowns, anti-spam & link detection
    music.ts               # Legal MP3 search, validation & queue manager
    commands.ts            # All 37 working WhatsApp commands
    whatsapp.ts            # Baileys socket, QR engine & group automation
    routes.ts              # REST API routes & MP3 upload handling
  shared/
    types.ts               # Shared TypeScript interfaces
  components/              # Dashboard UI views (Home, QR, Groups, etc.)
  lib/api.ts               # Typed API client
  App.tsx                  # Main workspace shell & Socket.IO sync
  index.css                # Tailwind v4 & dark emerald 3D theme styles
```
