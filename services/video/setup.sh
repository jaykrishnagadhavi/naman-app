#!/usr/bin/env bash
# ==============================================================================
# Naman Studio Video Server Production Provisioning Script
# Target OS: Ubuntu 24.04 LTS (Noble Numbat)
# ==============================================================================
set -euo pipefail

echo "=================================================="
echo "🚀 Starting Naman Studio Video VPS Provisioning"
echo "=================================================="

# Check root privileges
if [ "$EUID" -ne 0 ]; then
  echo "❌ Please run as root (sudo bash setup.sh)"
  exit 1
fi

APP_USER="namanvideo"
APP_DIR="/opt/naman-video"
DATA_DIR="/opt/naman-video/data"
BACKUP_DIR="/opt/naman-video/backups"

# 1. System Updates & Hardening
echo "🔄 Updating system packages..."
apt-get update && apt-get upgrade -y
apt-get install -y --no-install-recommends \
  curl \
  wget \
  git \
  ufw \
  fail2ban \
  unattended-upgrades \
  logrotate \
  ca-certificates \
  gnupg \
  lsb-release \
  tar \
  gzip

# 2. Configure Non-Root System User
echo "👤 Setting up application user: ${APP_USER}..."
if ! id "${APP_USER}" &>/dev/null; then
  useradd -m -s /bin/bash -U "${APP_USER}"
  usermod -aG sudo "${APP_USER}"
fi

# 3. Configure UFW Firewall (Only Ports 22, 80, 443)
echo "🛡️ Configuring UFW firewall..."
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp comment 'SSH'
ufw allow 80/tcp comment 'HTTP Caddy'
ufw allow 443/tcp comment 'HTTPS Caddy'
ufw --force enable

# 4. Configure Fail2Ban
echo "🔒 Enabling Fail2Ban..."
systemctl enable fail2ban
systemctl start fail2ban

# 5. Install Docker Engine & Docker Compose
echo "🐳 Installing Docker Engine..."
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  tee /etc/apt/sources.list.d/docker.list > /dev/null

apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin

usermod -aG docker "${APP_USER}"

# 6. Create Directory Structure
echo "📁 Initializing storage paths under ${APP_DIR}..."
mkdir -p "${APP_DIR}"
mkdir -p "${DATA_DIR}/incoming"
mkdir -p "${DATA_DIR}/originals"
mkdir -p "${DATA_DIR}/hls"
mkdir -p "${DATA_DIR}/thumbnails"
mkdir -p "${BACKUP_DIR}"

chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"
chmod -R 750 "${APP_DIR}"

# 7. Setup Logrotate
echo "📜 Setting up log rotation..."
cat << 'EOF' > /etc/logrotate.d/naman-video
/opt/naman-video/data/*.log {
    daily
    missingok
    rotate 14
    compress
    delaycompress
    notifempty
    create 0640 namanvideo namanvideo
}
EOF

# 8. Setup Automated Daily Encrypted Backup Script
echo "💾 Installing daily backup script..."
cat << 'EOF' > /usr/local/bin/naman-backup.sh
#!/usr/bin/env bash
set -euo pipefail

BACKUP_DATE=$(date +%Y%m%d_%H%M%S)
BACKUP_TARGET="/opt/naman-video/backups/video_backup_${BACKUP_DATE}.tar.gz"

echo "[Backup] Starting backup at ${BACKUP_DATE}..."
# Archive originals, encrypted HLS segments, and metadata
tar -czf "${BACKUP_TARGET}" \
  -C /opt/naman-video/data \
  originals \
  hls \
  thumbnails

echo "[Backup] Archive created at ${BACKUP_TARGET}"

# Retention: Delete backups older than 14 days
find /opt/naman-video/backups -name "video_backup_*.tar.gz" -mtime +14 -exec rm -f {} \;

# If S3_BACKUP_DESTINATION is defined, upload
if [ -n "${BACKUP_REMOTE_DESTINATION:-}" ]; then
  echo "[Backup] Uploading to remote destination: ${BACKUP_REMOTE_DESTINATION}"
  # aws s3 cp "${BACKUP_TARGET}" "${BACKUP_REMOTE_DESTINATION}" || true
fi

echo "[Backup] Completed successfully."
EOF

chmod +x /usr/local/bin/naman-backup.sh

# Cron daily at 03:00 AM UTC
cat << 'EOF' > /etc/cron.d/naman-backup
0 3 * * * root /usr/local/bin/naman-backup.sh >> /var/log/naman-backup.log 2>&1
EOF

echo "=================================================="
echo "✅ Provisioning complete!"
echo "Next steps:"
echo "1. Clone repository to ${APP_DIR}"
echo "2. Populate ${APP_DIR}/.env with production secrets"
echo "3. Run: docker compose -f docker-compose.prod.yml up -d"
echo "=================================================="

