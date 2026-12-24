"""The Raspberry Pi's low-power warning, from its system files.   python addon/tests/test_power.py"""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "wall_display"))
import player  # noqa: E402


class Power(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for name, kind in (("hwmon0", "cpu_thermal"), ("hwmon1", "rpi_volt")):
            (self.root / name).mkdir()
            (self.root / name / "name").write_text(kind + "\n")
        self.alarm = self.root / "hwmon1" / "in0_lcrit_alarm"
        self.alarm.write_text("0\n")

    def power(self, said="throttled=0x0\n"):
        with mock.patch.object(player.subprocess, "run", return_value=SimpleNamespace(stdout=said)):
            return player.Power(self.root)

    def test_a_dip_is_held_for_a_minute_and_remembered(self):
        p = self.power()
        with mock.patch.object(player.time, "monotonic") as clock:
            clock.return_value = 1000
            self.assertEqual(p.facts(), {"power_low": "OFF", "power_dipped": "OFF"})
            self.alarm.write_text("1\n")
            self.assertEqual(p.facts(), {"power_low": "ON", "power_dipped": "ON"})
            self.alarm.write_text("0\n")
            clock.return_value = 1059
            self.assertEqual(p.facts()["power_low"], "ON")
            clock.return_value = 1061
            self.assertEqual(p.facts(), {"power_low": "OFF", "power_dipped": "ON"})

    def test_dips_before_the_player_started(self):
        self.assertEqual(self.power("throttled=0x50000\n").facts(), {"power_low": "OFF", "power_dipped": "ON"})
        self.assertEqual(self.power("throttled=0x20000\n").facts()["power_dipped"], "OFF", "a hot Pi is not a power problem")
        self.assertEqual(self.power("error").facts()["power_dipped"], "OFF")

    def test_other_computers_say_nothing(self):
        (self.root / "hwmon1" / "name").write_text("nvme\n")
        self.assertEqual(self.power().facts(), {})
        self.assertEqual(player.Power(self.root / "missing").facts(), {})


if __name__ == "__main__":
    unittest.main()
