#!/bin/bash
# Mock core-banking server setup (IDT-105). Runs once as root from the EC2 instance's UserData,
# after template.yaml has copied s3://crm-deploy-<acct>/mock-core-banking/ to /opt/mock-core-banking.
#
#   setup.sh <crm/sftp secret ARN or name> <region>
#
# Result:
#   - crmfeed: SFTP only, read-only, chrooted to /home/crmfeed, sees just /outbound, no shell
#   - root login off; password login off for everyone except crmfeed
#   - crmfeed's password = the "password" field of the crm/sftp secret
#   - 17:00 UTC (01:00 SGT) daily: generate the transaction file for the Singapore day that has just ended
#     (yesterday in Singapore time). Row timestamps inside the file stay UTC.
#   - 16:30 UTC daily: delete files whose modification time is over 30 days old
# Safe to run again.
set -euo pipefail

SECRET_ID="${1:?usage: setup.sh <secret-id> <region>}"
REGION="${2:?usage: setup.sh <secret-id> <region>}"
APP_DIR=/opt/mock-core-banking
USER_NAME=crmfeed
CHROOT=/home/$USER_NAME
OUTBOUND=$CHROOT/outbound
LOG=/var/log/crm-mock-bank.log

log() { echo "[setup] $*"; }

# ---------- packages: cron is not installed on Amazon Linux 2023 by default ----------
log "installing cronie"
dnf install -y -q cronie
systemctl enable --now crond

# ---------- time zone data: the generator cuts each file at Singapore midnight (Asia/Singapore) ----------
log "checking the Asia/Singapore time zone data"
dnf install -y -q tzdata
python3 -c "from zoneinfo import ZoneInfo; ZoneInfo('Asia/Singapore')"

# ---------- the SFTP user ----------
if ! id "$USER_NAME" >/dev/null 2>&1; then
    log "creating $USER_NAME"
    useradd --no-create-home --home-dir "$CHROOT" --shell /sbin/nologin "$USER_NAME"
fi
usermod --shell /sbin/nologin "$USER_NAME"

# sshd requires the chroot and every folder above it to be owned by root and not group/other-writable.
mkdir -p "$OUTBOUND"
chown root:root "$CHROOT"
chmod 755 "$CHROOT"
# outbound: root writes (the generator runs as root); crmfeed's group can read. setgid keeps new
# files in the crmfeed group.
chown root:"$USER_NAME" "$OUTBOUND"
chmod 2750 "$OUTBOUND"

# ---------- password from Secrets Manager (never echoed or logged) ----------
log "setting the $USER_NAME password from the secret"
SECRET_JSON="$(aws secretsmanager get-secret-value --region "$REGION" --secret-id "$SECRET_ID" \
    --query SecretString --output text)"
PASSWORD="$(printf '%s' "$SECRET_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["password"])')"
unset SECRET_JSON
printf '%s:%s\n' "$USER_NAME" "$PASSWORD" | chpasswd
unset PASSWORD

# ---------- sshd ----------
# A drop-in read before the main config and the AMI's own drop-ins: for global options the first
# value wins, so these override them. The Match block only relaxes things for crmfeed.
log "configuring sshd"
cat > /etc/ssh/sshd_config.d/10-crm-mock-bank.conf <<EOF
# Managed by mock-core-banking/setup/setup.sh
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
AllowTcpForwarding no
X11Forwarding no
PermitTunnel no
AllowAgentForwarding no

Match User $USER_NAME
    PasswordAuthentication yes
    ChrootDirectory $CHROOT
    ForceCommand internal-sftp -R
    PermitTTY no
EOF
chmod 600 /etc/ssh/sshd_config.d/10-crm-mock-bank.conf
sshd -t
systemctl restart sshd

# ---------- schedule (server clock is UTC) ----------
log "scheduling the generator and the cleanup"
cat > /etc/cron.d/crm-mock-bank <<EOF
# Managed by mock-core-banking/setup/setup.sh. Times are UTC (SGT = UTC+8).
SHELL=/bin/bash
PATH=/usr/sbin:/usr/bin:/sbin:/bin
# 16:30 UTC: remove files written more than 30 days (43200 min) ago (by modification time, not the date in the name,
# so a backfill's older-dated files survive until ingestion has read them)
30 16 * * * root find $OUTBOUND -maxdepth 1 -type f -name 'transactions_*.csv' -mmin +43200 -print -delete >> $LOG 2>&1
# 17:00 UTC = 01:00 SGT, an hour before ingestion at 02:00 SGT: yesterday's file (the Singapore day that has just ended)
0 17 * * * root /usr/bin/python3 $APP_DIR/generate-transactions/generate_transactions.py --out $OUTBOUND --accounts $APP_DIR/fixtures/accounts.json >> $LOG 2>&1
EOF
chmod 644 /etc/cron.d/crm-mock-bank
touch "$LOG"

log "done. Backfill once with:"
log "  sudo python3 $APP_DIR/generate-transactions/generate_transactions.py --backfill 90 --out $OUTBOUND --accounts $APP_DIR/fixtures/accounts.json"
