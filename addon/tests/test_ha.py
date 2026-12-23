"""Runs the Home Assistant client against a small stand-in for its API."""
import asyncio
import os
import sys
import unittest
from datetime import datetime
from pathlib import Path

from aiohttp import web

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wall_display"))
import ha  # noqa: E402


class HaClient(unittest.IsolatedAsyncioTestCase):
    async def test_connect_changes_events_and_loss(self):
        os.environ["SUPERVISOR_TOKEN"] = "test"
        live = []

        async def socket(request):
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            await ws.send_json({"type": "auth_required"})
            self.assertEqual((await ws.receive_json())["access_token"], "test")
            await ws.send_json({"type": "auth_ok"})
            for _ in range(3):
                m = await ws.receive_json()
                result = [{"entity_id": "cover.g", "state": "closed", "attributes": {}}] if m["type"] == "get_states" else None
                await ws.send_json({"id": m["id"], "type": "result", "success": True, "result": result})
            live.append(ws)
            async for _ in ws:
                pass
            return ws

        async def calendar(request):
            datetime.fromisoformat(request.query["start"])  # the UTC offset must survive the URL
            return web.json_response([{"summary": "x"}])

        async def forecast(request):
            self.assertIn("return_response", request.query)
            if (await request.json())["type"] == "twice_daily":
                half = lambda at, day, temp, rain: {"datetime": at.astimezone().isoformat(), "is_daytime": day, "temperature": temp,
                                                    "precipitation_probability": rain, "condition": "rainy" if day else "cloudy"}
                return web.json_response({"service_response": {"weather.nws": {"forecast": [
                    half(datetime(2026, 12, 23, 18), False, 34, 90), half(datetime(2026, 12, 24, 6), True, 41, 70),
                    half(datetime(2026, 12, 24, 18), False, 29, 10), half(datetime(2026, 12, 25, 0), False, 28, 5),
                    half(datetime(2026, 12, 25, 6), True, 38, 0), half(datetime(2026, 12, 25, 18), False, 22, None)]}}})
            return web.json_response({"changed_states": [], "service_response": {"weather.h": {"forecast": [{"condition": "sunny"}]}}})

        app = web.Application()
        app.add_routes([web.get("/websocket", socket), web.get("/api/calendars/{e}", calendar),
                        web.post("/api/services/weather/get_forecasts", forecast)])
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        ha.CORE = f"http://127.0.0.1:{runner.addresses[0][1]}"

        changes, events = [], []
        client = ha.HomeAssistant(changes.append, events.append)
        task = asyncio.create_task(client.run())

        async def until(check):
            for _ in range(100):
                if check():
                    return
                await asyncio.sleep(0.02)
            self.fail("timed out")

        await until(lambda: client.connected and live)
        self.assertEqual(client.states["cover.g"]["state"], "closed")
        event = lambda kind, data: live[0].send_json({"type": "event", "event": {"event_type": kind, "data": data}})
        await event("state_changed", {"entity_id": "cover.g", "new_state": {"entity_id": "cover.g", "state": "open", "attributes": {}}})
        await event("wall_display_show", {"display": "Late night"})
        await until(lambda: events)
        self.assertEqual(client.states["cover.g"]["state"], "open")
        self.assertEqual(events, [{"display": "Late night"}])
        now = datetime.fromisoformat("2026-12-21T00:00:00+05:30")
        self.assertEqual(await client.calendar("calendar.x", now, now), [{"summary": "x"}])
        self.assertEqual((await client.forecast("weather.h"))[0]["condition"], "sunny")
        client.states["weather.nws"] = {"state": "rainy", "attributes": {"supported_features": 6}}
        self.assertEqual([(d["temperature"], d["templow"], d["precipitation_probability"], d["condition"]) for d in await client.forecast("weather.nws")],
                         [(None, 34, 90, "cloudy"), (41, 29, 70, "rainy"), (38, 22, 0, "rainy")])
        await live[0].close()
        await until(lambda: not client.connected)
        self.assertEqual(client.states, {})
        task.cancel()
        await runner.cleanup()


if __name__ == "__main__":
    unittest.main()
