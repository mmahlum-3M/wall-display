#!/bin/bash
# Installs the Wall Display player on Raspberry Pi OS (64-bit, with desktop).
# Run as the normal user:  bash install.sh <Home Assistant address> [rotation: auto, 0, 90, 180 or 270]
set -euo pipefail
server="${1:?Usage: bash install.sh <Home Assistant address> [rotation]}"
rotate="${2:-auto}"
[[ "$server" =~ ^[A-Za-z0-9.:-]+$ && "$rotate" =~ ^(auto|0|90|180|270)$ ]] || { echo "Check the address and rotation."; exit 1; }
[ "$(id -u)" -ne 0 ] || { echo "Run this without sudo."; exit 1; }
[ "$(getconf LONG_BIT)" = 64 ] || { echo "This needs the 64-bit Raspberry Pi OS."; exit 1; }

here="$(cd "$(dirname "$0")" && pwd)"
app="$HOME/wall-display"
apt="sudo apt-get -o DPkg::Lock::Timeout=600"  # a new system may still be updating itself
$apt update
$apt install -y python3-venv libegl1 libgl1 libxcb-cursor0 libxkbcommon-x11-0 fonts-roboto
$apt install -y wlopm || echo "Without wlopm, an off screen is black but its backlight stays on."
mkdir -p "$app" "$HOME/.config/autostart"
[ "$here" = "$app" ] || cp "$here/player.py" "$here/requirements.txt" "$app/"
python3 -m venv "$app/.venv"
"$app/.venv/bin/pip" install --upgrade -r "$app/requirements.txt"
QT_QPA_PLATFORM=offscreen "$app/.venv/bin/python" -c "
import aiohttp
from PySide6.QtQml import QJSEngine
from PySide6.QtWidgets import QApplication
QApplication([]); assert QJSEngine().evaluate('6 * 7').toInt() == 42" \
  || { echo "The player can't run on this Pi: its graphics library does not start. Nothing was set to start by itself."; exit 1; }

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
Exec=systemd-cat -t wall-display $app/run.sh
DESK
sudo raspi-config nonint do_blanking 1 || echo "Turn off screen blanking yourself, in the Pi's settings."
sudo raspi-config nonint do_boot_behaviour B4 || echo "Turn on automatic sign-in to the desktop yourself, in the Pi's settings."
echo "Done. Restart the Pi (sudo reboot) and the player will start."
