"""Runs the Home Assistant device support against a real MQTT broker (pip install amqtt)."""
import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path

import aiomqtt
from amqtt.broker import Broker

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wall_display"))
import server  # noqa: E402
from screens_mqtt import Screens  # noqa: E402

PORT, UID = 18883, "0123456789abcdef"


async def check():
    t = unittest.TestCase()
    broker = Broker({"listeners": {"default": {"type": "tcp", "bind": f"127.0.0.1:{PORT}"}},
                     "plugins": {"amqtt.plugins.authentication.AnonymousAuthPlugin": {"allow_anonymous": True}}})
    await broker.start()
    app = server.App(Path(tempfile.mkdtemp()), Path(tempfile.mkdtemp()), True, True)
    app.store.displays = {"day00001": {"name": "Day", "widgets": []}, "night001": {"name": "Late night", "widgets": []}}
    app.store.units = {UID: {"name": "Kitchen", "token": "x", "display": None}}
    sent = []

    async def send(uid, message):
        sent.append(message)
    app.send = send

    async def find():
        return {"host": "127.0.0.1", "port": PORT}
    app.devices = Screens(app, "test", find)
    seen = {}

    async def until(check, what):
        for _ in range(150):
            if check():
                return
            await asyncio.sleep(0.03)
        t.fail(what)

    async with aiomqtt.Client("127.0.0.1", PORT) as ha:
        await ha.subscribe("#")

        async def watch():
            async for m in ha.messages:
                seen[str(m.topic)] = m.payload.decode()
        watching = asyncio.create_task(watch())
        await ha.publish(f"wall_display/{UID}/screen/set", "OFF", retain=True)  # an old command
        run = asyncio.create_task(app.devices.run())
        top = f"wall_display/{UID}"
        conf = lambda kind, key: json.loads(seen.get(f"homeassistant/{kind}/wall_display_{UID}/{key}/config") or "{}")
        await until(lambda: conf("select", "display") and conf("binary_sensor", "connected"), "announced")
        t.assertEqual(conf("select", "display")["options"], ["Nothing", "Day", "Late night"])
        t.assertEqual(seen[f"{top}/display"], "Nothing")
        t.assertEqual(seen["wall_display/status"], "online")
        await asyncio.sleep(0.2)
        t.assertEqual(seen[f"{top}/screen"], "ON", "a retained command is not obeyed")

        await ha.publish(f"{top}/display/set", "Late night")
        await until(lambda: seen[f"{top}/display"] == "Late night", "display chosen")
        t.assertEqual(sent[-1]["display"]["name"], "Late night")
        await ha.publish(f"{top}/screen/set", "OFF")
        await until(lambda: seen[f"{top}/screen"] == "OFF", "turned off")
        t.assertEqual(sent[-1], {"type": "screen", "on": False, "brightness": 100})
        await ha.publish(f"{top}/brightness/set", "40")
        await until(lambda: seen[f"{top}/brightness"] == "40", "dimmed")
        t.assertEqual((seen[f"{top}/transition"], seen[f"{top}/transition_time"]), ("Set by the display", "0"))
        await ha.publish(f"{top}/transition/set", "Slide in from below")
        await ha.publish(f"{top}/transition_time/set", "2.5")
        await ha.publish(f"{top}/display/set", "Day")  # right after, as a script would
        await until(lambda: seen[f"{top}/display"] == "Day" and seen[f"{top}/transition_time"] == "2.5", "transition set")
        t.assertEqual(seen[f"{top}/transition"], "Slide in from below")
        shown = [m["display"] for m in sent if m["type"] == "show"][-1]
        t.assertEqual((shown["name"], shown["transition"], shown["seconds"]), ("Day", "up", 2.5))
        t.assertNotIn("transition", app.store.displays["day00001"], "the display itself is unchanged")
        for bad in (("transition", "Explode"), ("transition_time", "soon"), ("display", "No such"), ("brightness", "loud"), ("screen", "maybe"), ("other", "1")):
            await ha.publish(f"{top}/{bad[0]}/set", bad[1])

        app.heard(UID, {"type": "wake"})
        await until(lambda: seen[f"{top}/screen"] == "ON", "woken by touch")
        app.heard(UID, {"type": "touch"})
        app.heard(UID, {"type": "info", "info": {"cpu_temperature": 51.5, "version": "9", "secret": "no", "ip_address": "x" * 500}})
        await until(lambda: conf("sensor", "cpu_temperature") and conf("sensor", "touched"), "reports")
        t.assertEqual(seen[f"{top}/cpu_temperature"], "51.5")
        t.assertFalse(conf("sensor", "ip_address") or "secret" in str(seen))
        t.assertFalse(conf("button", "restart"), "only when the player can restart itself")

        t.assertFalse(conf("binary_sensor", "power_low"), "only from a screen that knows")
        app.heard(UID, {"type": "info", "info": {"power_low": "ON", "power_dipped": "maybe"}})
        await until(lambda: conf("binary_sensor", "power_low"), "power problem")
        t.assertEqual((seen[f"{top}/power_low"], conf("binary_sensor", "power_low")["device_class"]), ("ON", "problem"))
        t.assertFalse(conf("binary_sensor", "power_dipped"), "only on or off")

        app.show_event({"display": "Day"})
        await until(lambda: seen[f"{top}/display"] == "Day", "follows scripts")
        app.store.units[UID]["name"] = "Hall"
        app.store.displays["new00001"] = {"name": "New", "widgets": []}
        app.store.save()
        await until(lambda: "New" in conf("select", "display")["options"], "new display offered")
        await until(lambda: conf("switch", "screen")["device"]["name"] == "Hall", "renamed")
        del app.store.units[UID]
        app.store.save()
        await until(lambda: not any(v for k, v in seen.items() if k.startswith("homeassistant/")), "unlinked screen removed")
        run.cancel()
        watching.cancel()
    await broker.shutdown()
    print("mqtt ok")


if __name__ == "__main__":
    asyncio.run(asyncio.wait_for(check(), 40), loop_factory=asyncio.SelectorEventLoop)
