"""Wall Display emulator for Windows.

Runs the add-on's server and the real Pi player on this computer, so displays can be built
and tested before anything is installed. Uses sample data, or your own Home Assistant.
"""
from __future__ import annotations

import asyncio
import json
import logging
import sys
import threading
import webbrowser
from logging.handlers import RotatingFileHandler
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / "addon" / "wall_display"), str(HERE.parent / "pi")]

from PySide6.QtCore import Qt, QTimer, QUrl  # noqa: E402
from PySide6.QtGui import QColor, QDesktopServices, QImage, QLinearGradient, QPainter, QPalette  # noqa: E402
from PySide6.QtWidgets import (QApplication, QCheckBox, QComboBox, QDialog, QDialogButtonBox, QFormLayout,  # noqa: E402
                               QHBoxLayout, QLabel, QLineEdit, QMessageBox, QPushButton, QVBoxLayout, QWidget)

import ha  # noqa: E402
import player  # noqa: E402
import server  # noqa: E402

HOME = Path.home() / ".wall-display-emulator"
PORT = 8199
SCREENS = [("Portrait 1080 x 1920", 1080, 1920), ("Landscape 1920 x 1080", 1920, 1080),
           ("Portrait 1200 x 1920", 1200, 1920), ("Landscape 1280 x 800", 1280, 800),
           ("Landscape 1024 x 600", 1024, 600), ("Landscape 800 x 480", 800, 480)]


class Server:
    """The add-on's server, in a thread of this program."""

    def __init__(self, home: Path, port: int, token: str = "", url: str = ""):
        self.error = ""
        self.sample = not url
        if url:
            ha.CORE, ha.SOCKET = url, "/api/websocket"
            server.os.environ["SUPERVISOR_TOKEN"] = token
        self.app = server.App(home / ("sample" if self.sample else "real"), home / "media", True, self.sample)
        self.port = port
        self.loop = asyncio.new_event_loop()
        self.thread = threading.Thread(target=self.run, daemon=True)

    def trust(self, uid: str, token: str) -> None:
        """Link the emulated screen without the code step."""
        old = self.app.store.units.get(uid, {})
        self.app.store.units[uid] = {"name": old.get("name", "Emulator"), "token": server.digest(token),
                                     "display": old.get("display")}

    def run(self) -> None:
        asyncio.set_event_loop(self.loop)
        self.task = self.loop.create_task(server.serve(self.app, self.port))
        try:
            self.loop.run_until_complete(self.task)
        except asyncio.CancelledError:
            pass
        except OSError as err:
            self.error = f"The emulator could not start. Is it already open?\n\n{err}"
        except Exception as err:
            logging.exception("Server stopped")
            self.error = str(err)

    def stop(self) -> None:
        if self.thread.is_alive():
            self.loop.call_soon_threadsafe(self.task.cancel)
            self.thread.join(6)

    def call(self, fn, *args) -> None:
        self.loop.call_soon_threadsafe(fn, *args)


class ConnectDialog(QDialog):
    def __init__(self, parent: QWidget, saved: dict):
        super().__init__(parent)
        self.setWindowTitle("Data source")
        self.url = QLineEdit(saved.get("url", ""), placeholderText="http://homeassistant.local:8123")
        self.token = QLineEdit(saved.get("token", ""), echoMode=QLineEdit.Password)
        self.real = QCheckBox("Use my Home Assistant instead of sample data")
        self.real.setChecked(bool(saved.get("use")))
        note = QLabel("Make the token in Home Assistant: your profile, Security, Long-lived access tokens. An "
                      f"administrator account is needed.\nIt is saved, unencrypted, only on this computer in\n{HOME}\n\n"
                      "With your Home Assistant connected, buttons on a display really do switch things in your home.")
        note.setWordWrap(True)
        buttons = QDialogButtonBox(QDialogButtonBox.Ok | QDialogButtonBox.Cancel)
        buttons.accepted.connect(self.check)
        buttons.rejected.connect(self.reject)
        form = QFormLayout(self)
        form.addRow(self.real)
        form.addRow("Address", self.url)
        form.addRow("Access token", self.token)
        form.addRow(note)
        form.addRow(buttons)
        self.setMinimumWidth(460)

    def check(self) -> None:
        url = self.url.text().strip().rstrip("/")
        if url and "://" not in url:
            url = "http://" + url
        parts = urlsplit(url)
        if self.real.isChecked() and (parts.scheme not in ("http", "https") or not parts.hostname or parts.path
                                      or not self.token.text().strip()):
            QMessageBox.warning(self, "Data source", "Enter the address (without a page name) and the access token.")
            return
        self.value = {"use": self.real.isChecked(), "url": url, "token": self.token.text().strip()}
        self.accept()


