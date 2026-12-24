"""Home Assistant connection, and a stand-in with sample data for development."""
from __future__ import annotations

import asyncio
import logging
import math
import os
import struct
import zlib
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import aiohttp

log = logging.getLogger("ha")
SHOW_EVENT = "wall_display_show"
CORE = "http://supervisor/core"
SOCKET = "/websocket"  # "/api/websocket" when talking to Home Assistant directly


def whole_days(halves: list) -> list:
    """Join separate day and night forecasts, as the US National Weather Service sends them, into days.

    A day takes its low from the night that follows, and everything else from the daytime when that is there.
    """
    days: dict = {}
    for half in halves:
        date = datetime.fromisoformat(half["datetime"]).astimezone().date()
        if half.get("is_daytime"):
            days[date] = {**half, "templow": days.get(date, {}).get("templow")}
        elif date in days:
            days[date]["templow"] = half.get("temperature")
        else:  # the day is over, so only its night is left
            days[date] = {**half, "temperature": None, "templow": half.get("temperature")}
    return [days[d] for d in sorted(days)]


class HomeAssistant:
    """Uses the Supervisor's proxy, so no access token has to be created or stored."""

    def __init__(self, on_change, on_event):
        self.states: dict[str, dict] = {}
        self.connected = False
        self.problem = ""
        self.on_change = on_change  # called with an entity id, or None for "everything"
        self.on_event = on_event
        self.headers = {"Authorization": f"Bearer {os.environ.get('SUPERVISOR_TOKEN', '')}"}

    async def run(self) -> None:
        async with aiohttp.ClientSession(headers=self.headers) as self.http:
            while True:
                try:
                    await self._listen()
                except (aiohttp.ClientError, OSError, asyncio.TimeoutError, RuntimeError) as err:
                    self.problem = str(err) or "no answer"
                    log.warning("Home Assistant connection: %s", self.problem)
                if self.connected:
                    # Old door states must not look current.
                    self.connected, self.states = False, {}
                    self.on_change(None)
                await asyncio.sleep(5)

    async def _listen(self) -> None:
        async with self.http.ws_connect(CORE + SOCKET, heartbeat=30, max_msg_size=0) as ws:
            await ws.receive_json(timeout=15)  # auth_required
            await ws.send_json({"type": "auth", "access_token": os.environ["SUPERVISOR_TOKEN"]})
            reply = await ws.receive_json(timeout=15)
            if reply.get("type") != "auth_ok":
                raise RuntimeError(f"sign-in refused: {reply.get('message')}")
            # Subscribe before asking for all states, so no change is missed in between.
            await ws.send_json({"id": 1, "type": "subscribe_events", "event_type": "state_changed"})
            await ws.send_json({"id": 2, "type": "subscribe_events", "event_type": SHOW_EVENT})
            await ws.send_json({"id": 3, "type": "get_states"})
            async for msg in ws:
                if msg.type != aiohttp.WSMsgType.TEXT:
                    continue
                m = msg.json()
                if m["type"] == "result":
                    if not m["success"]:
                        raise RuntimeError(f"request {m['id']} failed: {m.get('error')}")
                    if m["id"] == 3:
                        self.states = {s["entity_id"]: s for s in m["result"]}
                        self.connected, self.problem = True, ""
                        log.info("Connected to Home Assistant, %d entities", len(self.states))
                        self.on_change(None)
                elif m["type"] == "event":
                    event = m["event"]
                    if event["event_type"] == SHOW_EVENT:
                        self.on_event(event["data"])
                    elif self.connected:
                        eid, new = event["data"]["entity_id"], event["data"]["new_state"]
                        if new:
                            self.states[eid] = new
                        else:
                            self.states.pop(eid, None)
                        self.on_change(eid)

    async def calendar(self, entity: str, start: datetime, end: datetime) -> list:
        async with self.http.get(f"{CORE}/api/calendars/{entity}",
                                 params={"start": start.isoformat(), "end": end.isoformat()},
                                 timeout=aiohttp.ClientTimeout(total=60)) as r:
            r.raise_for_status()
            return await r.json()

    async def forecast(self, entity: str) -> list:
        can = self.states.get(entity, {}).get("attributes", {}).get("supported_features", 1)
        kind = "twice_daily" if can & 4 and not can & 1 else "daily"
        async with self.http.post(CORE + "/api/services/weather/get_forecasts?return_response",
                                  json={"entity_id": entity, "type": kind},
                                  timeout=aiohttp.ClientTimeout(total=60)) as r:
            r.raise_for_status()
            found = (await r.json())["service_response"][entity]["forecast"]
        return whole_days(found) if kind == "twice_daily" else found

    async def history(self, entity: str, hours: int) -> list:
        end = datetime.now(timezone.utc)
        start = (end - timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")
        params = {"filter_entity_id": entity, "end_time": end.strftime("%Y-%m-%dT%H:%M:%SZ"),
                  "minimal_response": "1", "no_attributes": "1", "significant_changes_only": "0"}
        async with self.http.get(f"{CORE}/api/history/period/{start}", params=params,
                                 timeout=aiohttp.ClientTimeout(total=60)) as r:
            r.raise_for_status()
            rows = await r.json()
        return [(datetime.fromisoformat(s["last_changed"]).timestamp() * 1000, s["state"]) for s in (rows[0] if rows else [])]

    async def camera(self, entity: str) -> tuple[bytes, str]:
        async with self.http.get(f"{CORE}/api/camera_proxy/{entity}", timeout=aiohttp.ClientTimeout(total=20)) as r:
            r.raise_for_status()
            return await r.read(), r.content_type

    @asynccontextmanager
    async def live(self, entity: str, offer: str):
        """Ask for a camera's live video. Gives the answer to the offer; the video goes on until this is left."""
        async with self.http.ws_connect(CORE + SOCKET, heartbeat=30, max_msg_size=0) as ws:
            await ws.receive_json(timeout=15)  # auth_required
            await ws.send_json({"type": "auth", "access_token": os.environ["SUPERVISOR_TOKEN"]})
            if (await ws.receive_json(timeout=15)).get("type") != "auth_ok":
                raise RuntimeError("sign-in refused")
            await ws.send_json({"id": 1, "type": "camera/webrtc/offer", "entity_id": entity, "offer": offer})
            answer, ways, last = None, [], None
            while True:  # the ways to reach the camera come after the answer, all at once
                left = 10 if last is None else last - asyncio.get_running_loop().time()
                try:
                    m = await ws.receive_json(timeout=max(0.01, left))
                except asyncio.TimeoutError:
                    if answer is None:
                        raise
                    break
                if m["type"] == "result" and not m["success"]:
                    raise RuntimeError((m.get("error") or {}).get("message") or "refused")
                event = m.get("event") or {}
                if event.get("type") == "error":
                    raise RuntimeError(event.get("message") or "refused")
                if event.get("type") == "answer":
                    answer = event["answer"]
                    last = asyncio.get_running_loop().time() + 0.2
                elif event.get("type") == "candidate":
                    way = event["candidate"]
                    way = way.get("candidate", "") if isinstance(way, dict) else way
                    if " udp " in way.lower() and " typ host" in way:
                        ways.append(f"a={way}\r\n")
            quiet = asyncio.create_task(self._drain(ws))
            try:
                yield answer.rstrip("\r\n") + "\r\n" + "".join(ways)
            finally:
                quiet.cancel()

    @staticmethod
    async def _drain(ws) -> None:
        async for _ in ws:
            pass

    async def call(self, service: str, entity: str) -> None:
        async with self.http.post(f"{CORE}/api/services/{service.replace('.', '/')}", json={"entity_id": entity},
                                  timeout=aiohttp.ClientTimeout(total=20)) as r:
            r.raise_for_status()


class SampleHome:
    """Made-up home for trying the app on a computer (server.py --dev)."""

    def __init__(self, on_change, on_event):
        self.connected = True
        self.on_change, self.on_event = on_change, on_event
        self.states = {}
        for eid, state, name, attrs in [
            ("binary_sensor.front_door", "off", "Front Door", {}),
            ("binary_sensor.back_door", "on", "Back Door", {}),
            ("binary_sensor.basement_door", "unavailable", "Basement Door", {}),
            ("cover.garage_door", "closed", "Garage Door", {}),
            ("climate.thermostat", "heat", "Thermostat",
             {"current_temperature": 66, "temperature": 64, "current_humidity": 48}),
            ("weather.home", "partlycloudy", "Home", {"temperature": 40, "humidity": 94}),
            ("sun.sun", "above_horizon", "Sun",
             {"next_rising": (datetime.now().astimezone() + timedelta(days=1)).replace(hour=7, minute=14).isoformat()}),
            ("sensor.outdoor_temperature", "41.3", "Outdoor temperature", {"unit_of_measurement": "°F"}),
            ("sensor.washer", "running", "Washer", {}),
            ("binary_sensor.hall_motion", "off", "Hall motion", {"device_class": "motion"}),
            ("light.kitchen", "on", "Kitchen light", {}),
            ("switch.fan", "off", "Fan", {}),
            ("lock.front", "locked", "Front lock", {}),
            ("scene.movie", "unknown", "Movie time", {}),
            ("person.sam", "not_home", "Sam", {}),
            ("binary_sensor.doorbell", "off", "Doorbell", {}),
            ("binary_sensor.porch_person", "off", "Porch person detected", {}),
            ("event.doorbell", "unknown", "Doorbell event", {"event_types": ["ring"]}),
            ("camera.driveway", "idle", "Driveway", {}),
            ("calendar.family", "off", "Family", {}),
            ("calendar.holidays", "off", "Holidays", {}),
        ]:
            self.states[eid] = {"entity_id": eid, "state": state, "attributes": {"friendly_name": name, **attrs}}

    async def run(self) -> None:
        await asyncio.Event().wait()

    def set_state(self, eid: str, state: str) -> None:
        self.states[eid]["state"] = state
        self.on_change(eid)

    async def calendar(self, entity: str, start: datetime, end: datetime) -> list:
        today = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)

        def day(n):
            return {"date": (today + timedelta(days=n)).date().isoformat()}

        def at(n, h, m=0):
            return {"dateTime": (today + timedelta(days=n, hours=h, minutes=m)).isoformat()}

        if entity == "calendar.holidays":
            return [{"summary": "Holiday", "start": day(2), "end": day(3)}]
        return [
            {"summary": "Trip", "start": day(3), "end": day(9)},
            {"summary": "House cleaning", "start": at(0, 8, 30), "end": at(0, 9, 30)},
            {"summary": "Band concert, call time 5:20", "start": at(0, 17), "end": at(0, 19)},
            {"summary": "Dentist", "start": at(1, 13, 25), "end": at(1, 14, 25)},
            {"summary": "No school", "start": day(1), "end": day(2)},
        ]

    async def forecast(self, entity: str) -> list:
        now = datetime.now().astimezone().replace(hour=12)
        rows = [("partlycloudy", 0, 45, 32), ("rainy", 72, 55, 39), ("pouring", 95, 56, 32), ("snowy", 49, 32, 21),
                ("cloudy", 20, 30, 18), ("sunny", 0, 34, 15), ("fog", 10, 38, 25)]
        return [{"datetime": (now + timedelta(days=i)).isoformat(), "condition": c, "precipitation_probability": r,
                 "temperature": hi, "templow": lo} for i, (c, r, hi, lo) in enumerate(rows)]

    async def history(self, entity: str, hours: int) -> list:
        now = datetime.now().timestamp() * 1000
        return [(now - m * 600000, str(round(42 + 9 * math.sin(m / 23) + 2 * math.sin(m / 5), 1)))
                for m in range(hours * 6, 0, -1)]

    @asynccontextmanager
    async def live(self, entity: str, offer: str):
        raise RuntimeError("the sample home has no live video")
        yield

    async def camera(self, entity: str) -> tuple[bytes, str]:
        """A test picture with a bar that moves, so new pictures can be told apart."""
        w, h, bar = 320, 180, datetime.now().second * 5
        row = b"\0" + b"".join(b"\xf0\xb0\x40" if bar <= x < bar + 14 else bytes((40, 70, 60 + x // 4)) for x in range(w))

        def chunk(kind, body):
            return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

        return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(row * h)) + chunk(b"IEND", b"")), "image/png"

    async def call(self, service: str, entity: str) -> None:
        name, now = service.split(".")[1], self.states[entity]["state"]
        new = {"turn_on": "on", "turn_off": "off", "lock": "locked", "unlock": "unlocked", "open_cover": "open",
               "close_cover": "closed", "toggle": {"on": "off", "off": "on", "open": "closed", "closed": "open"}.get(now)}.get(name)
        if new and not entity.startswith(("scene.", "script.")):
            self.set_state(entity, new)
