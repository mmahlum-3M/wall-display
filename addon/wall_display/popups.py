"""Camera pop-ups: when a sensor goes on, show a camera over whatever a screen displays."""
from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from datetime import datetime

log = logging.getLogger("popups")
KEY = "wall_display.popup"  # travels to the screen among the entity states, so every player can draw it
LONGEST = 300  # seconds a pop-up may stay when its sensor never goes off
SIZES = ("large", "small")
CORNERS = ("top-left", "top-right", "bottom-left", "bottom-right")
SHAPES = ("4:3", "16:9", "1:1", "3:4", "9:16")
TIME = re.compile(r"([01]\d|2[0-3]):[0-5]\d")


def check_popup(p, displays_units: dict) -> dict:
    """A clean copy of a pop-up's settings. Raises ValueError with what is wrong."""
    if not isinstance(p, dict):
        raise ValueError("That pop-up is not valid.")
    camera, sensor = str(p.get("camera", "")), str(p.get("sensor", ""))
    if not camera.startswith("camera."):
        raise ValueError("Choose a camera.")
    if "." not in sensor:
        raise ValueError("Choose the sensor that opens it.")
    quiet = [str(p.get(k) or "") for k in ("quietFrom", "quietTo")]
    if any(q and not TIME.fullmatch(q) for q in quiet) or bool(quiet[0]) != bool(quiet[1]):
        raise ValueError("Quiet hours need a start and an end, or neither.")
    seconds = p.get("seconds", 10)
    if not isinstance(seconds, (int, float)) or not 1 <= seconds <= LONGEST:
        raise ValueError(f"The time it stays can be 1 to {LONGEST} seconds.")
    units = p.get("units")
    return {"label": str(p.get("label", "")).strip()[:80], "camera": camera[:200], "sensor": sensor[:200],
            "size": p.get("size") if p.get("size") in SIZES else "large",
            "corner": p.get("corner") if p.get("corner") in CORNERS else "bottom-right",
            "shape": p.get("shape") if p.get("shape") in SHAPES else "4:3",
            "seconds": seconds, "quietFrom": quiet[0], "quietTo": quiet[1], "enabled": p.get("enabled") is not False,
            "units": [u for u in units if u in displays_units] if isinstance(units, list) else None}  # None: every screen


def is_quiet(p: dict, now: datetime) -> bool:
    start, end, at = p["quietFrom"], p["quietTo"], now.strftime("%H:%M")
    if not start or start == end:
        return False
    return start <= at < end if start < end else at >= start or at < end


