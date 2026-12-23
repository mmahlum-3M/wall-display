#!/bin/bash
# Installs the Wall Display player on Raspberry Pi OS (64-bit, with desktop).
# Run as the normal user:  bash install.sh <Home Assistant address> [rotation: 0, 90, 180 or 270]
set -euo pipefail
server="${1:?Usage: bash install.sh <Home Assistant address> [rotation]}"
rotate="${2:-0}"
[[ "$server" =~ ^[A-Za-z0-9.:-]+$ && "$rotate" =~ ^(0|90|180|270)$ ]] || { echo "Check the address and rotation."; exit 1; }
[ "$(id -u)" -ne 0 ] || { echo "Run this without sudo."; exit 1; }
[ "$(getconf LONG_BIT)" = 64 ] || { echo "This needs the 64-bit Raspberry Pi OS."; exit 1; }

here="$(cd "$(dirname "$0")" && pwd)"
app="$HOME/wall-display"
sudo apt-get update
sudo apt-get install -y python3-venv libegl1 libgl1 libxcb-cursor0 libxkbcommon-x11-0 fonts-roboto
sudo apt-get install -y wlopm || echo "Without wlopm, an off screen is black but its backlight stays on."
mkdir -p "$app" "$HOME/.config/autostart"
[ "$here" = "$app" ] || cp "$here/player.py" "$here/requirements.txt" "$app/"
python3 -m venv "$app/.venv"
"$app/.venv/bin/pip" install --upgrade -r "$app/requirements.txt"

cat > "$app/run.sh" <<RUN
#!/bin/bash
# Starts the player, and starts it again if it stops with an error.
export QT_QPA_PLATFORM="wayland;xcb" WALL_DISPLAY_RESTARTS=1
until "$app/.venv/bin/python" "$app/player.py" --server "$server" --rotate "$rotate"; do sleep 5; done
RUN
chmod +x "$app/run.sh"
cat > "$HOME/.config/autostart/wall-display.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=Wall Display
Exec=$app/run.sh
DESK
sudo raspi-config nonint do_blanking 1   # keep the screen from going blank
echo "Done. Restart the Pi (sudo reboot) and the player will start."
