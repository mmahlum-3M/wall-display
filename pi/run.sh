#!/bin/bash
# Starts the player and keeps it running:  run.sh <Home Assistant address> <rotation>
# The player downloads a new version of itself as next.py. That one runs on trial, marked by the
# file "trial", until it has shown that it works by deleting the mark. If it stops or hangs before
# that, the previous version comes back. Every step can be repeated after a power cut.
cd "$(dirname "$0")" || exit 1
python="${WALL_DISPLAY_PYTHON:-$PWD/.venv/bin/python}"
export QT_QPA_PLATFORM="${QT_QPA_PLATFORM_OVERRIDE:-wayland;xcb}" WALL_DISPLAY_RESTARTS=1

while true; do
    if [ -s next.py ]; then
        [ -e trial ] || { cp player.py previous.tmp && sync && mv previous.tmp previous.py; }
        touch trial && sync && mv next.py player.py && sync
        echo "Trying the new version"
    fi
    "$python" player.py --server "$1" --rotate "$2" &
    player=$!
    watcher=
    if [ -e trial ]; then
        ( sleep "${WALL_DISPLAY_TRIAL:-240}"; [ -e trial ] && kill -KILL "$player" ) 2>/dev/null &
        watcher=$!
    fi
    wait "$player"
    code=$?
    [ -z "$watcher" ] || kill "$watcher" 2>/dev/null
    [ "$code" = 0 ] && exit 0
    if [ -e trial ] && [ -s previous.py ] && [ "$code" != 143 ]; then  # 143: the Pi is shutting down
        echo "The new version did not work (code $code). Going back to the previous one"
        sha256sum < player.py | cut -d ' ' -f 1 > refused
        cp previous.py player.tmp && sync && mv player.tmp player.py && rm -f trial && sync
    fi
    [ -s next.py ] || sleep "${WALL_DISPLAY_PAUSE:-5}"
done
