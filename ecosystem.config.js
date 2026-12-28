/**
 * PM2 Process Manager Configuration for GroupGuide AI
 *
 * Usage:
 *   npm run build
 *   pm2 start ecosystem.config.js
 *   pm2 save
 *
 * Note: Enforces a single fork instance (instances: 1) so multiple bot
 * processes never fight over the same WhatsApp Baileys auth_session/.
 * On older PM2 versions (< 5.3) with "type": "module" in package.json,
 * rename this file to ecosystem.config.cjs or run:
 *   pm2 start dist-server/server.js --name groupguide-ai
 */
export default {
  apps: [
    {
      name: 'groupguide-ai',
      script: './dist-server/server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      min_uptime: '10s',
      restart_delay: 5000,
      max_restarts: 50,
      exp_backoff_restart_delay: 2000,
      max_memory_restart: '512M',
      kill_timeout: 8000,
      merge_logs: true,
      out_file: './logs/pm2-out.log',
      error_file: './logs/pm2-error.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
      },
    },
  ],
};
