"""Live video for camera pop-ups.

Home Assistant offers cameras as WebRTC, which starts at once and is not seconds behind like its recorded stream.
A Raspberry Pi would need more programs to play that, so it is received here and passed on as pictures.
"""
from __future__ import annotations

import asyncio
import logging
from fractions import Fraction
from contextlib import asynccontextmanager

try:
    import av
    from aiortc import RTCConfiguration, RTCPeerConnection, RTCSessionDescription
except ImportError:  # the emulator on a computer does without
    av = None

log = logging.getLogger("video")
FIRST, NEXT = 8, 5  # seconds to wait for the first picture, and for each one after it
LINGER = 5  # seconds a camera stays connected after the last screen left
# Size and compression (2 is best, 31 is worst) of the pictures. A screen with weak Wi-Fi gets the later ones.
LEVELS = ((1, 5), (1, 9), (0.75, 10), (0.5, 10), (0.35, 12))


class NoVideo(Exception):
    """This camera has no live video, or it stopped."""


async def close(pc) -> None:
    await asyncio.wait({asyncio.ensure_future(pc.close())}, timeout=3)


class Feed:
    """One camera, for every screen that shows it."""

    def __init__(self, ha, entity: str):
        self.viewers, self.number, self.frame, self.problem = 0, 0, None, None
        self.news = asyncio.Event()
        self.task = asyncio.create_task(self.run(ha, entity))

    def tell(self) -> None:
        self.news.set()
        self.news = asyncio.Event()

    async def run(self, ha, entity: str) -> None:
        pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))  # Home Assistant is near, so no outside server is asked
        try:
            pc.addTransceiver("video", direction="recvonly")
            await pc.setLocalDescription(await pc.createOffer())
            async with ha.live(entity, pc.localDescription.sdp) as answer:
                try:
                    await pc.setRemoteDescription(RTCSessionDescription(answer, "answer"))
                    track = pc.getReceivers()[0].track
                    while True:
                        self.frame = await asyncio.wait_for(track.recv(), NEXT if self.number else FIRST)
                        self.number += 1
                        self.tell()
                finally:  # before the other side goes: aiortc may never finish closing after that
                    self.frame = None
                    await close(pc)
        except asyncio.CancelledError:
            raise
        except Exception as err:
            self.problem = str(err) or type(err).__name__
            log.warning("Live video of %s: %s", entity, self.problem)
        finally:
            self.problem = self.problem or "closed"
            self.tell()
            await close(pc)

    async def after(self, number: int):
        """The newest picture, once there is one newer than this number."""
        while self.number <= number:
            if self.problem:
                raise NoVideo(self.problem)
            await self.news.wait()
        if self.frame is None:
            raise NoVideo(self.problem or "closed")
        return self.number, self.frame


class Videos:
    def __init__(self, ha):
        self.ha, self.feeds, self.levels = ha, {}, {}

    @asynccontextmanager
    async def watch(self, entity: str):
        if av is None:
            raise NoVideo("not installed")
        feed = self.feeds.get(entity)
        if not feed or feed.problem:
            feed = self.feeds[entity] = Feed(self.ha, entity)
        feed.viewers += 1
        try:
            yield feed
        finally:
            feed.viewers -= 1
            asyncio.get_running_loop().call_later(LINGER, self.leave, entity, feed)

    def leave(self, entity: str, feed: Feed) -> None:
        if not feed.viewers:
            feed.task.cancel()
            if self.feeds.get(entity) is feed:
                del self.feeds[entity]


class Pictures:
    """Turns video into JPEG pictures of just the size a screen needs."""

    def __init__(self, w: int, h: int, fit: str, level: int = 0):
        self.level, self.sent, self.good, self.since = level, 0, 0, None
        self.w, self.h, self.pick, self.coder, self.count = w, h, min if fit == "fit" else max, None, 0

    def make(self, frame) -> bytes:
        part, quality = LEVELS[self.level]
        scale = self.pick(self.w / frame.width, self.h / frame.height) * part
        w, h = max(2, round(frame.width * scale)), max(2, round(frame.height * scale))
        if not self.coder or self.made != (w, h, quality):
            self.made = w, h, quality
            self.coder = av.CodecContext.create("mjpeg", "w")
            self.coder.width, self.coder.height, self.coder.pix_fmt = w, h, "yuvj420p"
            self.coder.framerate = 30
            self.coder.options = {"qmin": str(quality), "qmax": str(quality), "threads": "1"}  # more threads make bigger pictures
        small = frame.reformat(w, h, "yuvj420p")
        small.pts, small.time_base, self.count = self.count, Fraction(1, 30), self.count + 1  # it takes them only in order
        return b"".join(bytes(p) for p in self.coder.encode(small))

    def adapt(self, now: float, number: int) -> None:
        """After each picture: make them lighter when fewer arrive than the camera has, and better again when all do."""
        if self.since is None:
            self.since = now, number
        self.sent += 1
        start, first = self.since
        if now - start < 1:
            return
        there = max(1, number - first)
        if self.sent < 0.6 * there and self.level < len(LEVELS) - 1:
            # A picture's weight falls by about a third with each level.
            self.level, self.good = min(len(LEVELS) - 1, self.level + (2 if self.sent < 0.3 * there else 1)), 0
        elif self.sent >= 0.85 * there:
            self.good += 1
            if self.good >= 6 and self.level:
                self.level, self.good = self.level - 1, 0
        self.since, self.sent = (now, number), 0
