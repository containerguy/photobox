#!/usr/bin/env bash
# Set up the Photobox on a Raspberry Pi (Raspberry Pi OS 64-bit).
# Run inside the cloned repository:  bash deploy/install-pi.sh
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_USER="${SUDO_USER:-$USER}"
if [ "$RUN_USER" = "root" ]; then echo "Please run as a normal user (not as root)."; exit 1; fi

echo "== Packages =="
sudo apt-get update
sudo apt-get install -y cups printer-driver-gutenprint fonts-dejavu-core build-essential python3 curl ca-certificates

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "== Node.js 22 =="
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "== Printing permissions =="
sudo usermod -aG lpadmin "$RUN_USER"
sudo systemctl enable --now cups

echo "== Dependencies =="
cd "$DIR/backend"
npm ci --omit=dev

if [ ! -f "$DIR/backend/config.json" ]; then
  cp "$DIR/deploy/config.example.json" "$DIR/backend/config.json"
  echo "Created config.json: $DIR/backend/config.json"
fi

# Installed before the rename to Photobox: take over the secrets and stop the old service
if [ ! -f /etc/photobox.env ] && [ -f /etc/fotobox.env ]; then
  sudo cp -p /etc/fotobox.env /etc/photobox.env
fi
if systemctl list-unit-files fotobox.service >/dev/null 2>&1 && [ -f /etc/systemd/system/fotobox.service ]; then
  sudo systemctl disable --now fotobox || true
  sudo rm -f /etc/systemd/system/fotobox.service
fi

if [ ! -f /etc/photobox.env ]; then
  printf '# Secrets of the Photobox. Never put them into the repository.\n# PHOTOBOX_SMTP_PASS=\n# PHOTOBOX_EMERGENCY_HASH=\n# PHOTOBOX_LANG=en\n' | sudo tee /etc/photobox.env >/dev/null
  sudo chmod 600 /etc/photobox.env
fi

echo "== Service =="
sed -e "s|__USER__|$RUN_USER|g" -e "s|__DIR__|$DIR|g" "$DIR/deploy/photobox.service" | sudo tee /etc/systemd/system/photobox.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable photobox
sudo systemctl restart photobox
sleep 2
sudo systemctl --no-pager --lines=8 status photobox || true

IP="$(hostname -I | awk '{print $1}')"
echo
echo "Done. The Photobox runs on http://$IP:3000"
echo "Next steps are in the wiki (reverse proxy, printer, mail): https://github.com/containerguy/photobox/wiki"
echo "The printer is addressed via Wi-Fi: enter its IP address in the admin UI under \"Printers\"."
