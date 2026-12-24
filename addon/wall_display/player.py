"""Wall Display player: shows the display chosen for this screen in Home Assistant.

    python player.py --server 192.168.1.10            full screen
    python player.py --server localhost --window      in a window
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit

import aiohttp
from PySide6.QtCore import QBuffer, QIODevice, QObject, QPointF, QRect, QRectF, QSize, Qt, QTimer, Signal, Slot
from PySide6.QtGui import (QColor, QFont, QFontDatabase, QFontMetricsF, QImage, QImageReader, QKeySequence,
                           QPainter, QPainterPath, QPen, QPixmap, QRadialGradient, QRegion, QShortcut, QTransform)
from PySide6.QtQml import QJSEngine
from PySide6.QtWidgets import QApplication, QWidget

VERSION = "0.16.0"
APP = Path(__file__).resolve()
TRIAL = APP.with_name("trial")  # there while run.sh tries out a new version of this file
TRIAL_SECONDS = 20  # how long a new version must work before it is kept
REFUSED_FOR = 24 * 3600  # seconds before a version that failed is tried again
POWER_HOLD = 60  # seconds a power problem stays reported, so a short dip is not missed
STALE_AFTER = 60  # seconds without a connection before sensor values are blanked
FADE_OFF, FADE_ON, DIM = 6, 3, 2  # seconds to go dark before the screen turns off, to come on, and to change brightness
RISE_WAIT, RISE = 1, 4  # seconds until a slideshow's photo fades in after the screen came on, and how long that takes
PHOTO_WAIT = 3  # seconds a change of display waits for its first photo
PHOTO_CACHE = 1024 ** 3
VIDEO_AHEAD = 3  # pictures of a video that may be on their way at once
WEIGHTS = {"light": 300, "regular": 400, "medium": 500, "bold": 700}


def write(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with tmp.open("wb") as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())  # or a power cut could leave an empty file under the real name
    tmp.replace(path)


def message(*lines: str) -> dict:
    """A plain display for the player's own messages."""
    return {"width": 1080, "height": 1920, "widgets": [
        {"type": "text", "text": t, "x": 90, "y": 800 + i * 110, "w": 900, "h": 90 if i == 0 else 40,
         "color": "#96BCEF"} for i, t in enumerate(lines)]}


def health() -> dict:
    """What this computer can say about itself; anything it does not know is left out."""
    out = {"disk_free": round(100 * (d := shutil.disk_usage(Path.home())).free / d.total)}

    def read(path: str) -> str:
        try:
            return Path(path).read_text()
        except OSError:
            return ""

    if (heat := read("/sys/class/thermal/thermal_zone0/temp")).strip().isdigit():
        out["cpu_temperature"] = round(int(heat) / 1000, 1)
    memory = {k: int(v.split()[0]) for k, _, v in (r.partition(":") for r in read("/proc/meminfo").splitlines()) if v.strip()}
    if memory.get("MemTotal") and "MemAvailable" in memory:
        out["memory_used"] = round(100 * (1 - memory["MemAvailable"] / memory["MemTotal"]))
    for row in read("/proc/net/wireless").splitlines()[2:]:
        parts = row.split()
        if len(parts) > 3:
            out["wifi_signal"] = round(float(parts[3].rstrip(".")))
    return out


class Power:
    """The Raspberry Pi's own warning that its power supply is too weak. Knows nothing on other computers."""

    def __init__(self, sensors: Path = Path("/sys/class/hwmon")) -> None:
        self.alarm: Path | None = None
        self.dipped = False  # at any time since the Pi started
        self.until = 0.0
        try:
            self.alarm = next((d / "in0_lcrit_alarm" for d in sensors.glob("*") if (d / "name").read_text().strip() == "rpi_volt"), None)
        except OSError:
            pass
        if self.alarm:
            try:  # the firmware remembers dips from before this program started
                said = subprocess.run(["vcgencmd", "get_throttled"], capture_output=True, text=True, timeout=5).stdout
                self.dipped = bool(int(said.partition("=")[2], 16) & 0x10001)
            except (OSError, ValueError, subprocess.SubprocessError):
                pass

    def facts(self) -> dict:
        try:
            if self.alarm and self.alarm.read_text().strip() == "1":
                self.dipped, self.until = True, time.monotonic() + POWER_HOLD
        except OSError:
            return {}
        if not self.alarm:
            return {}
        return {"power_low": "ON" if time.monotonic() < self.until else "OFF", "power_dipped": "ON" if self.dipped else "OFF"}


class Panel:
    """The real monitor: power, and backlight where there is one. Without these the picture is
    simply drawn black or darker."""

    def __init__(self) -> None:
        self.light = next((d for d in Path("/sys/class/backlight").glob("*") if os.access(d / "brightness", os.W_OK)), None) \
            if Path("/sys/class/backlight").is_dir() else None
        self.lock = threading.Lock()
        self.now: tuple | None = None

    def set(self, on: bool, brightness: int) -> None:
        threading.Thread(target=self.apply, args=(on, brightness), daemon=True).start()

    def apply(self, on: bool, brightness: int) -> None:
        with self.lock:
            try:
                if self.light and self.now != (on, brightness):
                    top = int((self.light / "max_brightness").read_text())
                    (self.light / "brightness").write_text(str(max(1, round(top * brightness / 100))))
                if self.now is None or self.now[0] != on:
                    word = "on" if on else "off"
                    if os.environ.get("WAYLAND_DISPLAY") and shutil.which("wlopm"):
                        subprocess.run(["wlopm", f"--{word}", "*"], timeout=10, check=True)
                    elif os.environ.get("DISPLAY") and shutil.which("xset"):
                        subprocess.run(["xset", "dpms", "force", word], timeout=10, check=True)
            except (OSError, ValueError, subprocess.SubprocessError) as err:
                print(f"Screen power: {err}", flush=True)
            self.now = (on, brightness)


