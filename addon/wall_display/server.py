"""Wall Display add-on.

Port 8099: the builder, reachable only through Home Assistant's sidebar (ingress).
Port 8100: linked display units. Each has its own key and must be approved in the builder.
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import hmac
import json
import logging
import math
import os
import re
import secrets
from datetime import datetime, timedelta
from pathlib import Path

from aiohttp import WSMsgType, web

from ha import HomeAssistant, SampleHome
from popups import Popups, check_popup
from screens_facts import FACTS, PROBLEMS, TRANSITIONS
from video import NoVideo, Pictures, Videos

log = logging.getLogger("wall_display")
STATIC = Path(__file__).resolve().parent / "static"
PLAYER = STATIC.parent / "player.py"  # the program on each Raspberry Pi, which updates itself from here
INGRESS_PROXY = "172.30.32.2"
PHOTO_TYPES = {".jpg", ".jpeg", ".png", ".webp"}
REFRESH_SECONDS = 300
MAX_PENDING = 20


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Store:
    """Displays and approved units, kept in one JSON file."""

    def __init__(self, path: Path):
        self.path = path
        self.displays: dict[str, dict] = {}
        self.units: dict[str, dict] = {}
        self.popups: dict[str, dict] = {}
        self.changed = lambda: None
        if path.exists():
            saved = json.loads(path.read_text("utf-8"))
            self.displays, self.units = saved["displays"], saved["units"]
            self.popups = saved.get("popups", {})

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")  # replace in one step, so a power cut cannot leave half a file
        tmp.write_text(json.dumps({"displays": self.displays, "units": self.units, "popups": self.popups}, indent=1), "utf-8")
        tmp.replace(self.path)
        self.changed()


class App:
    def __init__(self, data_dir: Path, media: Path, local: bool, sample: bool):
        self.local, self.sample = local, sample
        self.media = media.resolve()
        self.store = Store(data_dir / "wall_display.json")
        self.ha = (SampleHome if sample else HomeAssistant)(self.state_changed, self.show_event)
        self.sockets: dict[str, web.WebSocketResponse] = {}
        self.pending: dict[str, dict] = {}
        self.forecasts: dict[str, list] = {}
        self.calendars: dict[str, list] = {}
        self.histories: dict[str, list] = {}
        self.fetched: dict[str, float] = {}
        self.changed: set[str | None] = set()
        self.wake = asyncio.Event()
        self.last_trigger: dict | None = None
        self.info: dict[str, dict] = {}  # what each screen reports about itself
        self.popups = Popups(self)
        self.videos = Videos(self.ha)
        self.devices = None  # MQTT, when running in Home Assistant
        self.store.changed = self.changed_units

    # ---- Data for a display
    @staticmethod
    def needs(display: dict) -> dict[str, set[str]]:
        need = {"states": {"sun.sun"}, "forecasts": set(), "calendars": set(), "photos": set(),
                "history": set(), "cameras": set()}
        for w in display.get("widgets", []):
            ids = {e.get(k) for e in w.get("entities", []) for k in ("entity", "lock")} | {w.get("entity")}
            need["states"] |= {r["entity"] for r in w.get("rules", []) if r.get("entity")}
            if w.get("type") == "weather" and w.get("sensor"):
                need["states"].add(w["sensor"])
            ids.discard(None)
            ids.discard("")
            kind = {"calendar": "calendars", "forecast": "forecasts", "camera": "cameras"}.get(w.get("type"), "states")
            need[kind] |= ids
            if w.get("type") == "graph" and w.get("entity"):
                need["history"].add(f"{w['entity']}|{max(1, min(168, int(w.get('hours') or 24)))}")
            if w.get("type") == "photos":
                need["photos"].add(w.get("folder", ""))
        return need

    def states_for(self, display: dict) -> dict:
        return {e: {"state": s["state"], "attributes": s["attributes"]}
                for e in self.needs(display)["states"] if (s := self.ha.states.get(e))}

    async def data_for(self, display: dict) -> dict:
        need = self.needs(display)
        await asyncio.gather(*(self.fetch("forecasts", e) for e in need["forecasts"]),
                             *(self.fetch("calendars", e) for e in need["calendars"]),
                             *(self.fetch("history", e) for e in need["history"]))
        photos = {f: await asyncio.to_thread(self.photos, f) for f in need["photos"]}
        return {"states": self.states_for(display), "photos": photos,
                "forecasts": {e: self.forecasts.get(e, []) for e in need["forecasts"]},
                "history": {k: self.histories.get(k, []) for k in need["history"]},
                "calendars": {e: self.calendars.get(e, []) for e in need["calendars"]}}

    async def fetch(self, kind: str, entity: str) -> None:
        now = asyncio.get_running_loop().time()
        if now - self.fetched.get(entity, -1e9) < REFRESH_SECONDS - 10 or entity.split("|")[0] not in self.ha.states:
            return
        self.fetched[entity] = now
        try:
            if kind == "forecasts":
                self.forecasts[entity] = await self.ha.forecast(entity)
            elif kind == "history":
                name, hours = entity.split("|")
                self.histories[entity] = thin(await self.ha.history(name, int(hours)))
            else:
                start = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
                self.calendars[entity] = await self.ha.calendar(
                    entity, start - timedelta(days=7), start + timedelta(days=43))
        except Exception as err:  # keep the previous data and try again in 30 s
            self.fetched[entity] = now - REFRESH_SECONDS + 40
            log.warning("Could not get %s: %s", entity, err)

    def folder(self, name: str) -> Path | None:
        path = (self.media / name).resolve()
        return path if path.is_relative_to(self.media) else None

    def photos(self, name: str) -> list[str]:
        folder = self.folder(name)
        if not folder or not folder.is_dir():
            return []
        return sorted(f.relative_to(self.media).as_posix() for f in folder.iterdir()
                      if f.suffix.lower() in PHOTO_TYPES and not f.name.startswith("."))

    def folders(self) -> list[str]:
        if not self.media.is_dir():
            return []
        return [""] + sorted(d.relative_to(self.media).as_posix() for d in self.media.rglob("*")
                             if d.is_dir() and "/." not in "/" + d.relative_to(self.media).as_posix())

    # ---- Units
    def changed_units(self) -> None:
        if self.devices:
            self.devices.wake.set()

    def set_screen(self, uid: str, on: bool | None = None, brightness: int | None = None) -> None:
        unit = self.store.units[uid]
        if on is not None:
            unit["on"] = on
        if brightness is not None:
            unit["brightness"] = max(5, min(100, brightness))
        self.store.save()
        self.popups.wake.set()  # none on a screen that is off
        self.spawn(self.send(uid, {"type": "screen", **self.screen(unit)}))

    def set_transition(self, uid: str, kind: str | None = None, seconds: float | None = None) -> None:
        """How this screen changes display from now on. "" and 0 leave it to the display that comes in."""
        unit = self.store.units[uid]
        if kind is not None:
            unit["transition"] = kind
        if seconds is not None:
            unit["seconds"] = round(max(0.1, min(10, seconds)), 1) if seconds > 0 else 0
        self.store.save()

    @staticmethod
    def screen(unit: dict) -> dict:
        return {"on": unit.get("on", True), "brightness": unit.get("brightness", 100)}

    def heard(self, uid: str, m: dict) -> None:
        """A message from a linked screen."""
        info = self.info.setdefault(uid, {})
        if m.get("type") == "tap":
            self.spawn(self.tap(uid, m))
        elif m.get("type") == "touch":
            info["touched"] = datetime.now().astimezone().isoformat(timespec="seconds")
        elif m.get("type") == "wake":
            self.set_screen(uid, on=True)
        elif m.get("type") == "info" and isinstance(m.get("info"), dict):
            for key in ("version", "can_restart", *FACTS, *PROBLEMS):
                value = m["info"].get(key)
                if isinstance(value, (int, float)) or isinstance(value, str) and len(value) < 100:
                    info[key] = value
        self.changed_units()

    async def send(self, uid: str, message: dict) -> None:
        ws = self.sockets.get(uid)
        if ws and not ws.closed:
            try:
                await asyncio.wait_for(ws.send_json(message), 10)
            except (ConnectionError, RuntimeError, asyncio.TimeoutError):
                await ws.close()

    async def show(self, uid: str) -> None:
        """Send a unit its display with everything it needs."""
        unit = self.store.units[uid]
        display = self.store.displays.get(unit["display"] or "")
        own = {k: unit[k] for k in ("transition", "seconds") if unit.get(k)}
        await self.send(uid, {"type": "show", "display": display and {**display, **own, "id": unit["display"]}, "assets": assets(), "player": hashlib.sha256(PLAYER.read_bytes()).hexdigest(), "screen": self.screen(unit),
                              "data": self.with_popup(uid, await self.data_for(display)) if display else {}})

    def with_popup(self, uid: str, data: dict) -> dict:
        self.popups.sent[uid] = extra = self.popups.for_unit(uid)
        return {**data, "states": {**data["states"], **extra}}

    async def send_states(self, uid: str) -> None:
        unit = self.store.units.get(uid)
        display = unit and self.store.displays.get(unit["display"] or "")
        if display:
            await self.send(uid, {"type": "states", **self.with_popup(uid, {"states": self.states_for(display)})})

    async def show_display(self, did: str) -> None:
        await asyncio.gather(*(self.show(u) for u, unit in list(self.store.units.items()) if unit["display"] == did))

    def state_changed(self, entity: str | None) -> None:
        self.popups.state_changed(entity)
        self.changed.add(entity)
        self.wake.set()

    async def push_states(self) -> None:
        while True:
            await self.wake.wait()
            await asyncio.sleep(0.2)  # let bursts of changes collect
            self.wake.clear()
            changed, self.changed = self.changed, set()
            for uid in list(self.sockets):
                unit = self.store.units.get(uid)
                display = unit and self.store.displays.get(unit["display"] or "")
                if not display:
                    continue
                if None in changed:
                    await self.show(uid)
                elif changed & self.needs(display)["states"]:
                    await self.send_states(uid)

    async def refresh(self) -> None:
        while True:
            await asyncio.sleep(30)
            for uid in list(self.sockets):
                unit = self.store.units.get(uid)
                display = unit and self.store.displays.get(unit["display"] or "")
                if display:
                    try:
                        await self.send(uid, {"type": "data", "data": self.with_popup(uid, await self.data_for(display))})
                    except Exception:
                        log.exception("Refresh failed")

    @staticmethod
    def match(items: dict[str, dict], wanted: str) -> str | None:
        if wanted in items:
            return wanted
        return next((i for i, v in items.items() if v["name"].strip().lower() == wanted.strip().lower()), None)

    def show_event(self, data: dict) -> None:
        """A script fired wall_display_show with display: and, optionally, unit:."""
        did = self.match(self.store.displays, str(data.get("display", "")))
        wanted = data.get("unit")
        uid = self.match(self.store.units, str(wanted)) if wanted else None
        problem = (f"No display named \"{data.get('display', '')}\"" if not did else
                   f'No unit named "{wanted}"' if wanted and not uid else
                   "No units are linked yet" if not self.store.units else None)
        self.last_trigger = {"time": datetime.now().strftime("%H:%M:%S"), "ok": not problem,
                             "text": problem or f"Showed {self.store.displays[did]['name']}"}
        if problem:
            log.warning("wall_display_show: %s", problem)
            return
        targets = [uid] if uid else list(self.store.units)
        for u in targets:
            self.store.units[u]["display"] = did
        self.store.save()
        for u in targets:
            self.spawn(self.show(u))

    async def tap(self, uid: str, wanted: dict) -> None:
        """Carry out a button. A screen can only do what a button on its current display does."""
        if wanted.get("action") == "popup":
            self.popups.close(uid)
            return
        display = self.store.displays.get(self.store.units[uid]["display"] or "") if uid in self.store.units else None
        action, entity, target = (str(wanted.get(k, "")) for k in ("action", "entity", "target"))
        if not display or not any(
                w.get("type") == "button" and w.get("action", "toggle") == action and w.get("entity", "") == entity
                and w.get("target", "") == target for w in display["widgets"]):
            return
        if action == "display":
            did = self.match(self.store.displays, target)
            if not did:
                await self.send(uid, {"type": "note", "text": f'No display named "{target}"'})
                return
            self.store.units[uid]["display"] = did
            self.store.save()
            await self.show(uid)
            return
        domain = entity.split(".")[0]
        service = {"toggle": "homeassistant.toggle", "on": "homeassistant.turn_on", "off": "homeassistant.turn_off",
                   "lock": "lock.lock", "unlock": "lock.unlock", "open": "cover.open_cover", "close": "cover.close_cover",
                   "run": {"button": "button.press", "input_button": "input_button.press",
                           "automation": "automation.trigger"}.get(domain, f"{domain}.turn_on")}.get(action)
        try:
            if not service or entity not in self.ha.states:
                raise ValueError("not found in Home Assistant")
            await self.ha.call(service, entity)
        except Exception as err:
            log.warning("Button %s %s: %s", action, entity, err)
            await self.send(uid, {"type": "note", "text": f"That did not work: {entity}"})

    tasks: set[asyncio.Task] = set()

    def spawn(self, coro) -> None:
        task = asyncio.create_task(coro)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)


def thin(rows: list, buckets: int = 200) -> list:
    """Reduce history to the high and low of each time slice, so spikes survive. None marks a gap."""
    points = []
    for at, state in rows:
        try:
            value = float(state)
            points.append((at, value if math.isfinite(value) else None))
        except ValueError:
            points.append((at, None))
    if len(points) <= buckets * 2:
        return points
    first, width = points[0][0], (points[-1][0] - points[0][0]) / buckets or 1
    groups: dict[int, list] = {}
    for p in points:
        groups.setdefault(int((p[0] - first) / width), []).append(p)
    out = []
    for group in groups.values():
        numbers = [p for p in group if p[1] is not None]
        keep = {min(numbers, key=lambda p: p[1]), max(numbers, key=lambda p: p[1])} if numbers else set()
        gap = next((p for p in group if p[1] is None), None)
        out += sorted(keep | ({gap} if gap else set()), key=lambda p: p[0])
    return out


def fonts() -> list[str]:
    return [f.name for f in sorted((STATIC / "fonts").glob("*.[to]tf"))]


def assets() -> dict[str, str]:
    """Files the player needs, with a hash so it only downloads changes."""
    files = [STATIC / "render.js", *sorted((STATIC / "fonts").glob("*.[to]tf"))]
    return {f.relative_to(STATIC).as_posix(): hashlib.sha256(f.read_bytes()).hexdigest() for f in files}


# ---- Builder (port 8099)
APP: web.AppKey[App] = web.AppKey("app", App)
routes = web.RouteTableDef()


@web.middleware
async def only_ingress(request: web.Request, handler):
    if request.app[APP].local:
        # Only this computer can connect; also refuse other web sites open in its browser.
        origin = request.headers.get("Origin")
        if request.url.host not in ("127.0.0.1", "localhost") or (origin and origin != str(request.url.origin())):
            raise web.HTTPForbidden(text="Not allowed from here.")
    elif request.remote != INGRESS_PROXY:
        raise web.HTTPForbidden(text="Open Wall Display from the Home Assistant sidebar.")
    response = await handler(request)
    if not response.prepared:
        response.headers.setdefault("Cache-Control", "no-cache")
    return response


@routes.get("/")
async def index(_request):
    return web.FileResponse(STATIC / "index.html")


@routes.get("/remote")
async def remote(_request):
    """The page for a phone. The builder opens it by itself on a small screen."""
    return web.FileResponse(STATIC / "remote.html")


@routes.get("/api/remote")
async def remote_choices(_request):
    return web.json_response({"fonts": fonts(), "transitions": list(TRANSITIONS.items())})


@routes.get("/api/state")
async def state(request):
    a = request.app[APP]
    units = [{"id": u, "name": v["name"], "display": v["display"], "online": u in a.sockets, **a.screen(v),
              "transition": v.get("transition", ""), "seconds": v.get("seconds", 0)}
             for u, v in a.store.units.items()]
    pending = [{"id": u, "code": v["code"]} for u, v in a.pending.items() if u in a.sockets]
    return web.json_response({"displays": a.store.displays, "units": units, "pending": pending, "popups": a.store.popups,
                              "connected": a.ha.connected, "trigger": a.last_trigger,
                              "devices": a.devices.connected if a.devices else None})


@routes.get("/api/choices")
async def choices(request):
    a = request.app[APP]
    entities = sorted(({"id": e, "name": s["attributes"].get("friendly_name") or e,
                        "state": s["state"], "attributes": sorted(s["attributes"])} for e, s in a.ha.states.items()),
                      key=lambda e: e["name"].lower())
    return web.json_response({"entities": entities, "folders": await asyncio.to_thread(a.folders),
                              "fonts": fonts()})


@routes.post("/api/data")
async def data(request):
    return web.json_response(await request.app[APP].data_for(await request.json()))


def check_display(d) -> dict:
    ok = (isinstance(d, dict) and isinstance(d.get("name"), str) and d["name"].strip()
          and all(isinstance(d.get(k), int) and 100 <= d[k] <= 8000 for k in ("width", "height"))
          and isinstance(d.get("widgets"), list)
          and isinstance(d.get("transition", ""), str) and isinstance(d.get("seconds", 1), (int, float))
          and all(isinstance(w, dict) and isinstance(w.get("type"), str)
                  and all(isinstance(w.get(k), (int, float)) for k in "xywh") for w in d["widgets"]))
    if not ok:
        raise web.HTTPBadRequest(text="That display is not valid.")
    return d


@routes.put("/api/displays/{id}")
async def save_display(request):
    a, did = request.app[APP], request.match_info["id"]
    if not re.fullmatch(r"[a-z0-9]{4,32}", did):
        raise web.HTTPBadRequest(text="Bad id")
    display = check_display(await request.json())
    same = a.match(a.store.displays, display["name"])
    if same and same != did:
        raise web.HTTPConflict(text="Another display already has that name.")
    a.store.displays[did] = display
    a.store.save()
    a.spawn(a.show_display(did))
    return web.json_response({})


@routes.delete("/api/displays/{id}")
async def delete_display(request):
    a, did = request.app[APP], request.match_info["id"]
    a.store.displays.pop(did, None)
    hit = [u for u, v in a.store.units.items() if v["display"] == did]
    for u in hit:
        a.store.units[u]["display"] = None
    a.store.save()
    for u in hit:
        a.spawn(a.show(u))
    return web.json_response({})


@routes.post("/api/units/{id}")
async def update_unit(request):
    """Approve a waiting unit, rename it, or choose its display."""
    a, uid, body = request.app[APP], request.match_info["id"], await request.json()
    if uid not in a.store.units and uid not in a.pending:
        raise web.HTTPNotFound(text="That unit is no longer waiting.")
    name = str(body.get("name", "")).strip()[:60]
    if "name" in body:
        same = a.match(a.store.units, name)
        if not name or (same and same != uid):
            raise web.HTTPConflict(text="Give the unit a name no other unit has.")
    if "display" in body and body["display"] is not None and body["display"] not in a.store.displays:
        raise web.HTTPBadRequest(text="No such display.")
    if uid in a.pending:
        if not name:
            raise web.HTTPBadRequest(text="Name the unit.")
        a.store.units[uid] = {"name": name, "token": a.pending.pop(uid)["token"], "display": None}
    unit = a.store.units[uid]
    unit["name"] = name or unit["name"]
    if "display" in body:
        unit["display"] = body["display"]
    if isinstance(body.get("on"), bool) or isinstance(body.get("brightness"), int):
        a.set_screen(uid, body.get("on"), body.get("brightness"))
        return web.json_response({})
    kind, seconds = body.get("transition"), body.get("seconds")
    if kind is not None or seconds is not None:
        if kind not in (None, *TRANSITIONS) or not isinstance(seconds, (int, float, type(None))):
            raise web.HTTPBadRequest(text="No such transition.")
        a.set_transition(uid, kind, seconds)
        return web.json_response({})
    a.store.save()
    a.spawn(a.show(uid))
    return web.json_response({})


@routes.delete("/api/units/{id}")
async def delete_unit(request):
    a, uid = request.app[APP], request.match_info["id"]
    a.store.units.pop(uid, None)
    a.pending.pop(uid, None)
    a.info.pop(uid, None)
    a.store.save()
    if uid in a.sockets:
        await a.sockets[uid].close()  # it reconnects and waits for approval again
    return web.json_response({})


@routes.put("/api/popups/{id}")
async def save_popup(request):
    a, pid = request.app[APP], request.match_info["id"]
    if not re.fullmatch(r"[a-z0-9]{4,32}", pid):
        raise web.HTTPBadRequest(text="Bad id")
    try:
        a.store.popups[pid] = check_popup(await request.json(), a.store.units)
    except ValueError as err:
        raise web.HTTPBadRequest(text=str(err)) from err
    a.store.save()
    a.popups.settings_changed()
    return web.json_response({})


@routes.delete("/api/popups/{id}")
async def delete_popup(request):
    a, pid = request.app[APP], request.match_info["id"]
    a.store.popups.pop(pid, None)
    a.store.save()
    a.popups.forget(pid)
    return web.json_response({})


@routes.post("/api/popups/{id}/test")
async def test_popup(request):
    a, pid = request.app[APP], request.match_info["id"]
    if pid not in a.store.popups:
        raise web.HTTPNotFound(text="That pop-up is gone.")
    uid = (await request.json()).get("unit") if request.can_read_body else None  # without one: every screen it is for
    if uid is not None:
        if uid not in a.store.units:
            raise web.HTTPNotFound(text="That screen is gone.")
        if a.store.popups[pid]["units"] is not None and uid not in a.store.popups[pid]["units"]:
            raise web.HTTPBadRequest(text="That pop-up is not for this screen.")
    a.popups.test(pid, uid)
    return web.json_response({"screens": [a.store.units[u]["name"] for u in a.sockets if u in a.store.units
                                          and a.store.units[u]["display"] and a.popups.camera_for(u)]})


async def send_photo(a: App, name: str):
    path = a.folder(name)
    if not path or path.suffix.lower() not in PHOTO_TYPES or not path.is_file():
        raise web.HTTPNotFound()
    return web.FileResponse(path, headers={"Cache-Control": "private, max-age=3600"})


@routes.get("/photo/{name:.+}")
async def photo(request):
    return await send_photo(request.app[APP], request.match_info["name"])


async def send_camera(a: App, entity: str):
    if not entity.startswith("camera.") or entity not in a.ha.states:
        raise web.HTTPNotFound()
    try:
        body, kind = await a.ha.camera(entity)
    except Exception as err:
        log.warning("Camera %s: %s", entity, err)
        raise web.HTTPBadGateway() from err
    if not kind.startswith("image/"):
        raise web.HTTPBadGateway()
    return web.Response(body=body, content_type=kind, headers={"Cache-Control": "no-store"})


@routes.get("/camera/{entity}")
async def camera(request):
    return await send_camera(request.app[APP], request.match_info["entity"])


@routes.post("/dev/{what}")
async def dev_action(request):
    """Development only: stand in for Home Assistant."""
    a = request.app[APP]
    if not a.sample:
        raise web.HTTPNotFound()
    body = await request.json()
    if request.match_info["what"] == "event":
        a.show_event(body)
    else:
        a.ha.set_state(body["entity"], body["state"])
    return web.json_response(a.last_trigger)


# ---- Units (port 8100)
unit_routes = web.RouteTableDef()


def unit_of(request) -> str:
    a, uid = request.app[APP], request.headers.get("X-Unit", "")
    unit = a.store.units.get(uid)
    if not unit or not hmac.compare_digest(unit["token"], digest(request.headers.get("X-Token", ""))):
        raise web.HTTPForbidden()
    return uid


@unit_routes.get("/asset/{name:.+}")
async def asset(request):
    unit_of(request)
    name = request.match_info["name"]
    if name not in assets():
        raise web.HTTPNotFound()
    return web.FileResponse(STATIC / name)


@unit_routes.get("/player.py")
async def player_program(request):
    unit_of(request)
    return web.FileResponse(PLAYER)


@unit_routes.get("/photo/{name:.+}")
async def unit_photo(request):
    unit_of(request)
    return await send_photo(request.app[APP], request.match_info["name"])


@unit_routes.get("/camera/{entity}")
async def unit_camera(request):
    a, uid = request.app[APP], unit_of(request)
    display = a.store.displays.get(a.store.units[uid]["display"] or "")
    allowed = (a.needs(display)["cameras"] if display else set()) | {a.popups.camera_for(uid)}
    if request.match_info["entity"] not in allowed:
        raise web.HTTPForbidden()
    return await send_camera(a, request.match_info["entity"])


@unit_routes.get("/video/{entity}")
async def unit_video(request):
    """Live video for the pop-up on a screen, as pictures. The screen says "next" for each one it has room for, so
    that a slow one gets fewer pictures instead of late ones."""
    a, uid, entity = request.app[APP], unit_of(request), request.match_info["entity"]
    if entity != a.popups.camera_for(uid):
        raise web.HTTPForbidden()
    try:
        w, h = (min(4096, max(16, int(request.query[k]))) for k in "wh")
    except (KeyError, ValueError):
        raise web.HTTPBadRequest() from None
    pictures, room, ws = Pictures(w, h, request.query.get("fit", ""), a.videos.levels.get(uid, 0)), asyncio.Semaphore(0), web.WebSocketResponse(heartbeat=20)

    async def send(feed, number, frame):
        try:
            while entity == a.popups.camera_for(uid):
                await room.acquire()
                number, frame = await feed.after(number)
                await ws.send_bytes(await asyncio.to_thread(pictures.make, frame))
                pictures.adapt(asyncio.get_running_loop().time(), number)
                a.videos.levels[uid] = pictures.level  # where the next pop-up starts
        except (NoVideo, ConnectionError, RuntimeError):
            pass
        except Exception:
            log.exception("Live video for a screen")
        await ws.close()  # the screen goes on with pictures

    try:
        async with a.videos.watch(entity) as feed:
            await feed.after(0)  # so that a camera without video is refused, and the screen keeps to pictures
            await ws.prepare(request)
            sending = asyncio.create_task(send(feed, 0, None))
            try:
                async for _ in ws:
                    room.release()
            finally:
                sending.cancel()
    except NoVideo as err:
        raise web.HTTPNotFound(text="No live video.") from err
    return ws


@unit_routes.get("/ws")
async def unit_socket(request):
    a = request.app[APP]
    uid, token = request.headers.get("X-Unit", ""), request.headers.get("X-Token", "")
    if not re.fullmatch(r"[0-9a-f]{16}", uid) or len(token) < 32:
        raise web.HTTPBadRequest()
    known = a.store.units.get(uid) or a.pending.get(uid)
    if known and not hmac.compare_digest(known["token"], digest(token)):
        raise web.HTTPForbidden()
    if not known:
        if len(a.pending) >= MAX_PENDING:
            raise web.HTTPTooManyRequests()
        a.pending[uid] = {"token": digest(token), "code": f"{secrets.randbelow(10**6):06d}"}
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)
    old, a.sockets[uid] = a.sockets.get(uid), ws
    if old:
        await old.close()
    try:
        a.changed_units()
        if uid in a.store.units:
            await a.show(uid)
        else:
            await a.send(uid, {"type": "pending", "code": a.pending[uid]["code"]})
        async for msg in ws:
            if msg.type == WSMsgType.ERROR:
                break
            if msg.type == WSMsgType.TEXT:
                try:
                    m = msg.json()
                    if uid in a.store.units:
                        a.heard(uid, m)
                except (ValueError, AttributeError):
                    log.warning("Unreadable message from a screen")
    finally:
        if a.sockets.get(uid) is ws:
            del a.sockets[uid]
            a.pending.pop(uid, None)
            a.changed_units()
    return ws


async def serve(a: App, port: int = 8099) -> None:
    """Run until cancelled. The builder is on port, display units on port + 1."""
    host = "127.0.0.1" if a.local else "0.0.0.0"
    runners = []
    try:
        for number, table, middlewares in ((port, routes, [only_ingress]), (port + 1, unit_routes, [])):
            site = web.Application(middlewares=middlewares, client_max_size=4 * 1024 * 1024)
            site[APP] = a
            site.add_routes(table)
            if number == port:
                site.router.add_static("/static", STATIC)
            runners.append(web.AppRunner(site, shutdown_timeout=2))
            await runners[-1].setup()
            await web.TCPSite(runners[-1], host, number).start()
        log.info("Builder on port %d, display units on port %d", port, port + 1)
        await asyncio.gather(a.ha.run(), a.push_states(), a.refresh(), a.popups.run(), *([a.devices.run()] if a.devices else []))
    finally:
        for ws in list(a.sockets.values()):
            await ws.close()
        for runner in runners:
            await runner.cleanup()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dev", action="store_true", help="sample data, this computer only")
    ap.add_argument("--data", type=Path, default=Path("/data"))
    ap.add_argument("--media", type=Path, default=Path("/media"))
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)
    if not args.dev and "SUPERVISOR_TOKEN" not in os.environ:
        ap.error("Not running as a Home Assistant add-on. Use --dev, or the emulator, on a computer.")

    async def run():
        a = App(args.data, args.media, args.dev, args.dev)
        if not args.dev:
            from screens_mqtt import Screens
            version = re.search(r'^version: "(.+)"', (STATIC.parent / "config.yaml").read_text("utf-8"), re.M)
            a.devices = Screens(a, version[1])
        await serve(a)

    try:
        asyncio.run(run())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
