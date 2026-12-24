"""Live video for a pop-up, from a camera's WebRTC to the pictures a screen gets. Needs aiortc."""
import asyncio
import io
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path[:0] = [str(Path(__file__).resolve().parents[1] / "wall_display"), str(Path(__file__).resolve().parent)]
import aiohttp  # noqa: E402
import server  # noqa: E402
import video  # noqa: E402

PORT, HEAD = 8931 + os.getpid() % 500 * 2, {"X-Unit": "a" * 16, "X-Token": "t" * 32}


@unittest.skipIf(video.av is None, "aiortc is not installed")
class Test(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from fake_camera import Camera
        video.LINGER = 0.5
        asyncio.get_running_loop().set_debug(False)  # too slow for video
        self.app = a = server.App(Path(tempfile.mkdtemp()), Path(tempfile.mkdtemp()), True, True)
        a.store.displays = {"d": {"id": "d", "name": "D", "width": 1080, "height": 1920, "widgets": []}}
        a.store.units = {HEAD["X-Unit"]: {"name": "A", "display": "d", "token": server.digest(HEAD["X-Token"])}}
        a.store.popups = {"p": server.check_popup({"camera": "camera.driveway", "sensor": "binary_sensor.doorbell"}, {})}
        self.camera = Camera()
        self.plain, a.ha.live = a.ha.live, self.camera.live
        self.task = asyncio.create_task(server.serve(a, PORT))
        self.http = aiohttp.ClientSession(headers=HEAD)
        await asyncio.sleep(0.5)
        self.url = f"http://127.0.0.1:{PORT + 1}/video/camera.driveway?w=500&h=375&fit=fill"

    async def asyncTearDown(self):
        await self.http.close()
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)

    async def refused(self, status):
        with self.assertRaises(aiohttp.WSServerHandshakeError) as e:
            async with self.http.ws_connect(self.url):
                pass
        self.assertEqual(e.exception.status, status)

    async def test_only_while_open(self):
        await self.refused(403)
        self.assertEqual(self.camera.asked, 0)

    async def test_no_video(self):
        self.app.ha.live = self.plain
        self.app.popups.test("p")
        await self.refused(404)

    async def test_weak_wifi(self):
        self.app.popups.test("p")
        p = video.Pictures(500, 375, "fill")
        for n in range(1, 40):  # 5 of 24 arrive
            p.adapt(n / 5, n * 5)
        self.assertEqual(p.level, len(video.LEVELS) - 1)
        for n in range(1, 24 * 30):  # all arrive
            p.adapt(8 + n / 24, 200 + n)
        self.assertEqual(p.level, 0)
        q = video.Pictures(500, 375, "fill")
        for n in range(1, 60):  # a camera that is slow itself
            q.adapt(n / 5, n)
        self.assertEqual(q.level, 0)
        async with self.http.ws_connect(self.url) as ws:
            sizes = []
            for _ in range(6):
                await ws.send_str("next")
                sizes.append(len(await ws.receive_bytes(timeout=5)))
                await asyncio.sleep(0.7)
            self.assertLess(sizes[-1], sizes[0] * 0.5, sizes)

    async def test_pictures(self):
        self.app.popups.test("p")
        async with self.http.ws_connect(self.url) as one, self.http.ws_connect(self.url) as two:
            await two.send_str("next")
            await two.receive_bytes(timeout=5)
            await asyncio.sleep(1)  # the simulated camera takes a moment to get going
            start = asyncio.get_running_loop().time()
            for n in range(24):
                await one.send_str("next")
                data = await one.receive_bytes(timeout=5)
            took = asyncio.get_running_loop().time() - start
            self.assertLess(took, 2)
            with video.av.open(io.BytesIO(data), format="jpeg_pipe") as f:
                frame = next(f.decode(video=0))
            self.assertEqual((frame.width, frame.height), (500, 375))
            r, g, b = sorted(map(tuple, frame.to_ndarray(format="rgb24")[20, ::25].tolist()))[-3]  # inside a light stripe
            self.assertTrue(abs(r - 200) < 16 and abs(g - 160) < 16 and abs(b - 40) < 24, (r, g, b))
            self.assertEqual((self.camera.asked, self.camera.open), (1, 1), "one connection for both screens")
            with self.assertRaises(asyncio.TimeoutError):  # none unasked
                await one.receive_bytes(timeout=0.3)
        await asyncio.sleep(1.2)
        self.assertEqual(self.camera.open, 0, "let go of the camera afterwards")


    async def test_again_and_again(self):
        import threading
        for n in range(4):
            self.app.popups.test("p")
            async with self.http.ws_connect(self.url) as ws:
                await ws.send_str("next")
                await ws.receive_bytes(timeout=8)
            await asyncio.sleep(0.9)
            self.assertEqual((self.camera.open, len(self.app.videos.feeds)), (0, 0))
        left = [t for t in asyncio.all_tasks() if "Feed" in t.get_coro().__qualname__]
        self.assertFalse(left)
        self.assertLess(len([t for t in threading.enumerate() if "coder" in t.name]), 2)

    async def test_camera_stops(self):
        self.app.popups.test("p")
        async with self.http.ws_connect(self.url) as ws:
            await ws.send_str("next")
            await ws.receive_bytes(timeout=8)
            next(iter(self.app.videos.feeds.values())).task.cancel()
            for _ in range(3):
                await ws.send_str("next")
            while (m := await ws.receive(timeout=5)).type == aiohttp.WSMsgType.BINARY:
                pass
            self.assertEqual(m.type, aiohttp.WSMsgType.CLOSE)


if __name__ == "__main__":
    unittest.main()