class Link(QObject):
    """Talks to the add-on in its own thread, so a slow network never freezes the clock."""

    show = Signal(object, object)  # display or None, data
    data = Signal(object)
    states = Signal(object)
    notice = Signal(object)
    online = Signal(bool)
    photo = Signal(str, QImage)
    camera = Signal(str, QImage)
    video = Signal(object, QImage, int)
    note = Signal(str)
    screen = Signal(bool, int)
    restart = Signal()

    def __init__(self, server: str, home: Path):
        super().__init__()
        self.home = home
        self.base = f"http://{server if ':' in server else server + ':8100'}"
        path = home / "unit.json"
        try:
            unit = json.loads(path.read_text())
            unit["id"], unit["token"]
        except (FileNotFoundError, ValueError, KeyError, TypeError):  # new, or damaged: link it again
            unit = {"id": secrets.token_hex(8), "token": secrets.token_urlsafe(32)}
            write(path, json.dumps(unit).encode())
            os.chmod(path, 0o600)
        self.headers = {"X-Unit": unit["id"], "X-Token": unit["token"]}
        self.loop = asyncio.new_event_loop()
        self.ws: aiohttp.ClientWebSocketResponse | None = None
        self.facts = {"version": VERSION, "started": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        self.playing: asyncio.Task | None = None  # receives a video
        self.ready = lambda: None  # tells it that a picture has been drawn
        self.paused = False  # used by the emulator to act out a lost connection

    def start(self) -> None:
        threading.Thread(target=self.loop.run_until_complete, args=(self.run(),), daemon=True).start()

    async def run(self) -> None:
        self.gate = asyncio.Semaphore(2)
        watching = asyncio.create_task(self.watch_power())  # also while disconnected: weak power can take Wi-Fi down
        self.busy: dict[str, asyncio.Lock] = {}  # one download per photo at a time
        self.fetched: set[str] = set()  # photos downloaded since the start
        timeout = aiohttp.ClientTimeout(total=None, connect=10, sock_connect=10)
        async with aiohttp.ClientSession(headers=self.headers, timeout=timeout) as self.http:
            while True:
                while self.paused:
                    await asyncio.sleep(0.3)
                try:
                    async with self.http.ws_connect(self.base + "/ws", heartbeat=20, max_msg_size=0) as ws:
                        self.ws = ws
                        self.online.emit(True)
                        reporting = asyncio.create_task(self.report_often(ws))
                        try:
                            async for msg in ws:
                                if msg.type == aiohttp.WSMsgType.TEXT:
                                    await self.handle(msg.json())
                        finally:
                            reporting.cancel()
                except (aiohttp.ClientError, OSError, asyncio.TimeoutError, ValueError) as err:
                    print(f"Connection: {err}", flush=True)
                self.ws = None
                self.online.emit(False)
                await asyncio.sleep(0 if self.paused else 5)

    async def handle(self, m: dict) -> None:
        if m["type"] == "pending":
            self.notice.emit(message(m["code"], "Link this screen in Home Assistant,", "under Wall Display"))
        elif m["type"] == "screen":
            self.screen.emit(m["on"], m["brightness"])
        elif m["type"] == "restart":
            self.restart.emit()
        elif m["type"] == "show":
            if "screen" in m:
                self.screen.emit(m["screen"]["on"], m["screen"]["brightness"])
            await self.report(self.ws)  # a screen that was just linked says what it is
            await self.get_assets(m["assets"])
            if m["display"]:
                write(self.home / "show.json", json.dumps({"display": m["display"], "data": m["data"]}).encode())
                self.show.emit(m["display"], m["data"])
            else:
                self.notice.emit(message("Linked", "Choose a display for this screen", "in Home Assistant"))
            await self.update(m.get("player"))
        elif m["type"] == "data":
            self.data.emit(m["data"])
        elif m["type"] == "states":
            self.states.emit(m["states"])
        elif m["type"] == "note":
            self.note.emit(m["text"])

    def pause(self, on: bool) -> None:
        async def apply():
            self.paused = on
            if on and self.ws:
                await self.ws.close()
        asyncio.run_coroutine_threadsafe(apply(), self.loop)

    async def report(self, ws) -> None:
        def look() -> dict:
            facts = {**self.facts, **health()}
            try:  # the address used to reach Home Assistant; connecting UDP sends nothing
                with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                    s.connect((urlsplit(self.base).hostname, 9))
                    facts["ip_address"] = s.getsockname()[0]
            except OSError:
                pass
            return facts
        facts = await asyncio.to_thread(look)
        if ws and not ws.closed:
            await ws.send_json({"type": "info", "info": facts})

    async def watch_power(self) -> None:
        power = await asyncio.to_thread(Power)
        while power.alarm:
            now = power.facts()
            if any(self.facts.get(k) != v for k, v in now.items()):
                self.facts.update(now)
                try:
                    await self.report(self.ws)
                except (ConnectionError, RuntimeError):
                    pass  # it is reported again once connected
            await asyncio.sleep(3)

    async def report_often(self, ws) -> None:
        while True:
            await asyncio.sleep(60)
            try:
                await self.report(ws)
            except (ConnectionError, RuntimeError):
                return

    def fact(self, **facts) -> None:
        self.facts.update(facts)
        asyncio.run_coroutine_threadsafe(self.report(self.ws), self.loop)

    def tell(self, kind: str) -> None:
        async def send():
            try:
                if self.ws:
                    await self.ws.send_json({"type": kind})
            except (ConnectionError, RuntimeError):
                pass
        asyncio.run_coroutine_threadsafe(send(), self.loop)

    def tap(self, wanted: dict) -> None:
        async def send():
            try:
                if not self.ws:
                    raise ConnectionError
                await self.ws.send_json({"type": "tap", **wanted})
            except (ConnectionError, RuntimeError):
                self.note.emit("Not connected to Home Assistant")
        asyncio.run_coroutine_threadsafe(send(), self.loop)

    def want_camera(self, entity: str, size: QSize, fit: str) -> None:
        async def load():
            image = QImage()
            try:
                if not self.paused:
                    async with self.http.get(f"{self.base}/camera/{quote(entity)}",
                                             timeout=aiohttp.ClientTimeout(total=25)) as r:
                        r.raise_for_status()
                        content = await r.read()
                    image = await asyncio.to_thread(self.decode, content, size, fit)
            except (aiohttp.ClientError, OSError, asyncio.TimeoutError) as err:
                print(f"{entity}: {err}", flush=True)
            self.camera.emit(entity, image)
        asyncio.run_coroutine_threadsafe(load(), self.loop)

    def watch(self, key: tuple | None) -> None:
        """Receive the live video of a camera, instead of any other: entity, size, fit and how far to turn it."""
        async def change():
            if self.playing:
                self.playing.cancel()
            self.playing = asyncio.create_task(self.play(key)) if key else None
        self.ready = lambda: None
        asyncio.run_coroutine_threadsafe(change(), self.loop)

    async def play(self, key: tuple) -> None:
        entity, w, h, fit, turn = key
        again = 3  # seconds until it is worth another try
        try:
            async with self.http.ws_connect(f"{self.base}/video/{quote(entity)}?w={w}&h={h}&fit={fit}", heartbeat=20,
                                            max_msg_size=0) as ws:
                def ready():
                    asyncio.run_coroutine_threadsafe(more(), self.loop)

                async def more():
                    if not ws.closed:
                        await ws.send_str("next")

                self.ready = ready
                for _ in range(VIDEO_AHEAD):
                    await more()
                async for msg in ws:
                    if msg.type == aiohttp.WSMsgType.BINARY:
                        image = await asyncio.to_thread(self.turned, msg.data, QSize(w, h), fit, turn)
                        if image.isNull():
                            await more()
                        else:
                            self.video.emit(key, image, 0)
        except aiohttp.WSServerHandshakeError:
            again = 30  # this camera has none, or Home Assistant's side is older
        except (aiohttp.ClientError, OSError, asyncio.TimeoutError, RuntimeError) as err:
            print(f"Video of {entity}: {err}", flush=True)
        self.video.emit(key, QImage(), again)

    @staticmethod
    def turned(content: bytes, size: QSize, fit: str, turn: int) -> QImage:
        image = Link.decode(content, size, fit)
        return image.transformed(QTransform().rotate(turn)) if turn else image

    async def update(self, sha: str | None) -> None:
        """Fetch the player that belongs to this version of the add-on, for run.sh to try out."""
        if not sha or not os.environ.get("WALL_DISPLAY_RESTARTS") or TRIAL.exists() \
                or hashlib.sha256(APP.read_bytes()).hexdigest() == sha:
            return
        refused = APP.with_name("refused")
        try:
            if refused.read_text().strip() == sha and 0 <= time.time() - refused.stat().st_mtime < REFUSED_FOR:
                return
        except OSError:
            pass
        try:
            async with self.http.get(f"{self.base}/player.py", timeout=aiohttp.ClientTimeout(total=60)) as r:
                r.raise_for_status()
                content = await r.read()
            if hashlib.sha256(content).hexdigest() != sha:
                raise ValueError("the download is damaged")
            await asyncio.to_thread(write, APP.with_name("next.py"), content)
        except (aiohttp.ClientError, OSError, asyncio.TimeoutError, ValueError) as err:
            print(f"Update: {err}", flush=True)  # tried again at the next connection or change of display
            return
        print("Update: restarting with the new version", flush=True)
        self.restart.emit()

    async def get_assets(self, wanted: dict[str, str]) -> None:
        for name, sha in wanted.items():
            path = self.home / "assets" / name
            if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == sha:
                continue
            async with self.http.get(f"{self.base}/asset/{quote(name)}") as r:
                r.raise_for_status()
                write(path, await r.read())

    # Photos: from the disk cache if possible, scaled here rather than in the drawing thread
    def want(self, name: str, size: QSize, fit: str) -> None:
        asyncio.run_coroutine_threadsafe(self.load(name, size, fit), self.loop)

    async def load(self, name: str, size: QSize, fit: str) -> None:
        path = self.home / "photos" / (hashlib.sha256(name.encode()).hexdigest() + Path(name).suffix)
        image = QImage()
        try:
            async with self.busy.setdefault(name, asyncio.Lock()), self.gate:
                if not path.exists():
                    async with self.http.get(f"{self.base}/photo/{quote(name)}",
                                             timeout=aiohttp.ClientTimeout(total=120)) as r:
                        r.raise_for_status()
                        content = await r.read()
                    await asyncio.to_thread(write, path, content)
                    self.fetched.add(name)
                    await asyncio.to_thread(self.trim)
                image = await asyncio.to_thread(self.decode, path, size, fit)
                if image.isNull() and name not in self.fetched:
                    path.unlink()  # damaged on the card: the next try downloads it again, once
        except (aiohttp.ClientError, OSError, asyncio.TimeoutError) as err:
            print(f"Photo {name}: {err}", flush=True)
        self.photo.emit(name, image)

    @staticmethod
    def decode(source: Path | bytes, size: QSize, fit: str) -> QImage:
        if isinstance(source, bytes):
            buffer = QBuffer()
            buffer.setData(source)
            buffer.open(QIODevice.ReadOnly)
            reader = QImageReader(buffer)
        else:
            reader = QImageReader(str(source))
        reader.setAutoTransform(True)
        full = reader.size()
        if full.isValid():
            turned = bool(reader.transformation().value & 4)  # stored sideways
            box = size.transposed() if turned else size
            full.scale(box, Qt.KeepAspectRatio if fit == "fit" else Qt.KeepAspectRatioByExpanding)
            reader.setScaledSize(full)
        return reader.read().convertToFormat(QImage.Format_RGB32)

    def trim(self) -> None:
        files = sorted((self.home / "photos").iterdir(), key=lambda f: f.stat().st_mtime)
        total = sum(f.stat().st_size for f in files)
        while total > PHOTO_CACHE and len(files) > 1:
            old = files.pop(0)
            total -= old.stat().st_size
            old.unlink()


class TextTools(QObject):
    """Text measuring for render.js. Works at 100 px and scales, so sizes need not be whole."""

    def __init__(self) -> None:
        super().__init__()
        self.families: dict[tuple[str, int], str] = {}
        self.fonts: dict[tuple[str, int], tuple[QFont, QFontMetricsF]] = {}
        self.loaded: set[Path] = set()
        installed = set(QFontDatabase.families())
        self.standard = next((f for f in ("Roboto", "Segoe UI", "Noto Sans", "DejaVu Sans") if f in installed),
                             QFont().family())

    def load(self, folder: Path) -> bool:
        """Load fonts that are new; says whether there were any."""
        new = set(folder.glob("*.[to]tf")) - self.loaded
        for path in new:
            self.loaded.add(path)
            names = QFontDatabase.applicationFontFamilies(QFontDatabase.addApplicationFont(str(path)))
            if names:
                name, _, style = path.stem.partition("-")
                self.families[name, WEIGHTS.get(style.lower(), 400)] = names[0]
        self.fonts.clear()
        return bool(new)

    def get(self, name: str, weight: int) -> tuple[QFont, QFontMetricsF]:
        if (name, weight) not in self.fonts:
            have = [w for n, w in self.families if n == name] or [w for n, w in self.families if n == "Roboto"]
            source = name if any(n == name for n, _ in self.families) else "Roboto"
            family = self.families[source, min(have, key=lambda w: abs(w - weight))] if have else self.standard
            font = QFont(family)
            font.setPixelSize(100)
            font.setWeight(QFont.Weight(weight))
            font.setHintingPreference(QFont.PreferNoHinting)
            self.fonts[name, weight] = font, QFontMetricsF(font)
        return self.fonts[name, weight]

    @Slot(str, str, float, int, result=float)
    def measure(self, text: str, font: str, size: float, weight: int) -> float:
        return self.get(font, weight)[1].horizontalAdvance(text) * size / 100

    @Slot(str, float, int, result=float)
    def cap(self, font: str, size: float, weight: int) -> float:
        return -self.get(font, weight)[1].tightBoundingRect("H").top() * size / 100


class Screen(QWidget):
    def __init__(self, link: Link, rotate: int | None, panel: Panel | None = None):
        super().__init__()
        self.link, self.turned, self.panel = link, rotate, panel
        self.on, self.brightness = True, 100
        self.shine = 100.0  # how bright the picture is drawn now, on its way to what was asked for
        self.glide: tuple | None = None
        self.gliding = QTimer(self, interval=33, timerType=Qt.PreciseTimer)
        self.gliding.timeout.connect(self.move_shine)
        if panel:
            panel.set(True, 100)
        self.text = TextTools()
        self.engine: QJSEngine | None = None
        self.source = b""
        self.display: dict | None = None
        self.values: dict = {}
        self.cmds: list = []
        self.kept: dict[int, list] = {}  # drawing commands that are only sent when they change
        self.images: dict[str, QImage | None] = {}
        self.cameras: dict[str, dict] = {}
        self.change: dict | None = None  # the change from one display to another, while it lasts
        self.dirty = self.missing = self.painted = False
        self.video: dict | None = None  # the live video of a pop-up: key, box in the window, newest picture
        self.no_video = -1e9  # until when not to ask for one
        self.woke = -1e9
        self.fading = QTimer(self, interval=40, timerType=Qt.PreciseTimer)
        self.fading.timeout.connect(self.move_fades)
        self.moving = QTimer(self, interval=20, timerType=Qt.PreciseTimer)
        self.moving.timeout.connect(self.update)
        self.live: dict[int, dict] = {}  # what moves all the time, such as lights and snow
        self.layers: list[QPixmap] | None = None  # the still picture, one part below each moving piece and one on top
        self.glows: dict[tuple, QPixmap] = {}
        self.living = QTimer(self, timerType=Qt.PreciseTimer)
        self.living.timeout.connect(self.live_step)
        self.at = QTransform()  # display coordinates to window coordinates
        self.timer = QTimer(self, singleShot=True, timerType=Qt.PreciseTimer)
        self.timer.timeout.connect(self.frame)
        self.stale = QTimer(self, singleShot=True, interval=STALE_AFTER * 1000)
        self.stale.timeout.connect(lambda: self.set_states({}))
        link.show.connect(self.show_display)
        link.notice.connect(self.show_message)
        link.data.connect(self.set_data)
        link.states.connect(self.set_states)
        link.online.connect(self.set_online)
        link.photo.connect(self.got_photo)
        link.camera.connect(self.got_camera)
        link.video.connect(self.got_video)
        link.note.connect(self.show_note)
        link.screen.connect(self.set_screen)
        self.setWindowTitle("Wall Display")

        saved = link.home / "show.json"
        try:  # last display first; its sensor values are old, so leave those out
            old = json.loads(saved.read_text("utf-8"))
            self.show_display(old["display"], {**old["data"], "states": {}})
        except (OSError, ValueError, KeyError):
            self.show_message(message("Wall Display", "Connecting to Home Assistant"))

    @property
    def rotate(self) -> int:
        """How far to turn the picture. A monitor can't say how it hangs, so unless told,
        go by the display: a vertical one on a horizontal picture means the monitor stands on its side."""
        if self.turned is not None:
            return self.turned
        d = self.display
        return 90 if d and (d["width"] > d["height"]) != (self.width() > self.height()) else 0

    def load_renderer(self) -> bool:
        path = self.link.home / "assets" / "render.js"
        source = path.read_bytes() if path.exists() else b""
        if source and source != self.source:
            engine = QJSEngine()
            result = engine.evaluate(source.decode("utf-8"), "render.js")
            if result.isError():
                print(f"render.js: {result.toString()}", flush=True)
                return self.engine is not None
            QJSEngine.setObjectOwnership(self.text, QJSEngine.CppOwnership)
            self.engine, self.source = engine, source
            self.wd = engine.globalObject().property("WD")
            self.host = engine.newQObject(self.text)
        if self.engine and self.text.load(path.parent / "fonts"):
            self.call("forgetWidths")
        return self.engine is not None

    def call(self, name: str, *args):
        result = self.wd.property(name).callWithInstance(self.wd, list(args))
        if result.isError():
            print(f"{name}: {result.toString()}", flush=True)
            return None
        return result

    def redraw(self) -> None:
        self.dirty = True
        self.layers = None
        self.update()

    def get_live(self) -> None:
        """Where the lights and snow are now."""
        if not self.wd.property("motion").isCallable():
            return  # drawing code from before 0.14, until the new one has arrived
        result = self.call("motion", self.engine.toScriptValue(time.time() * 1000))
        new = json.loads(result.toString()) if result is not None else {}
        old, self.live = self.live, {}
        for k, piece in new.items():
            was = old.get(int(k))
            if piece:
                if "sprites" not in piece:
                    if not was:
                        continue
                    piece["sprites"], piece["pics"] = was["sprites"], was["pics"]
                else:
                    piece["pics"] = {}
                self.live[int(k)] = piece
            elif was:
                self.live[int(k)] = was

    def live_step(self) -> None:
        """Move the lights and snow on, and repaint only the parts of the screen where they changed."""
        if self.shine <= 0 or self.change or not self.isVisible() or self.window().isMinimized():
            return
        self.move_live()

    def move_live(self) -> None:
        old = self.live
        self.get_live()
        if self.layers is None:
            return  # everything is about to be drawn
        changed = QRegion()
        for i, now in self.live.items():
            was = old.get(i)
            if was is now:
                continue
            before = self.places(was) if was else []
            if was and was["pics"] is not now["pics"]:  # it looks different now
                for place in before + self.places(now):
                    changed += place[1]
                continue
            for place in before[len(now["moves"]) // 4:]:  # fireworks that are over
                changed += place[1]
            for k, place in enumerate(self.places(now)):
                if k >= len(before):
                    changed += place[1]
                elif place != before[k]:
                    changed += place[1].united(before[k][1])
        self.update(changed)

    def places(self, piece: dict) -> list[tuple]:
        """Each sprite of a moving piece as (picture, box in the window, strength). A sprite is drawn once for every
        quarter of a pixel it can stand on and then only copied: that is smooth, and a Pi can keep up with it."""
        ratio = self.devicePixelRatioF()
        to = self.at * QTransform.fromScale(ratio, ratio)
        if piece.get("to") == to:
            return piece["places"]
        if piece["pics"].get("to") != to:  # the window was resized or turned
            piece["pics"].clear()
            piece["pics"]["to"] = to
        a, b, c, d, e, f = to.m11(), to.m12(), to.m21(), to.m22(), to.dx(), to.dy()
        pics, moves, out = piece["pics"], piece["moves"], []
        for n in range(0, len(moves), 4):
            which, x, y, strength = moves[n:n + 4]
            across, down = round((a * x + c * y + e) * 4), round((b * x + d * y + f) * 4)
            key = which, across % 4, down % 4
            if key not in pics:
                pics[key] = self.sprite(piece["sprites"][which], QTransform(a, b, c, d, key[1] / 4, key[2] / 4))
            pic, left, top, w, h = pics[key]
            box = QRectF((across // 4 + left) / ratio, (down // 4 + top) / ratio, w / ratio, h / ratio)
            out.append((pic, box.toAlignedRect(), strength, across // 4 + left, down // 4 + top))
        piece["to"], piece["places"] = to, out
        return out

    def sprite(self, sprite: dict, to: QTransform) -> tuple:
        box = to.mapRect(QRectF(*sprite["box"])).toAlignedRect().adjusted(-1, -1, 1, 1)
        pic = QPixmap(box.size())
        pic.fill(Qt.transparent)
        q = QPainter(pic)
        q.setRenderHints(QPainter.Antialiasing | QPainter.SmoothPixmapTransform)
        q.translate(-box.left(), -box.top())
        q.setTransform(to, True)
        for c in sprite["cmds"]:
            self.draw(q, c, math.hypot(to.m11(), to.m12()))
        q.end()
        return pic, box.left(), box.top(), box.width(), box.height()

    def begin_change(self, display: dict) -> None:
        """Keep a picture of the old display, to move from it to the new one."""
        old, new = (self.display or {}).get("id"), display.get("id")
        kind = display.get("transition") or "fade"
        if not old or not new or old == new or kind == "none" or not self.on or not self.isVisible():
            if old != new:
                self.end_change()
            return
        self.change = {"old": self.grab(), "kind": kind, "asked": time.monotonic(), "start": None, "fresh": None,
                       "seconds": max(0.1, min(10, float(display.get("seconds") or 1)))}
        self.moving.start()

    def end_change(self) -> None:
        self.change = None
        self.moving.stop()

    def show_display(self, display: dict, data: dict) -> None:
        other = (self.display or {}).get("id") != display.get("id")
        self.begin_change(display)
        self.display, self.values = display, data
        self.images.clear()
        for cam in self.cameras.values():  # keep the pictures until new ones have come
            cam["asked"], cam["late"], cam["before"] = -1e9, other or cam["late"], None
        if self.load_renderer():
            self.call("setDisplay", self.engine.toScriptValue(json.dumps(display)))
        self.set_data(data)

    def show_message(self, display: dict) -> None:
        self.show_display(display, {})

    def set_data(self, data: dict) -> None:
        self.values = data
        if self.engine:
            self.call("setData", self.engine.toScriptValue(json.dumps(data)))
        self.frame()

    def set_states(self, states: dict) -> None:
        self.set_data({**self.values, "states": states})

    def set_online(self, on: bool) -> None:
        if on:
            self.stale.stop()
        elif not self.stale.isActive():
            self.stale.start()

    def frame(self) -> None:
        """Work out the next picture and when to do the one after."""
        wait, patched = 1000, False
        if self.engine:
            result = self.call("frame", self.engine.toScriptValue(time.time() * 1000), self.host, self.engine.toScriptValue(True))
            if result is not None:
                out = json.loads(result.toString())
                old, self.cmds, wait = self.cmds, self.whole(out["cmds"]), out["wait"]
                if any(c["op"] == "live" for c in self.cmds):
                    self.move_live()
                pace = out.get("pace", 0)
                if not pace:
                    self.living.stop()
                elif not self.living.isActive() or self.living.interval() != pace:
                    self.living.start(pace)
                if self.video and not any(c.get("video") for c in self.cmds):
                    self.video = None
                    self.link.watch(None)
                patched = self.patch(old, self.cmds)
        self.timer.start(max(20, int(wait)))
        if not patched:
            self.redraw()

    def got_photo(self, name: str, image: QImage) -> None:
        if image.isNull():
            QTimer.singleShot(30000, lambda: self.images.pop(name, None))  # try again later
        elif name in self.images:
            self.images[name] = image
            self.redraw()

    def got_camera(self, entity: str, image: QImage) -> None:
        cam = self.cameras.get(entity)
        if cam:
            cam["busy"] = cam["late"] = False
            if image.isNull() and cam["interval"] > 5:  # the Wi-Fi may be back sooner than the next picture is due
                cam["asked"] = time.monotonic() - cam["interval"] + 5
            if not image.isNull():
                now = time.monotonic()
                same, seen = image == cam["image"], now - cam["shown"] < 2.5 and not self.change
                if cam["rise"] and now - cam["rise"] < RISE / 4:
                    seen = False
                if not same:  # fade only from a picture that is on the screen
                    cam["before"], cam["changed"] = None, now
                cam["image"], cam["at"] = image, now
                if not (same and seen):
                    self.new_photo(entity, seen)

    def follow(self, c: dict) -> None:
        """Get the live video for this box, unless it is on its way already."""
        box, ratio = self.at.mapRect(QRectF(c["x"], c["y"], c["w"], c["h"])).toRect(), self.devicePixelRatioF()
        w, h = round(box.width() * ratio), round(box.height() * ratio)
        if self.rotate in (90, 270):
            w, h = h, w
        key = c["entity"], w, h, c["fit"], self.rotate
        if self.video and self.video["key"] == key:
            self.video["box"] = box
        elif time.monotonic() >= self.no_video:
            self.video = {"key": key, "box": box, "image": None, "new": False}
            self.link.watch(key)

    def got_video(self, key: tuple, image: QImage, again: int) -> None:
        v = self.video
        if not v or v["key"] != key:
            return
        if not image.isNull():
            image.setDevicePixelRatio(self.devicePixelRatioF())
            v["image"], v["new"] = image, True
            self.update(v["box"])
            return
        # It stopped, so go on with pictures and try again later.
        self.video, self.no_video = None, time.monotonic() + again
        QTimer.singleShot(again * 1000 + 50, self.redraw)
        if key[0] in self.cameras:
            self.cameras[key[0]]["asked"] = -1e9
        self.redraw()

    def draw_video(self, p: QPainter) -> None:
        v = self.video
        p.save()
        p.resetTransform()
        p.setClipRect(v["box"], Qt.IntersectClip)
        size = v["image"].deviceIndependentSize()
        p.drawImage(QPointF(v["box"].x() + (v["box"].width() - size.width()) // 2,
                            v["box"].y() + (v["box"].height() - size.height()) // 2), v["image"])
        p.restore()
        if v["new"]:  # there is room for another one
            v["new"] = False
            self.link.ready()

    def new_photo(self, entity: str, seen: bool) -> None:
        """Draw only the picture anew, and keep the one before it to fade from."""
        cam, n = self.cameras[entity], 0
        for k, c in enumerate(self.cmds):
            if c["op"] == "live" and c["index"] == entity:
                break
            n += c["op"] == "live"
        else:
            n = -1
        if n < 0 or not self.layers or self.change or not cam["drawn"]:
            self.redraw()
            return
        old = self.layers[n]
        self.layers[n] = self.still(n)
        if seen:
            cam["before"], cam["changed"] = old, time.monotonic()
            self.fading.start()
        self.update()

    def move_fades(self) -> None:
        """Repaint the slideshows that are fading; each is drawn once and only covered less and less."""
        now, busy = time.monotonic(), False
        for cam in self.cameras.values():
            if cam["rise"] and now >= cam["rise"] + RISE:
                cam["rise"] = None
                self.update(cam["box"])
            if cam["before"] and now >= cam["changed"] + cam["fade"]:
                cam["before"] = None
                self.update(cam["box"])
            if cam["rise"] or cam["before"]:
                busy = True
                self.update(cam["box"])
        if not busy:
            self.fading.stop()

    def draw_cover(self, p: QPainter, cam: dict | None) -> None:
        """What still hides a slideshow's picture: black after the screen came on, or the picture before."""
        if not cam or not (cam["rise"] or cam["before"]):
            return
        now, box = time.monotonic(), cam["box"]
        p.save()
        p.resetTransform()
        if cam["rise"]:
            light = min(1, max(0, (now - cam["rise"]) / RISE))
            p.setOpacity(1 - light ** 2)  # even steps for the eye, which sees more difference in the dark
            p.fillRect(box, Qt.black)
        else:
            ratio = self.devicePixelRatioF()
            p.setOpacity(1 - min(1, (now - cam["changed"]) / cam["fade"]))
            p.drawPixmap(QRectF(box), cam["before"], QRectF(box.x() * ratio, box.y() * ratio, box.width() * ratio, box.height() * ratio))
        p.restore()

    def camera_picture(self, c: dict, scale: float) -> QImage | None:
        cam = self.cameras.setdefault(c["entity"], {"image": None, "at": 0.0, "asked": -1e9, "busy": False,
                                                    "before": None, "changed": 0.0, "shown": -1e9, "drawn": False, "late": False,
                                                    "woke": -1e9, "rise": None, "box": QRect(), "fade": 1})
        now, cam["interval"] = time.monotonic(), c["interval"]
        playing = c.get("video") and self.video and self.video["image"] is not None
        if not playing and not cam["busy"] and now - cam["asked"] >= c["interval"] - 0.05:
            cam["busy"], cam["asked"] = True, now
            self.link.want_camera(c["entity"], QSize(round(c["w"] * scale), round(c["h"] * scale)), c["fit"])
        # An old picture must not pass for a current one, except a slideshow's: that stays until the next one comes.
        if cam["image"] is None or not c.get("fade") and now - cam["at"] >= max(30, c["interval"] * 3):
            return None
        cam["shown"] = now
        return cam["image"]

    def set_screen(self, on: bool, brightness: int) -> None:
        if (on, brightness) != (self.on, self.brightness):
            if on and self.shine <= 0:
                self.woke = time.monotonic()
                for cam in self.cameras.values():
                    cam["asked"] = -1e9  # the picture is from before the screen went off
                self.redraw()
            seconds = FADE_OFF if not on else DIM if self.on else FADE_ON
            self.on, self.brightness = on, brightness
            if self.panel and on:
                self.panel.set(True, brightness)
            to = 0 if not on else 100 if self.panel and self.panel.light else brightness
            self.glide = self.shine, to, time.monotonic(), seconds
            self.gliding.start()
            self.move_shine()

    def move_shine(self) -> None:
        """Brighten or darken the picture a little at a time, so that it goes smoothly."""
        since, to, start, seconds = self.glide
        part = min(1, (time.monotonic() - start) / seconds)
        # Even steps for the eye, which sees more difference in the dark.
        self.shine = (since ** 0.5 + (to ** 0.5 - since ** 0.5) * part) ** 2 if part < 1 else to
        if part == 1:
            self.gliding.stop()
            if not self.on and self.panel:
                self.panel.set(False, self.brightness)
        self.update()

    def show_note(self, text: str) -> None:
        if self.engine:
            self.call("note", self.engine.toScriptValue(text), self.engine.toScriptValue(time.time() * 1000))
            self.frame()

    def mouseReleaseEvent(self, event) -> None:  # touches arrive here too
        self.link.tell("touch")
        if not self.on:  # the first touch only wakes the screen
            self.set_screen(True, self.brightness)
            self.link.tell("wake")
            return
        back, ok = self.at.inverted()
        if self.change or not ok or not self.engine or event.button() != Qt.LeftButton:
            return
        spot = back.map(event.position())
        result = self.call("tap", *(self.engine.toScriptValue(v) for v in (spot.x(), spot.y(), time.time() * 1000)))
        if result is not None and result.toString():
            self.link.tap(json.loads(result.toString()))
        self.frame()

    def resizeEvent(self, event) -> None:
        self.images.clear()  # they were scaled for the old size
        for cam in self.cameras.values():
            cam["before"] = None
        self.layers = None
        self.end_change()
        super().resizeEvent(event)

    def picture(self, c: dict, name: str, scale: float) -> QImage | None:
        if name not in self.images:
            self.images[name] = None
            self.link.want(name, QSize(round(c["w"] * scale), round(c["h"] * scale)), c["fit"])
        return self.images[name]

    def paintEvent(self, event) -> None:
        self.painted = False
        p = QPainter(self)
        p.setRenderHints(QPainter.Antialiasing | QPainter.TextAntialiasing | QPainter.SmoothPixmapTransform)
        p.fillRect(self.rect(), Qt.black)
        if self.shine <= 0:
            self.end_change()
        elif not self.change or not self.paint_change(p):
            self.scene(p, event.region())
        self.painted = True

    def works(self) -> bool:
        """Whether this version can draw and reach Home Assistant, also while the monitor sleeps."""
        self.painted = False
        self.grab()
        return self.painted and self.link.ws is not None

    def paint_change(self, p: QPainter) -> bool:
        """Draw the change as it is now; False once it is over."""
        c, now = self.change, time.monotonic()
        if self.dirty or c["fresh"] is None:
            # The new display is drawn once and then moved or faded as a picture, which a Pi can keep up with.
            c["fresh"] = QPixmap(self.size() * self.devicePixelRatioF())
            c["fresh"].setDevicePixelRatio(self.devicePixelRatioF())
            c["fresh"].fill(Qt.black)
            q = QPainter(c["fresh"])
            q.setRenderHints(p.renderHints())
            self.scene(q)
            q.end()
            self.dirty = False
        if c["start"] is None and (not self.missing or now - c["asked"] > PHOTO_WAIT):
            c["start"] = now
        part = (now - c["start"]) / c["seconds"] if c["start"] is not None else 0
        if part >= 1:
            self.end_change()
            return False
        if c["kind"] in ("left", "up"):
            part = part * part * (3 - 2 * part)  # start and stop gently
            way = QTransform().rotate(self.rotate).map(QPointF(1, 0) if c["kind"] == "left" else QPointF(0, 1))
            far = QPointF(way.x() * self.width(), way.y() * self.height())
            p.drawPixmap(far * -part, c["old"])
            p.drawPixmap(far * (1 - part), c["fresh"])
        elif c["kind"] == "black":
            p.setOpacity(abs(1 - 2 * part))
            p.drawPixmap(0, 0, c["old"] if part < 0.5 else c["fresh"])
        else:
            p.drawPixmap(0, 0, c["fresh"])
            p.setOpacity(1 - part)
            p.drawPixmap(0, 0, c["old"])
        return True

    def scene(self, p: QPainter, region: QRegion | None = None) -> None:
        if not self.engine or not self.display:
            self.missing = False
            # First start: the drawing code only arrives after linking, so show messages plainly.
            lines = [w["text"] for w in (self.display or {}).get("widgets", []) if w["type"] == "text"]
            w, h = self.width(), self.height()
            p.translate(w / 2, h / 2)
            p.rotate(self.rotate)
            if self.rotate in (90, 270):
                w, h = h, w
            font = QFont(self.text.standard)
            font.setPixelSize(max(12, min(w, h) // 24))
            p.setFont(font)
            p.setPen(QColor("#96BCEF"))
            p.drawText(QRectF(-w / 2, -h / 2, w, h), Qt.AlignCenter, "\n\n".join(lines))
            return
        w, h = self.width(), self.height()
        p.translate(w / 2, h / 2)
        p.rotate(self.rotate)
        if self.rotate in (90, 270):
            w, h = h, w
        dw, dh = self.display["width"], self.display["height"]
        scale = min(w / dw, h / dh)
        p.scale(scale, scale)
        p.translate(-dw / 2, -dh / 2)
        self.at = p.worldTransform()
        p.setClipRect(QRectF(0, 0, dw, dh))
        moving = [c["index"] for c in self.cmds if c["op"] == "live"]
        if not moving:
            self.start_pictures()
            for c in self.cmds:
                self.draw(p, c, scale * self.devicePixelRatioF())
            self.end_pictures()
        else:
            if self.layers is None:
                self.start_pictures()
                self.layers = [self.still(n) for n in range(len(moving) + 1)]
                self.end_pictures()
            last = moving.index("video") if "video" in moving and self.video and self.video["image"] is not None else -1
            covered = last >= 0 and region is not None and region.subtracted(QRegion(self.video["box"])).isEmpty()
            if last >= 0:  # a video hides what is below it, so that is not drawn there
                p.save()
                to = p.transform()
                p.resetTransform()
                p.setClipRegion(QRegion(self.rect()) - QRegion(self.video["box"]), Qt.IntersectClip)
                p.setTransform(to)
            for n, layer in enumerate(self.layers):
                if layer and not (covered and n <= last):
                    p.save()
                    p.resetTransform()
                    p.drawPixmap(0, 0, layer)
                    p.restore()
                if n == last:
                    p.restore()
                    self.draw_video(p)
                elif n < last and covered or n < len(moving) and moving[n] == "video":
                    continue
                elif n < len(moving) and isinstance(moving[n], str):
                    self.draw_cover(p, self.cameras.get(moving[n]))
                elif n < len(moving):
                    self.draw_live(p, self.live.get(moving[n]), region)
        if self.shine < 100:
            p.setOpacity(1 - self.shine / 100)
            p.fillRect(QRectF(0, 0, dw, dh), Qt.black)

    def start_pictures(self) -> None:
        self.missing = False
        self.used: set[str] = set()

    def end_pictures(self) -> None:
        for name in set(self.images) - self.used:
            del self.images[name]

    def whole(self, cmds: list) -> list:
        """The commands with those that were left out, because they are the same as before, put back."""
        out = []
        for group in self.groups(cmds):
            if "keep" in group[0]:
                self.kept[group[0]["keep"]] = group
            out += self.kept.get(group[0]["index"], []) if group[0]["op"] == "same" else group
            # What fades over a slideshow is drawn between it and the pieces in front, like the snow.
            out += [{"op": "live", "index": c["entity"]} for c in group if c["op"] == "camera" and c.get("fade")]
            out += [{"op": "live", "index": "video"} for c in group if c["op"] == "camera" and c.get("video")]
        return out

    @staticmethod
    def reach(c: dict) -> QRectF | None:
        """The box a shape stays inside, or None for other commands."""
        if c["op"] != "path" or "reach" in c:
            return c.get("reach")
        xs, ys = [], []
        for kind, *v in c["d"]:
            if kind == "A":
                xs += v[0] - v[2], v[0] + v[2]
                ys += v[1] - v[2], v[1] + v[2]
            else:
                xs += v[::2]
                ys += v[1::2]
        s, edge = c["s"], c["lw"] * c["s"]
        c["reach"] = QRectF(c["x"] + min(xs) * s - edge, c["y"] + min(ys) * s - edge,
                            (max(xs) - min(xs)) * s + 2 * edge, (max(ys) - min(ys)) * s + 2 * edge)
        return c["reach"]

    @staticmethod
    def groups(cmds: list) -> list[list]:
        """The commands of each piece together. Those that draw inside a clip start with it."""
        out, open_ = [], False
        for c in cmds:
            if c["op"] == "clip" or not open_:
                out.append([])
            out[-1].append(c)
            open_ = c["op"] == "clip" or open_ and c["op"] != "unclip"
        return out

    def still(self, n: int) -> QPixmap | None:
        """What stands still, drawn once: a picture for below each moving piece and one for on top. This makes one of them,
        or None when there is nothing in it."""
        parts: list[list] = [[]]
        for c in self.cmds:
            if c["op"] == "live":
                parts.append([])
            else:
                parts[-1].append(c)
        if n and not parts[n]:
            return None
        layer = QPixmap(self.size() * self.devicePixelRatioF())
        layer.setDevicePixelRatio(self.devicePixelRatioF())
        layer.fill(Qt.transparent if n else Qt.black)
        q = QPainter(layer)
        q.setRenderHints(QPainter.Antialiasing | QPainter.TextAntialiasing | QPainter.SmoothPixmapTransform)
        q.setTransform(self.at)
        q.setClipRect(QRectF(0, 0, self.display["width"], self.display["height"]))
        for c in parts[n]:
            self.draw(q, c, math.hypot(self.at.m11(), self.at.m12()) * self.devicePixelRatioF())
        q.end()
        return layer

    def patch(self, old: list, new: list) -> bool:
        """Draw only the pieces that changed into the still pictures, such as the clock every second.
        False when everything has to be drawn again."""
        if not self.layers or self.change:
            return False
        before, after = self.groups(old), self.groups(new)
        if len(before) != len(after):
            return False
        hints, scale = QPainter.Antialiasing | QPainter.TextAntialiasing | QPainter.SmoothPixmapTransform, math.hypot(self.at.m11(), self.at.m12())
        for c in new:  # asking for a camera's picture also fetches the next one when it is time
            if c["op"] == "camera":
                picture, cam = self.camera_picture(c, scale * self.devicePixelRatioF()), self.cameras[c["entity"]]
                if (picture is not None) != cam["drawn"]:
                    return False
        changed: dict[int, QRegion] = {}
        layer = 0
        for was, now in zip(before, after):
            if now[0]["op"] == "live":
                layer += 1
            if was == now:
                continue
            if now[0]["op"] != "clip" or was[0] != now[0] or any(c["op"] in ("photo", "camera") for c in was + now):
                return False
            c = now[0]
            box = self.at.mapRect(QRectF(c["x"], c["y"], c["w"], c["h"])).toAlignedRect().adjusted(-1, -1, 1, 1)
            changed[layer] = changed.get(layer, QRegion()) + box
        layer, painters = 0, {}
        for n, region in changed.items():
            q = painters[n] = QPainter(self.layers[n])
            q.setRenderHints(hints)
            q.setClipRegion(region)
            q.setCompositionMode(QPainter.CompositionMode_Source)
            q.fillRect(self.rect(), Qt.transparent if n else Qt.black)
            q.setCompositionMode(QPainter.CompositionMode_SourceOver)
            q.setTransform(self.at)
            q.setClipRect(QRectF(0, 0, self.display["width"], self.display["height"]), Qt.IntersectClip)
        for now in after:
            c = now[0]
            if c["op"] == "live":
                layer += 1
            elif layer in painters and (c["op"] != "clip" or changed[layer].intersects(
                    self.at.mapRect(QRectF(c["x"], c["y"], c["w"], c["h"])).toAlignedRect())):
                for c in now:
                    if len(now) > 50 and (box := self.reach(c)) and not changed[layer].intersects(self.at.mapRect(box).toAlignedRect()):
                        continue
                    self.draw(painters[layer], c, scale * self.devicePixelRatioF())
        whole = QRegion()
        for n, q in painters.items():
            q.end()
            whole += changed[n]
        self.update(whole)
        return True

    def draw_live(self, p: QPainter, piece: dict | None, region: QRegion | None) -> None:
        if not piece:
            return
        p.save()
        p.setClipRect(QRectF(*piece["clip"]), Qt.IntersectClip)
        p.resetTransform()
        p.scale(1 / self.devicePixelRatioF(), 1 / self.devicePixelRatioF())  # whole pixels of the monitor
        for pic, box, strength, x, y in self.places(piece):
            if region is None or region.intersects(box):
                p.setOpacity(strength)
                p.drawPixmap(x, y, pic)
        p.restore()

    def glow(self, color: str, core: float, r: float) -> QPixmap:
        """A soft round light, kept as a picture because it is drawn many times a second."""
        size = max(4, min(256, round(2 * r)))
        key = color, core, size
        if key not in self.glows:
            if len(self.glows) > 200:
                self.glows.clear()
            pic = QPixmap(size, size)
            pic.fill(Qt.transparent)
            shade = QRadialGradient(size / 2, size / 2, size / 2)
            for at, alpha in ((0, 1), (core, 1), (core + (1 - core) * 0.5, 0.31), (1, 0)):
                c = QColor(color)
                c.setAlphaF(alpha)
                shade.setColorAt(at, c)
            q = QPainter(pic)
            q.fillRect(pic.rect(), shade)
            q.end()
            self.glows[key] = pic
        return self.glows[key]

    def draw(self, p: QPainter, c: dict, scale: float) -> None:
        op = c["op"]
        if op == "clip":
            p.save()
            p.setClipRect(QRectF(c["x"], c["y"], c["w"], c["h"]), Qt.IntersectClip)
            return
        if op == "unclip":
            p.restore()
            return
        p.setOpacity(c.get("alpha", 1))
        if op == "rect":
            p.setPen(Qt.NoPen)
            p.setBrush(QColor(c["fill"]))
            r = min(c["r"], c["w"] / 2, c["h"] / 2)
            p.drawRoundedRect(QRectF(c["x"], c["y"], c["w"], c["h"]), r, r)
        elif op == "text":
            font, metrics = self.text.get(c.get("font") or "Sans", c["weight"])
            k, x = c["size"] / 100, c["x"]
            if c["align"] != "left":
                x -= metrics.horizontalAdvance(c["text"]) * k * (0.5 if c["align"] == "center" else 1)
            p.save()
            p.translate(x, c["y"])
            p.scale(k, k)
            p.setFont(font)
            p.setPen(QColor(c["color"]))
            p.drawText(QPointF(0, 0), c["text"])
            p.restore()
        elif op == "path":
            path = QPainterPath()
            path.setFillRule(Qt.WindingFill)
            for kind, *v in c["d"]:
                if kind == "M":
                    path.moveTo(*v)
                elif kind == "L":
                    path.lineTo(*v)
                elif kind == "C":
                    path.cubicTo(*v)
                elif kind == "Z":
                    path.closeSubpath()
                else:
                    x, y, r, a, b = v
                    path.arcTo(QRectF(x - r, y - r, 2 * r, 2 * r), -a, a - b)
            p.save()
            p.translate(c["x"], c["y"])
            p.scale(c["s"], c["s"])
            if c["fill"]:
                p.fillPath(path, QColor(c["color"]))
            else:
                p.strokePath(path, QPen(QColor(c["color"]), c["lw"], Qt.SolidLine, Qt.RoundCap, Qt.RoundJoin))
            p.restore()
        elif op == "glow":
            pic = self.glow(c["color"], c["core"], c["r"] * scale)
            p.drawPixmap(QRectF(c["x"] - c["r"], c["y"] - c["r"], 2 * c["r"], 2 * c["r"]), pic, QRectF(pic.rect()))
        elif op == "photo":
            self.used |= {c["name"], c["prev"], c["next"]}
            box = QRectF(c["x"], c["y"], c["w"], c["h"])
            now, before = self.picture(c, c["name"], scale), self.picture(c, c["prev"], scale)
            self.missing = self.missing or now is None
            self.picture(c, c["next"], scale)  # have the next one ready
            p.setOpacity(1)
            p.fillRect(box, Qt.black)
            for image, alpha in ((before, 1 if c["alpha"] < 1 or not now else 0), (now, c["alpha"])):
                if image and alpha:
                    self.draw_image(p, box, image, alpha, scale)
        elif op == "camera":
            image, fade = self.camera_picture(c, scale), c.get("fade", 0) / 1000
            if c.get("video"):
                self.follow(c)
            self.cameras[c["entity"]]["drawn"] = image is not None
            if image:
                box, cam = QRectF(c["x"], c["y"], c["w"], c["h"]), self.cameras[c["entity"]]
                if fade and cam["late"]:
                    self.missing = True  # there may be a newer one; this one is for when it does not come
                now, cam["fade"] = time.monotonic(), fade or 1
                cam["box"] = self.at.mapRect(box).toAlignedRect()
                p.fillRect(box, Qt.black)
                if fade and cam["woke"] != self.woke and now - self.woke < 60:  # first time since the screen came on
                    cam["rise"] = None if self.change else now + RISE_WAIT
                    cam["woke"] = self.woke
                    if cam["rise"]:
                        self.fading.start()
                self.draw_image(p, box, image, 1, scale)
            elif fade:
                self.missing = True  # a slideshow's first picture is worth waiting for, like a photo
        p.setOpacity(1)

    @staticmethod
    def draw_image(p: QPainter, box: QRectF, image: QImage, alpha: float, scale: float) -> None:
        size = QRectF(0, 0, image.width() / scale, image.height() / scale)
        size.moveCenter(box.center())
        p.setOpacity(alpha)
        p.drawImage(size, image)


def main() -> int:
    ap = argparse.ArgumentParser(description="Wall Display player")
    ap.add_argument("--server", required=True, help="Home Assistant address, for example 192.168.1.10")
    ap.add_argument("--window", action="store_true", help="run in a window instead of full screen")
    ap.add_argument("--rotate", choices=("auto", "0", "90", "180", "270"), default="auto",
                    help="turn the picture clockwise; auto turns it when the display's shape asks for it")
    ap.add_argument("--home", type=Path, default=Path.home() / ".wall-display", help="where to keep the key and cache")
    args = ap.parse_args()
    app = QApplication(sys.argv[:1])
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
    args.home.mkdir(parents=True, exist_ok=True)
    link = Link(args.server, args.home)
    screen = Screen(link, None if args.rotate == "auto" else int(args.rotate), None if args.window else Panel())
    size = app.primaryScreen().size() * app.primaryScreen().devicePixelRatio()
    link.facts["resolution"] = f"{size.width()} x {size.height()}"
    if os.environ.get("WALL_DISPLAY_RESTARTS"):  # set by run.sh, which starts the player again
        link.facts["can_restart"] = True
        link.restart.connect(lambda: app.exit(3))
    if TRIAL.exists():
        def judge() -> None:
            if screen.works():
                TRIAL.unlink(missing_ok=True)
                checking.stop()
                print("Update: the new version works", flush=True)
        checking = QTimer(screen, interval=TRIAL_SECONDS * 1000)
        checking.timeout.connect(judge)
        checking.start()
    QShortcut(QKeySequence("Esc"), screen, activated=app.quit)
    if args.window:
        height = int(app.primaryScreen().availableGeometry().height() * 0.85)
        screen.resize(height * 9 // 16, height)
        screen.show()
    else:
        screen.setCursor(Qt.BlankCursor)
        screen.showFullScreen()
    link.start()
    return app.exec()


if __name__ == "__main__":
    sys.exit(main())
