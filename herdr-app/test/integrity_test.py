"""Each machine's manifest, layouts and keys.json name only mods that machine installs.

One bad mod name breaks a whole layout or key section in Herdr, so this checks every name each
machine would load: the layouts as link.py writes them for it, and every mod section and mod action
in its keys.json.
"""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import link  # noqa: E402
from link_test import mods_in  # noqa: E402

# Mods Herdr ships, which no manifest lists.
SHIPPED = {"pane", "picker", "toast", "workspace-chrome"}
# Action prefixes that are Herdr's own, not a mod's.
BUILTIN = {"app", "layout", "mod", "pane", "send", "space", "tab", "terminal"}
PANELS = {"files": "my-files", "changes": "my-changes"}


def installed(manifest):
    herdr = manifest["herdr"]
    return set(herdr.get("mods", [])) | set(herdr.get("external_mods", [])) | SHIPPED


class IntegrityTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifests = link.all_manifests()
        cls.local = {p.parent.name for p in (ROOT / "mods").glob("*/mod.json")}

    def test_both_machines_have_a_manifest(self):
        self.assertEqual(sorted(m["name"] for m in self.manifests), ["mac", "omarchy"])

    def test_listed_mods_and_layouts_exist(self):
        for m in self.manifests:
            with self.subTest(machine=m["name"]):
                self.assertEqual(set(m["herdr"]["mods"]) - self.local, set(), "listed mods missing from mods/")
                for name in m["herdr"].get("layouts", []):
                    self.assertTrue((ROOT / "layouts" / f"{name}.json").exists(), name)
                self.assertTrue((m["dir"] / "keys.json").exists())

    def test_every_mod_folder_is_listed_by_some_machine(self):
        listed = set().union(*(set(m["herdr"]["mods"]) for m in self.manifests))
        self.assertEqual(self.local - listed, set(), "a mod no machine links")

    def test_layouts_name_only_installed_mods(self):
        for m in self.manifests:
            drop = link.dropped_mods(m)
            for name in m["herdr"].get("layouts", []):
                with self.subTest(machine=m["name"], layout=name):
                    layout = json.loads((ROOT / "layouts" / f"{name}.json").read_text())
                    missing = mods_in(link.drop_panels(layout, drop)) - installed(m)
                    self.assertEqual(missing, set(), f"{name} as linked on {m['name']} names mods it lacks")

    def test_keys_name_only_installed_mods(self):
        for m in self.manifests:
            keys = json.loads((m["dir"] / "keys.json").read_text())
            have = installed(m)
            named = set()
            for section, bindings in keys.items():
                if section.startswith("mod:"):
                    named.add((section, section[4:]))
                for action in bindings.values():
                    prefix, _, rest = action.partition(".")
                    if action.startswith("mod.open:"):
                        named.add((action, action[9:]))
                    elif rest and prefix not in BUILTIN:
                        named.add((action, prefix))
                        if prefix == "my-tabs" and rest.startswith("panel-"):
                            panel = rest[6:]
                            named.add((action, PANELS.get(panel, panel)))
            with self.subTest(machine=m["name"]):
                self.assertEqual(sorted(where for where, mod in named if mod not in have), [])


if __name__ == "__main__":
    unittest.main()
