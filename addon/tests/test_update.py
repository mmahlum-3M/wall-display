"""Runs the real launcher (pi/run.sh) and player against the real add-on, and has the player update itself.

Needs bash, and a Python with PySide6-Essentials and aiohttp."""
import asyncio
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "addon" / "wall_display"))
import server  # noqa: E402

PORT, UID, TOKEN = 18299, "0123456789abcdef", "t" * 40
SOURCE = (ROOT / "addon" / "wall_display" / "player.py").read_text("utf-8")
BASH = shutil.which("bash", path=r"C:\Program Files\Git\usr\bin") if os.name == "nt" else shutil.which("bash")


def version(name: str, start: str = "") -> bytes:
    """The real player with a short trial; start is put where the program begins."""
    text = SOURCE.replace("TRIAL_SECONDS = 20", "TRIAL_SECONDS = 1").replace("def main() -> int:\n", f"def main() -> int:\n    print('RUNS {name}', flush=True)\n{start}")
    assert f'RUNS {name}' in text and "TRIAL_SECONDS = 1 " in text
    return text.encode()


class Update(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.home = Path(tempfile.mkdtemp())
        self.pi = self.home / "wall-display"
        self.pi.mkdir()
        shutil.copy(ROOT / "pi" / "run.sh", self.pi)
        (self.pi / "player.py").write_bytes(version("old"))
        (self.home / ".wall-display").mkdir()
        (self.home / ".wall-display" / "unit.json").write_text(json.dumps({"id": UID, "token": TOKEN}))
        server.PLAYER = self.home / "offered.py"
        self.app = server.App(self.home / "data", self.home, True, True)
        self.app.store.displays = {"day00001": {"name": "Day", "width": 1080, "height": 1920, "background": "#000000", "widgets": []}}
        self.app.store.units = {UID: {"name": "Kitchen", "token": server.digest(TOKEN), "display": "day00001"}}
        self.serving = asyncio.create_task(server.serve(self.app, PORT))

    async def asyncTearDown(self):
        mine = f"127.0.0.1:{PORT + 1}"  # the launcher first, or it would start the player again
        if os.name == "nt":
            for name in ("bash.exe", "python.exe"):
                subprocess.run(["powershell", "-NoProfile", "-Command", f"Get-CimInstance Win32_Process -Filter \"Name='{name}'\" | Where-Object "
                                f"CommandLine -like '*{mine}*' | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }}"])
        else:
            self.run.kill()
            subprocess.run(["pkill", "-KILL", "-f", f"player.py --server {mine}"])
        self.run.wait()
        self.serving.cancel()
        await asyncio.gather(self.serving, return_exceptions=True)
        self.log.close()

    def start(self, offered: bytes):
        server.PLAYER.write_bytes(offered)
        self.log = open(self.home / "log", "wb")
        env = {**os.environ, "PATH": str(Path(BASH).parent) + os.pathsep + os.environ["PATH"], "HOME": str(self.home), "USERPROFILE": str(self.home), "QT_QPA_PLATFORM_OVERRIDE": "offscreen",
               "WALL_DISPLAY_PYTHON": Path(sys.executable).as_posix(), "WALL_DISPLAY_TRIAL": "12", "WALL_DISPLAY_PAUSE": "1"}
        self.run = subprocess.Popen([BASH, str(self.pi / "run.sh"), f"127.0.0.1:{PORT + 1}", "auto"], stdout=self.log, stderr=self.log, env=env)

    def said(self) -> str:
        return (self.home / "log").read_text("utf-8", "replace")

    async def until(self, check, what):
        for _ in range(450):
            if check():
                return
            await asyncio.sleep(0.1)
        self.fail(f"{what}\n{self.said()}")

    def running(self) -> bytes:
        return (self.pi / "player.py").read_bytes()

    async def goes_back(self, bad: bytes):
        self.start(bad)
        await self.until(lambda: "Going back" in self.said() and self.said().count("RUNS old") == 2 and UID in self.app.sockets, "did not go back")
        self.assertEqual(self.running(), version("old"))
        self.assertEqual((self.pi / "refused").read_text().strip(), hashlib.sha256(bad).hexdigest())
        await self.app.show(UID)  # offered again
        await asyncio.sleep(3)
        self.assertFalse((self.pi / "trial").exists() or (self.pi / "next.py").exists())
        self.assertEqual(self.said().count("Trying the new version"), 1, "tried once only")

    async def test_updates(self):
        self.start(version("new"))
        await self.until(lambda: "the new version works" in self.said(), "did not update")
        self.assertEqual(self.running(), version("new"))
        self.assertFalse((self.pi / "trial").exists())
        await self.app.show(UID)
        await asyncio.sleep(2)
        self.assertEqual(self.said().count("Trying the new version"), 1)
        self.assertIn(UID, self.app.sockets)

    async def test_same_version_is_left_alone(self):
        self.start(version("old"))
        await self.until(lambda: UID in self.app.sockets, "did not connect")
        await asyncio.sleep(3)
        self.assertEqual(self.said().count("RUNS old"), 1)

    async def test_new_version_stops(self):
        await self.goes_back(version("broken", "    raise RuntimeError('broken on purpose')\n"))

    async def test_new_version_hangs(self):
        await self.goes_back(version("stuck", "    time.sleep(999)\n"))

    async def test_new_version_cannot_draw(self):
        await self.goes_back(version("blind").replace(b"        p = QPainter(self)\n", b"        raise RuntimeError('cannot draw')\n"))

    async def test_only_linked_screens_get_the_program(self):
        self.start(version("old"))
        from aiohttp import ClientSession
        async with ClientSession() as http:
            async with http.get(f"http://127.0.0.1:{PORT + 1}/player.py") as r:
                self.assertEqual(r.status, 403)


if __name__ == "__main__":
    unittest.main()
