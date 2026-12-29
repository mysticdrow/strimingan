#!/usr/bin/env bash
# Installs Strimingan for the current user, or removes it with "uninstall". Needs no root.
# Ratings, lists and settings live elsewhere and are never touched.
set -euo pipefail

port=4777
source_dir="$(cd "$(dirname "$0")/.." && pwd)"
app_dir="${XDG_DATA_HOME:-$HOME/.local/share}/strimingan"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
desktop="${XDG_DATA_HOME:-$HOME/.local/share}/applications/strimingan.desktop"

if [[ "${1:-}" == uninstall ]]; then
  systemctl --user disable --now strimingan.socket strimingan.service 2>/dev/null || true
  rm -f "$units/strimingan.socket" "$units/strimingan.service" "$desktop"
  rm -rf "$app_dir"
  systemctl --user daemon-reload
  echo "Strimingan removed. Your ratings and settings were kept."
  exit 0
fi

node="$(command -v node)"
"$node" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' \
  || { echo "Node.js 22.18 or newer is required." >&2; exit 1; }
[[ -f "$source_dir/dist/index.html" ]] || { echo "Run 'npm install && npm run build' first." >&2; exit 1; }

systemctl --user stop strimingan.socket strimingan.service 2>/dev/null || true
mkdir -p "$app_dir" "$units" "$(dirname "$desktop")"
for part in server shared dist; do
  rm -rf "${app_dir:?}/$part"
  cp -r "$source_dir/$part" "$app_dir/"
done
cp "$source_dir/package.json" "$app_dir/"

# GNOME remembers an icon by its path, so a changed icon gets a new name.
rm -f "$app_dir"/icon-*.svg
icon="$app_dir/icon-$(cksum < "$source_dir/dist/icon.svg" | cut -d' ' -f1).svg"
cp "$source_dir/dist/icon.svg" "$icon"

# systemd keeps the port open and starts the app on the first visit; the app exits when idle.
cat > "$units/strimingan.socket" <<EOF
[Unit]
Description=Strimingan, film and series browser

[Socket]
ListenStream=127.0.0.1:$port

[Install]
WantedBy=sockets.target
EOF
cat > "$units/strimingan.service" <<EOF
[Unit]
Description=Strimingan, film and series browser

[Service]
ExecStart="$node" "$app_dir/server/main.ts"
Environment=STRIMINGAN_PORT=$port
NoNewPrivileges=yes
EOF
cat > "$desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Strimingan
Comment=Films and series on your services, with IMDb scores and an assistant
Comment[es]=Películas y series de tus plataformas, con notas de IMDb y un asistente
Comment[pl]=Filmy i seriale z Twoich platform, z ocenami IMDb i asystentem
Exec=xdg-open http://127.0.0.1:$port/
Icon=$icon
Categories=AudioVideo;Video;
Keywords=film;movie;series;serial;netflix;imdb;
EOF

systemctl --user daemon-reload
systemctl --user enable --now strimingan.socket
echo "Strimingan is ready: http://127.0.0.1:$port/"
