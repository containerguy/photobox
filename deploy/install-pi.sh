#!/usr/bin/env bash
# Fotobox auf dem Raspberry Pi einrichten (Raspberry Pi OS 64-bit).
# Aufruf im geklonten Repo:  bash deploy/install-pi.sh
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_USER="${SUDO_USER:-$USER}"
if [ "$RUN_USER" = "root" ]; then echo "Bitte als normaler Benutzer starten (nicht als root)."; exit 1; fi

echo "== Pakete =="
sudo apt-get update
sudo apt-get install -y cups printer-driver-gutenprint fonts-dejavu-core build-essential python3 curl ca-certificates

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "== Node.js 22 =="
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

echo "== Druckrechte =="
sudo usermod -aG lpadmin "$RUN_USER"
sudo systemctl enable --now cups

echo "== Abhängigkeiten =="
cd "$DIR/backend"
npm ci --omit=dev

if [ ! -f "$DIR/backend/config.json" ]; then
  cp "$DIR/deploy/config.example.json" "$DIR/backend/config.json"
  echo "config.json angelegt: $DIR/backend/config.json"
fi

if [ ! -f /etc/fotobox.env ]; then
  printf '# Geheimnisse der Fotobox. Nie ins Repo legen.\n# FOTOBOX_SMTP_PASS=\n# FOTOBOX_EMERGENCY_HASH=\n' | sudo tee /etc/fotobox.env >/dev/null
  sudo chmod 600 /etc/fotobox.env
fi

echo "== Dienst =="
sed -e "s|__USER__|$RUN_USER|g" -e "s|__DIR__|$DIR|g" "$DIR/deploy/fotobox.service" | sudo tee /etc/systemd/system/fotobox.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable fotobox
sudo systemctl restart fotobox
sleep 2
sudo systemctl --no-pager --lines=8 status fotobox || true

IP="$(hostname -I | awk '{print $1}')"
echo
echo "Fertig. Die Fotobox läuft auf http://$IP:3000"
echo "Nächste Schritte stehen in der README.md (Nginx Proxy Manager, Drucker, Mail)."
echo "Gutenprint-Version: $(dpkg-query -W -f='${Version}' printer-driver-gutenprint 2>/dev/null || echo unbekannt) (SELPHY CP1500 braucht 5.3.5 oder neuer)"