class Emulator(QWidget):
    def __init__(self, home: Path = HOME, port: int = PORT):
        super().__init__()
        self.home, self.port = home, port
        self.setWindowTitle("Wall Display emulator")
        self.settings = self.read("settings.json")
        self.source = self.read("home-assistant.json")
        self.sample_photos()

        self.link = player.Link(f"127.0.0.1:{port + 1}", home / "screen")
        self.screen = player.Screen(self.link, 0)
        self.stage = QWidget()
        self.stage.setAutoFillBackground(True)
        shade = QPalette()
        shade.setColor(QPalette.Window, QColor("#3a3f44"))
        self.stage.setPalette(shade)
        self.screen.setParent(self.stage)
        self.stage.resizeEvent = lambda _e: self.arrange()

        self.size_box = QComboBox()
        for name, w, h in SCREENS:
            self.size_box.addItem(name, (w, h))
        self.size_box.setCurrentIndex(min(self.settings.get("screen", 0), len(SCREENS) - 1))
        self.size_box.currentIndexChanged.connect(self.size_changed)
        self.showing = QComboBox()
        self.showing.activated.connect(self.choose)
        self.offline = QCheckBox("Act out a lost connection")
        self.offline.toggled.connect(self.link.pause)
        self.entity = QComboBox(editable=True, insertPolicy=QComboBox.NoInsert)
        self.entity.currentIndexChanged.connect(lambda _i: self.show_value())
        self.value = QLineEdit(placeholderText="New value, such as on")
        self.value.returnPressed.connect(self.set_value)
        self.source_label = QLabel(wordWrap=True)
        self.sample_box = QWidget()
        sample = QVBoxLayout(self.sample_box)
        sample.setContentsMargins(0, 0, 0, 0)
        for w in (QLabel("<b>Change a sample sensor</b>"), self.entity, self.value, self.button("Set value", self.set_value)):
            sample.addWidget(w)

        side = QVBoxLayout()
        for w in (self.button("Open the builder", self.open_builder), QLabel("<b>Screen</b>"), self.size_box,
                  QLabel("<b>Showing</b>"), self.showing, self.offline, self.sample_box,
                  QLabel("<b>Data</b>"), self.source_label, self.button("Change data source...", self.connect_dialog),
                  self.button("Open the photo folder", self.open_photos)):
            side.addWidget(w)
        side.addStretch()
        hint = QLabel("Click the screen to act out a touch.")
        side.addWidget(hint)
        panel = QWidget()
        panel.setFixedWidth(250)
        panel.setLayout(side)
        row = QHBoxLayout(self)
        row.addWidget(panel)
        row.addWidget(self.stage, 1)
        room = self.screen_room()
        self.resize(min(room.width() * 9 // 10, 1100), room.height() * 85 // 100)

        self.start_server()
        self.link.start()
        self.names: list = []
        self.timer = QTimer(self, interval=700)
        self.timer.timeout.connect(self.sync)
        self.timer.start()

    @staticmethod
    def screen_room():
        return QApplication.primaryScreen().availableGeometry()

    @staticmethod
    def button(text: str, action) -> QPushButton:
        b = QPushButton(text)
        b.clicked.connect(lambda _checked: action())
        return b

    def read(self, name: str) -> dict:
        try:
            return json.loads((self.home / name).read_text("utf-8"))
        except (OSError, ValueError):
            return {}

    def write(self, name: str, value: dict) -> None:
        player.write(self.home / name, json.dumps(value).encode())

    def sample_photos(self) -> None:
        folder = self.home / "media" / "Sample photos"
        if (self.home / "media").exists():
            return
        folder.mkdir(parents=True)
        for i, (top, bottom) in enumerate((("#1d3b5c", "#c98f5a"), ("#0f3d3e", "#8fc1a9"), ("#3b2350", "#d77a8a"))):
            image = QImage(1920, 1440, QImage.Format_RGB32)
            p = QPainter(image)
            g = QLinearGradient(0, 0, 0, 1440)
            g.setColorAt(0, QColor(top))
            g.setColorAt(1, QColor(bottom))
            p.fillRect(image.rect(), g)
            p.end()
            image.save(str(folder / f"sample-{i + 1}.jpg"), quality=90)

    # ---- Server
    def start_server(self) -> None:
        use = self.source.get("use")
        self.server = Server(self.home, self.port, self.source.get("token", ""), self.source["url"] if use else "")
        self.server.trust(self.link.headers["X-Unit"], self.link.headers["X-Token"])
        self.server.thread.start()
        self.sample_box.setVisible(self.server.sample)
        self.entity.clear()

    def connect_dialog(self) -> None:
        dialog = ConnectDialog(self, self.source)
        if dialog.exec():
            self.source = dialog.value
            self.write("home-assistant.json", self.source)
            self.server.stop()
            self.names = []
            self.start_server()

    def sync(self) -> None:
        """Keep the panel in step with the server."""
        if self.server.error:
            self.timer.stop()
            QMessageBox.critical(self, "Wall Display emulator", self.server.error)
            self.close()
            return
        app = self.server.app
        self.source_label.setText("Sample data" if self.server.sample else
                                  f"{self.source['url']}: " + ("connected" if app.ha.connected else
                                                               app.ha.problem or "connecting..."))
        unit = app.store.units.get(self.link.headers["X-Unit"])
        if not unit:  # unlinked in the builder; it shows a code now, as the Pi would
            self.showing.setEnabled(False)
            return
        self.showing.setEnabled(True)
        displays = [(did, d["name"]) for did, d in list(app.store.displays.items())]
        if displays and unit["display"] is None and not self.names:
            self.server.call(self.assign, displays[0][0])  # show the first display made
        now = [displays, unit["display"]]
        if now != self.names and not self.showing.view().isVisible():
            self.names = now if displays else []
            self.showing.clear()
            for did, name in displays:
                self.showing.addItem(name, did)
            self.showing.setCurrentIndex(self.showing.findData(unit["display"]))
            self.showing.setPlaceholderText("Nothing yet: make a display in the builder" if not displays else "Choose a display")
        if self.server.sample and not self.entity.count():
            for eid, s in sorted(app.ha.states.items()):
                self.entity.addItem(f"{s['attributes'].get('friendly_name', eid)} ({eid})", eid)

    def assign(self, did: str) -> None:  # runs in the server's thread
        app, uid = self.server.app, self.link.headers["X-Unit"]
        if uid in app.store.units and did in app.store.displays:
            app.store.units[uid]["display"] = did
            app.store.save()
            app.spawn(app.show(uid))

    def choose(self) -> None:
        self.server.call(self.assign, self.showing.currentData())

    def show_value(self) -> None:
        state = self.server.app.ha.states.get(self.entity.currentData() or "")
        self.value.setText(state["state"] if state else "")

    def set_value(self) -> None:
        eid = self.entity.currentData()
        if self.server.sample and eid and self.value.text().strip():
            self.server.call(self.server.app.ha.set_state, eid, self.value.text().strip())

    # ---- Window
    def size_changed(self) -> None:
        self.settings["screen"] = self.size_box.currentIndex()
        self.write("settings.json", self.settings)
        self.arrange()

    def arrange(self) -> None:
        w, h = self.size_box.currentData()
        room = self.stage.size()
        k = min((room.width() - 24) / w, (room.height() - 24) / h)
        size = max(1, round(w * k)), max(1, round(h * k))
        self.screen.setGeometry((room.width() - size[0]) // 2, (room.height() - size[1]) // 2, *size)

    def open_builder(self) -> None:
        webbrowser.open(f"http://127.0.0.1:{self.port}/")

    def open_photos(self) -> None:
        QDesktopServices.openUrl(QUrl.fromLocalFile(str(self.home / "media")))

    def closeEvent(self, event) -> None:
        self.timer.stop()
        self.server.stop()
        super().closeEvent(event)


def main() -> int:
    HOME.mkdir(parents=True, exist_ok=True)
    # Without a console window, messages go to a file.
    handler = RotatingFileHandler(HOME / "emulator.log", maxBytes=500_000, backupCount=1, encoding="utf-8")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", handlers=[handler])
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    if sys.stdout is None:
        sys.stdout = sys.stderr = open(HOME / "player.log", "w", encoding="utf-8", buffering=1)
    app = QApplication(sys.argv)
    window = Emulator()
    window.show()
    QTimer.singleShot(1500, lambda: window.server.error or window.open_builder())
    return app.exec()


if __name__ == "__main__":
    sys.exit(main())