class Popups:
    def __init__(self, app, clock=time.monotonic):
        self.app, self.clock = app, clock
        self.on: dict[str, bool] = {}  # sensors, as last seen
        self.runs: dict[str, dict] = {}  # pop-ups that are open: number, start, until, only (the screens of a test)
        self.off_at: dict[str, float] = {}
        self.closed: set[tuple[str, str]] = set()  # closed by a tap: pop-up, screen
        self.sent: dict[str, dict] = {}
        self.count = 0
        self.wake = asyncio.Event()

    # ---- When
    def state_changed(self, entity: str | None) -> None:
        """Called for every single change: a doorbell can be on for less than a millisecond."""
        if entity is None:  # just connected; what is on already is not news
            self.on = {e: self.is_on(e) for e in {p["sensor"] for p in self.app.store.popups.values()}}
            return
        mine = [i for i, p in self.app.store.popups.items() if p["sensor"] == entity]
        if not mine:
            return
        if entity.startswith("event."):
            if self.is_fresh(entity):
                for i in mine:
                    self.begin(i)
                    self.end(i)
            return
        now, before = self.is_on(entity), self.on.get(entity)
        self.on[entity] = now
        for i in mine:
            if now and before is False:
                self.begin(i)
            elif before and not now:
                self.end(i)

    def is_on(self, entity: str) -> bool:
        return (self.app.ha.states.get(entity) or {}).get("state") in ("on", "open")

    def is_fresh(self, entity: str) -> bool:
        """An event's state is when it happened. Old ones come back when Home Assistant restarts."""
        try:
            at = datetime.fromisoformat((self.app.ha.states.get(entity) or {}).get("state", ""))
            return abs((datetime.now().astimezone() - at).total_seconds()) < 30
        except (TypeError, ValueError):
            return False

    def begin(self, i: str, test: bool = False) -> None:
        p, now = self.app.store.popups[i], self.clock()
        if not test and (not p["enabled"] or is_quiet(p, datetime.now().astimezone())):
            return
        # A small one that was closed by a tap stays away until its sensor has been quiet for a minute.
        if test or p["size"] == "large" or now - self.off_at.get(i, -math.inf) >= 60:
            self.closed = {c for c in self.closed if c[0] != i}
        self.count += 1
        self.runs[i] = {"number": self.count, "start": now, "until": None, "only": None}
        self.wake.set()

    def end(self, i: str) -> None:
        self.off_at[i] = self.clock()
        if i in self.runs:
            self.runs[i]["until"] = self.clock() + self.app.store.popups[i]["seconds"]
            self.wake.set()

    def test(self, i: str, uid: str | None = None) -> None:
        """Open it now, on one screen or on all of its own."""
        self.tidy()
        if uid is None:
            self.begin(i, test=True)
        else:
            self.closed.discard((i, uid))
            self.wake.set()
            run = self.runs.get(i)
            if run and run["only"] is None:
                return  # it is open for real, so leave it to its sensor
            self.count += 1
            self.runs[i] = {"number": self.count, "start": self.clock(), "until": None,
                            "only": {uid, *(run["only"] if run else ())}}
        self.runs[i]["until"] = self.clock() + self.app.store.popups[i]["seconds"]

    def close(self, uid: str) -> None:
        """A tap closes everything that is open on that screen, not just the one on top."""
        self.closed |= {(i, uid) for i in self.runs}
        self.wake.set()

    def forget(self, i: str) -> None:
        self.runs.pop(i, None)
        self.on.pop(i, None)
        self.wake.set()

    def settings_changed(self) -> None:
        for p in self.app.store.popups.values():
            self.on.setdefault(p["sensor"], self.is_on(p["sensor"]))

    # ---- What each screen shows
    def tidy(self) -> float | None:
        """Drop what is over. Returns the seconds until the next one is."""
        now = self.clock()
        ends = {i: min(r["until"] or math.inf, r["start"] + max(LONGEST, self.app.store.popups[i]["seconds"]))
                for i, r in self.runs.items() if i in self.app.store.popups}
        self.runs = {i: self.runs[i] for i, end in ends.items() if end > now}
        return min((end - now for i, end in ends.items() if end > now), default=None)

    def for_unit(self, uid: str) -> dict:
        """The state to add for this screen, or nothing."""
        self.tidy()
        unit, popups = self.app.store.units.get(uid), self.app.store.popups
        if not unit or not unit.get("on", True):
            return {}
        here = [i for i, run in self.runs.items() if (i, uid) not in self.closed
                and (run["only"] is None or uid in run["only"])
                and (popups[i]["units"] is None or uid in popups[i]["units"])]
        if not here:
            return {}
        i = max(here, key=lambda i: (popups[i]["size"] == "large", self.runs[i]["number"]))
        p = popups[i]
        return {KEY: {"state": p["size"], "attributes": {
            "id": f"{i}-{self.runs[i]['number']}", "camera": p["camera"], "label": p["label"],
            "corner": p["corner"], "shape": p["shape"]}}}

    def camera_for(self, uid: str) -> str | None:
        shown = self.for_unit(uid).get(KEY)
        return shown and shown["attributes"]["camera"]

    async def run(self) -> None:
        while True:
            left = self.tidy()
            try:
                await asyncio.wait_for(self.wake.wait(), None if left is None else left + 0.02)
            except asyncio.TimeoutError:
                pass
            self.wake.clear()
            for uid in list(self.app.sockets):
                try:
                    if self.for_unit(uid) != self.sent.get(uid, {}):
                        await self.app.send_states(uid)
                except Exception:
                    log.exception("Could not update a screen")
