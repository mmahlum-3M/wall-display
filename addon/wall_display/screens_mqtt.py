"""Shows each linked screen in Home Assistant as a device with controls, through MQTT discovery."""
from __future__ import annotations

import asyncio
import json
import logging
import os

import aiohttp
import aiomqtt

from screens_facts import FACTS, PROBLEMS, TRANSITIONS

log = logging.getLogger("mqtt")
BASE = "wall_display"
STATUS = f"{BASE}/status"
NOTHING = "Nothing"  # the choice for "show no display"
LINK = "https://github.com/mmahlum-3M/wall-display"


async def supervisor_broker() -> dict | None:
    """The MQTT login that Home Assistant gives to add-ons, or None when there is no broker."""
    headers = {"Authorization": f"Bearer {os.environ.get('SUPERVISOR_TOKEN', '')}"}
    async with aiohttp.ClientSession(headers=headers) as http:
        async with http.get("http://supervisor/services/mqtt", timeout=aiohttp.ClientTimeout(total=15)) as r:
            return (await r.json()).get("data") if r.status == 200 else None


class Screens:
    def __init__(self, app, version: str, find_broker=supervisor_broker):
        self.app, self.version, self.find_broker = app, version, find_broker
        self.connected = False
        self.wake = asyncio.Event()
        self.sent: dict[str, str] = {}

    def wanted(self) -> dict[str, str]:
        """Every topic and its value, for how things are now."""
        out = {}
        names = [d["name"] for d in self.app.store.displays.values()]
        for uid, unit in self.app.store.units.items():
            top, info = f"{BASE}/{uid}", self.app.info.get(uid, {})
            device = {"identifiers": [f"{BASE}_{uid}"], "name": unit["name"], "manufacturer": "Wall Display",
                      "model": "Linked screen"}
            if info.get("version"):
                device["sw_version"] = info["version"]

            def entity(kind, key, name, state, *, live=False, command=False, **extra):
                available = [{"topic": STATUS}] + ([{"topic": f"{top}/online"}] if live else [])
                config = {"name": name, "unique_id": f"{BASE}_{uid}_{key}", "device": device,
                          "origin": {"name": "Wall Display", "sw_version": self.version, "support_url": LINK},
                          "availability": available, "availability_mode": "all", **extra}
                if command:
                    config["command_topic"] = f"{top}/{key}/set"
                if state is not None:
                    config["state_topic"] = f"{top}/{key}"
                    out[f"{top}/{key}"] = str(state)
                out[f"homeassistant/{kind}/{BASE}_{uid}/{key}/config"] = json.dumps(config, sort_keys=True)

            online = uid in self.app.sockets
            out[f"{top}/online"] = "online" if online else "offline"
            shown = self.app.store.displays.get(unit["display"] or "")
            entity("select", "display", "Display", shown["name"] if shown else NOTHING, command=True,
                   options=[NOTHING, *names], icon="mdi:monitor-dashboard")
            entity("switch", "screen", "Screen", "ON" if unit.get("on", True) else "OFF", command=True, icon="mdi:monitor")
            entity("number", "brightness", "Brightness", unit.get("brightness", 100), command=True, min=5, max=100,
                   step=1, unit_of_measurement="%", icon="mdi:brightness-6")
            entity("select", "transition", "Transition", TRANSITIONS[unit.get("transition", "")], command=True,
                   options=list(TRANSITIONS.values()), icon="mdi:transition", entity_category="config")
            entity("number", "transition_time", "Transition time", unit.get("seconds", 0), command=True, min=0, max=10,
                   step=0.1, mode="box", unit_of_measurement="s", icon="mdi:timer-outline", entity_category="config")
            entity("binary_sensor", "connected", "Connected", "ON" if online else "OFF",
                   device_class="connectivity", entity_category="diagnostic")
            if info.get("touched"):
                entity("sensor", "touched", "Last touched", info["touched"], device_class="timestamp")
            if info.get("can_restart"):
                entity("button", "restart", "Restart player", None, live=True, command=True,
                       device_class="restart", entity_category="config")
            for key, (name, extra) in FACTS.items():
                if key in info:
                    entity("sensor", key, name, info[key], live=True, entity_category="diagnostic", **extra)
            for key, (name, extra) in PROBLEMS.items():
                if info.get(key) in ("ON", "OFF"):
                    entity("binary_sensor", key, name, info[key], live=True, entity_category="diagnostic", **extra)
        return out

    async def sync(self, client: aiomqtt.Client) -> None:
        """Send what changed. Topics that are no longer wanted are cleared, which removes them."""
        while True:
            self.wake.clear()
            now = self.wanted()
            for topic in [t for t in self.sent if t not in now]:
                await client.publish(topic, None, retain=True)
                del self.sent[topic]
            # Values before the entities that show them, so nothing starts out as unknown.
            for topic in sorted(now, key=lambda t: t.startswith("homeassistant/")):
                if self.sent.get(topic) != now[topic]:
                    await client.publish(topic, now[topic], retain=True)
                    self.sent[topic] = now[topic]
            await self.wake.wait()
            await asyncio.sleep(0.05)

    async def listen(self, client: aiomqtt.Client) -> None:
        async for m in client.messages:
            parts = str(m.topic).split("/")
            if m.retain or len(parts) != 4 or parts[1] not in self.app.store.units:
                continue  # an old retained command must not act again after a restart
            try:
                self.command(parts[1], parts[2], m.payload.decode())
            except (ValueError, UnicodeDecodeError) as err:
                log.warning("Ignored %s: %s", m.topic, err)
            self.wake.set()

    def command(self, uid: str, what: str, value: str) -> None:
        app = self.app
        if what == "display":
            did = None if value == NOTHING else app.match(app.store.displays, value)
            if value != NOTHING and not did:
                raise ValueError(f'no display named "{value}"')
            app.store.units[uid]["display"] = did
            app.store.save()
            app.spawn(app.show(uid))
        elif what == "screen" and value in ("ON", "OFF"):
            app.set_screen(uid, on=value == "ON")
        elif what == "brightness":
            app.set_screen(uid, brightness=round(float(value)))
        elif what == "transition":
            kind = next((k for k, name in TRANSITIONS.items() if name == value), None)
            if kind is None:
                raise ValueError(f'no transition named "{value}"')
            app.set_transition(uid, kind=kind)
        elif what == "transition_time":
            app.set_transition(uid, seconds=float(value))
        elif what == "restart":
            app.spawn(app.send(uid, {"type": "restart"}))
        else:
            raise ValueError("not understood")

    async def run(self) -> None:
        told = False
        while True:
            try:
                broker = await self.find_broker()
                if not broker:
                    if not told:
                        log.info("No MQTT broker, so screens are not shown as devices in Home Assistant")
                        told = True
                    await asyncio.sleep(60)
                    continue
                async with aiomqtt.Client(
                        broker["host"], int(broker["port"]), username=broker.get("username") or None,
                        password=broker.get("password") or None, identifier=BASE,
                        tls_params=aiomqtt.TLSParameters() if broker.get("ssl") else None,
                        will=aiomqtt.Will(STATUS, "offline", retain=True)) as client:
                    self.connected = True
                    log.info("Connected to MQTT")
                    # Send everything again, but remember old topics so removed screens are cleared.
                    self.sent = dict.fromkeys(self.sent, "")
                    await client.subscribe(f"{BASE}/+/+/set")
                    await client.publish(STATUS, "online", retain=True)
                    async with asyncio.TaskGroup() as group:
                        group.create_task(self.sync(client))
                        group.create_task(self.listen(client))
            except* (aiomqtt.MqttError, aiohttp.ClientError, OSError, asyncio.TimeoutError, KeyError, ValueError) as err:
                log.warning("MQTT: %s", err.exceptions[0])
            self.connected = False
            await asyncio.sleep(10)
