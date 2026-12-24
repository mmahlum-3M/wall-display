"""When camera pop-ups open and close, with a clock the test controls."""
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wall_display"))
import popups  # noqa: E402
import server  # noqa: E402

BELL, PERSON, EVENT = "binary_sensor.doorbell", "binary_sensor.porch_person", "event.doorbell"


class Test(unittest.TestCase):
    def setUp(self):
        self.app = server.App(Path(tempfile.mkdtemp()), Path(tempfile.mkdtemp()), True, True)
        self.now = 1000.0
        self.app.popups.clock = lambda: self.now
        self.app.store.units = {"a": {"name": "A", "display": "d"}, "b": {"name": "B", "display": "d"}}
        make = lambda **k: popups.check_popup({"camera": "camera.driveway", **k}, self.app.store.units)
        self.app.store.popups = {"bell": make(sensor=BELL, size="large", seconds=45, label="Door"),
                                 "person": make(sensor=PERSON, size="small", seconds=10)}
        self.app.state_changed(None)

    def set(self, entity, state):
        self.app.ha.set_state(entity, state)

    def ring(self):
        self.set(BELL, "on")
        self.set(BELL, "off")

    def size(self, uid="a"):
        return self.app.popups.for_unit(uid).get(popups.KEY, {}).get("state")

    def test_doorbell_pulse(self):
        self.ring()  # on and off at once
        self.assertEqual(self.size(), "large")
        self.now += 44
        self.assertEqual(self.size(), "large")
        self.now += 2
        self.assertIsNone(self.size())

    def test_person_stays_while_there(self):
        self.set(PERSON, "on")
        self.now += 60
        self.assertEqual(self.size(), "small")
        self.set(PERSON, "off")
        self.now += 9
        self.assertEqual(self.size(), "small")
        self.now += 2
        self.assertIsNone(self.size())

    def test_doorbell_covers_person_and_gives_way(self):
        self.set(PERSON, "on")
        self.ring()
        self.assertEqual(self.size(), "large")
        self.now += 46
        self.assertEqual(self.size(), "small")

    def test_never_on_a_screen_that_is_off(self):
        self.app.store.units["a"]["on"] = False
        self.ring()
        self.set(PERSON, "on")
        self.assertIsNone(self.size("a"))
        self.assertIsNone(self.app.popups.camera_for("a"))
        self.assertEqual(self.size("b"), "large")

    def test_tap_closes(self):
        self.set(PERSON, "on")
        self.ring()
        self.app.popups.close("a")
        self.assertIsNone(self.size("a"), "not the person underneath either")
        self.assertEqual(self.size("b"), "large", "other screens keep it")
        self.set(PERSON, "off")
        self.now += 30
        self.set(PERSON, "on")
        self.assertIsNone(self.size("a"), "the same visit")
        self.ring()
        self.assertEqual(self.size("a"), "large", "but a new ring shows")
        self.app.popups.close("a")
        self.set(PERSON, "off")
        self.now += 61
        self.set(PERSON, "on")
        self.assertEqual(self.size("a"), "small", "a new visit")

    def test_quiet_hours(self):
        p = {"quietFrom": "22:00", "quietTo": "07:00"}
        at = lambda h, m=0: datetime(2026, 1, 1, h, m)
        self.assertEqual([popups.is_quiet(p, at(*t)) for t in ((21, 59), (22, 0), (3, 0), (6, 59), (7, 0))], [False, True, True, True, False])
        self.assertTrue(popups.is_quiet({"quietFrom": "09:00", "quietTo": "17:00"}, at(12)))
        self.assertFalse(popups.is_quiet({"quietFrom": "", "quietTo": ""}, at(3)))
        now = datetime.now()
        self.app.store.popups["bell"].update(quietFrom=(now - timedelta(hours=1)).strftime("%H:%M"), quietTo=(now + timedelta(hours=1)).strftime("%H:%M"))
        self.ring()
        self.assertIsNone(self.size())
        self.app.popups.test("bell")
        self.assertEqual(self.size(), "large", "the Test button works anyway")

    def test_on_one_screen(self):
        self.app.popups.test("person", "a")
        self.assertEqual((self.size("a"), self.size("b")), ("small", None))
        self.now += 5
        self.app.popups.test("person", "b")
        self.assertEqual((self.size("a"), self.size("b")), ("small", "small"), "a second test keeps the first")
        self.now += 11
        self.assertEqual((self.size("a"), self.size("b")), (None, None))
        self.app.popups.test("person", "a")
        self.set(PERSON, "on")
        self.assertEqual(self.size("b"), "small", "a real one still opens everywhere")
        self.app.popups.close("a")
        self.app.popups.test("person", "a")
        self.assertEqual(self.size("a"), "small", "opens again after a tap closed it")
        self.now += 60
        self.assertEqual((self.size("a"), self.size("b")), ("small", "small"), "a test does not cut a real one short")

    def test_old_news(self):
        self.app.ha.states[PERSON]["state"] = "on"
        self.app.state_changed(None)  # already on when connecting
        self.set(PERSON, "on")
        self.assertIsNone(self.size())
        self.app.store.popups["bell"]["sensor"] = EVENT
        stamp = lambda s: (datetime.now().astimezone() - timedelta(seconds=s)).isoformat()
        for old in ("unavailable", "unknown", stamp(3600)):  # as after a restart
            self.set(EVENT, old)
            self.assertIsNone(self.size())
        self.set(EVENT, stamp(1))
        self.assertEqual(self.size(), "large")

    def test_stuck_sensor_and_choice_of_screens(self):
        self.app.store.popups["person"]["units"] = ["b"]
        self.set(PERSON, "on")
        self.assertEqual((self.size("a"), self.size("b")), (None, "small"))
        self.now += popups.LONGEST + 1
        self.assertIsNone(self.size("b"))
        self.app.store.popups["person"]["enabled"] = False
        self.set(PERSON, "off")
        self.set(PERSON, "on")
        self.assertIsNone(self.size("b"))

    def test_settings(self):
        good = {"camera": "camera.x", "sensor": BELL}
        self.assertEqual(popups.check_popup({**good, "size": "huge", "units": ["a", "gone"]}, self.app.store.units)["units"], ["a"])
        for bad in ({"camera": "light.x"}, {"sensor": ""}, {"seconds": 0}, {"seconds": "9"}, {"quietFrom": "22:00"}, {"quietFrom": "25:00", "quietTo": "07:00"}):
            with self.assertRaises(ValueError):
                popups.check_popup({**good, **bad}, {})
        self.app.store.save()
        self.assertEqual(server.Store(self.app.store.path).popups, self.app.store.popups)


if __name__ == "__main__":
    unittest.main()
