"""The saved looks in looks/ name themes that exist, and the horizon themes match their generator.

look.py apply hands a look's theme and glass to Herdr and frost, and frost exits on a theme it can't
find, so one bad name breaks the Look presets picker for that look.
"""
import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "themes"))
import look  # noqa: E402
import horizons  # noqa: E402


class LooksTest(unittest.TestCase):
    def setUp(self):
        self.looks = look.presets()

    def test_each_look_names_a_theme_and_glass_that_exist(self):
        for x in self.looks:
            with self.subTest(look=x["slug"]):
                self.assertTrue((ROOT / "themes" / f"{x['theme']}.json").exists())
                glass = (x.get("wallpaper") or {}).get("glass") or "none"
                if glass != "none":
                    self.assertTrue((ROOT / "themes" / f"{glass}.json").exists())

    def test_orders_are_unique_so_number_keys_stay_put(self):
        orders = [x["order"] for x in self.looks if "order" in x]
        self.assertEqual(len(orders), len(set(orders)))

    def test_terafox_and_rose_pine_keep_keys_1_and_2(self):
        self.assertEqual([x["slug"] for x in self.looks[:2]], ["terafox-green", "rose-pine-original"])

    def test_horizon_themes_pass_their_checks(self):
        run = subprocess.run([sys.executable, str(ROOT / "themes/horizons.py"), "--check"], capture_output=True, text=True)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)

    def test_horizon_theme_files_match_the_generator(self):
        for name, t in horizons.THEMES.items():
            with self.subTest(theme=name):
                self.assertEqual(json.loads((ROOT / "themes" / f"{name}.json").read_text()), t)


if __name__ == "__main__":
    unittest.main()
