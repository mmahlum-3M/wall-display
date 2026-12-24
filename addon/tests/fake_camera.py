"""Stands in for Home Assistant's live camera: moving stripes, with the time written in black and white squares."""
import asyncio
import fractions
import time
from contextlib import asynccontextmanager

import av
import numpy as np
from aiortc import RTCConfiguration, RTCPeerConnection, RTCRtpSender, RTCSessionDescription, VideoStreamTrack

BITS, SIDE = 14, 48


class Stripes(VideoStreamTrack):
    def __init__(self, fps=24, size=(960, 720)):
        super().__init__()
        self.fps, self.size, self.n, self.start = fps, size, 0, None
        rough = np.random.default_rng(1).integers(-30, 30, (size[1] // 4, size[0] // 4, 1))  # as much detail as a real one
        self.rough = rough.repeat(4, 0).repeat(4, 1)

    async def recv(self):
        self.start = self.start or time.time()
        await asyncio.sleep(max(0, self.start + self.n / self.fps - time.time()))
        w, h = self.size
        x = (np.arange(w) + self.n * 6) % 240
        a = np.empty((h, w, 3), np.uint8)
        a[:] = np.where(x[:, None] < 120, (40, 60, 200), (200, 160, 40))
        a[60:] = np.clip(a[60:] + self.rough[60:], 0, 255)
        ms = int(time.time() * 1000) % (1 << BITS)
        for i in range(BITS):
            a[h // 2:h // 2 + SIDE, 100 + i * SIDE:100 + (i + 1) * SIDE] = 255 if ms >> i & 1 else 0
        frame = av.VideoFrame.from_ndarray(a, "rgb24").reformat(format="yuv420p")
        frame.pts, frame.time_base = int(self.n * 90000 / self.fps), fractions.Fraction(1, 90000)
        self.n += 1
        return frame


class Camera:
    def __init__(self):
        self.open, self.asked = 0, 0

    @asynccontextmanager
    async def live(self, entity, offer):
        self.asked += 1
        pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))
        sender = pc.addTrack(Stripes())
        await pc.setRemoteDescription(RTCSessionDescription(offer, "offer"))
        t = next(t for t in pc.getTransceivers() if t.sender is sender)
        t.setCodecPreferences([c for c in RTCRtpSender.getCapabilities("video").codecs if c.mimeType == "video/H264"])
        await pc.setLocalDescription(await pc.createAnswer())
        self.open += 1
        try:
            yield pc.localDescription.sdp
        finally:
            self.open -= 1
            await asyncio.wait({asyncio.ensure_future(pc.close())}, timeout=1)
