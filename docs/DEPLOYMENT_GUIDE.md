# TradePulse X – Ubuntu VPS & Docker Deployment Guide

## 1. Prerequisites
- Ubuntu 22.04 / 24.04 LTS VPS
- Docker Engine & Docker Compose plugin (`docker compose version`)
- Domain name pointing to VPS IP (for HTTPS via Certbot / Let's Encrypt)

## 2. Environment Setup
1. Clone repository and copy `.env.example`:
   ```bash
   cp .env.example .env
   ```
2. Generate strong secrets for `JWT_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `TRADINGVIEW_WEBHOOK_SECRET`, and `ADMIN_PASSWORD`.
3. Never bake `.env` into Docker images; pass via `env_file` at runtime.

## 3. Start Stack with Docker Compose
```bash
docker compose up -d --build
```
Run Prisma migrations and seed initial exchanges/instruments/strategy:
```bash
docker compose exec api npx --workspace=@tradepulse/database prisma migrate deploy
docker compose exec api npm --workspace=@tradepulse/database run seed
```

## 4. HTTPS Reverse Proxy (Nginx + Certbot on Host)
Terminate TLS at host Nginx (port 443 -> `http://127.0.0.1:8080`) using Let's Encrypt:
```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo certbot --nginx -d tradepulse.example.com
```
Ensure WebSocket upgrade headers (`Upgrade` and `Connection "upgrade"`) are forwarded for `/socket.io/`.

## 5. Backups & Maintenance
- Backup MySQL: `./scripts/backup-db.sh ./backups`
- Restore MySQL: `./scripts/restore-db.sh ./backups/<file>.sql.gz`
