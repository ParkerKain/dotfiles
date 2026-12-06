"""The smoke run's parts that work without a Herdr window: wrapping mods, reading checks, judging focus."""
import importlib.machinery
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(APP / "smoke"))
import instrument  # noqa: E402

loader = importlib.machinery.SourceFileLoader("smoke_run", str(APP / "smoke/run"))
spec = importlib.util.spec_from_loader("smoke_run", loader)
run = importlib.util.module_from_spec(spec)
loader.exec_module(run)

NODE = shutil.which("node")


def esm_ok(path):
    return subprocess.run([NODE, "--input-type=module", "--check"], input=path.read_text(), capture_output=True, text=True)


class TrackFields(unittest.TestCase):
    def test_routes_field_factories_through_the_tracker(self):
        src = 'import { View } from "gpui-kit";\nimport { h_flex, InputState, Input } from "gpui-base";\nconst x = InputState.new();\n'
        out = instrument.track_fields(src)
        self.assertIn('import { h_flex, InputState as __smoke_InputState, Input } from "gpui-base";', out)
        self.assertIn('const InputState = __smokeTracked("InputState", __smoke_InputState);', out)
        self.assertLess(out.index("const InputState ="), out.index("const x ="))
        self.assertIn("Input }", out)  # Input (the element) is left alone

    def test_keeps_an_alias_and_leaves_other_modules_alone(self):
        src = 'import { TextareaState as Box } from "gpui-base";\nimport { props } from "herdr";\n'
        out = instrument.track_fields(src)
        self.assertIn("TextareaState as __smoke_Box", out)
        self.assertIn('const Box = __smokeTracked("TextareaState", __smoke_Box);', out)
        self.assertIn('import { props } from "herdr";', out)

    def test_a_module_without_fields_is_unchanged(self):
        src = 'import { View, div } from "gpui-kit";\nexport default class A extends View {}\n'
        self.assertEqual(instrument.track_fields(src), src)

    def test_handles_an_import_list_over_several_lines(self):
        src = 'import {\n  InputState,\n  Input,\n} from "gpui-base";\nlet a = 1;\n'
        out = instrument.track_fields(src)
        self.assertIn("InputState as __smoke_InputState", out)
        self.assertLess(out.index("const InputState ="), out.index("let a"))


class Instrument(unittest.TestCase):
    @unittest.skipUnless(NODE, "node is not installed")
    def test_every_mod_wraps_into_valid_modules_and_the_repo_copy_is_untouched(self):
        mods = sorted(p.parent for p in (APP / "mods").glob("*/mod.json"))
        self.assertTrue(mods)
        with tempfile.TemporaryDirectory() as tmp:
            for src in mods:
                before = (src / "main.js").read_text() if (src / "main.js").exists() else None
                dest = Path(tmp) / src.name
                wrapped = instrument.instrument(src, dest)
                if before is not None:
                    self.assertEqual((src / "main.js").read_text(), before, src.name)
                if not wrapped:
                    continue
                self.assertIn(f'const NAME = "{src.name}";', (dest / "main.js").read_text())
                for name in ("main.js", "main.orig.js", "smoke-fields.js"):
                    r = esm_ok(dest / name)
                    self.assertEqual(r.returncode, 0, f"{src.name}/{name}: {r.stderr[-400:]}")
                self.assertFalse((dest / "test").exists())

    def test_a_mod_without_a_view_is_copied_and_not_wrapped(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "linky"
            src.mkdir()
            (src / "mod.json").write_text("{}")
            (src / "link.js").write_text("export function handleLink() {}\n")
            self.assertFalse(instrument.instrument(src, Path(tmp) / "out"))
            self.assertTrue((Path(tmp) / "out/link.js").exists())
            self.assertFalse((Path(tmp) / "out/main.orig.js").exists())


class Keyboard(unittest.TestCase):
    def test_terminal_means_no_mod_holds_it_whatever_was_asked(self):
        self.assertTrue(run.matches(([], []), "terminal"))
        self.assertTrue(run.matches(([], ["revive:input"]), "terminal"))
        self.assertFalse(run.matches((["jobs:handle"], []), "terminal"))

    def test_a_mod_matches_by_handle_or_field(self):
        self.assertTrue(run.matches((["jobs:handle"], []), "jobs"))
        self.assertTrue(run.matches((["revive:input"], []), "revive"))
        self.assertFalse(run.matches((["ask:handle"], ["session-launcher:input"]), "session-launcher"))
        self.assertTrue(run.matches((["revive:input"], []), "revive:input"))
        self.assertFalse(run.matches((["revive:handle"], []), "revive:input"))

    def test_a_background_run_goes_by_the_field_a_mod_asked_for(self):
        asked = ([], ["session-launcher:input"])
        self.assertTrue(run.matches(asked, "session-launcher"))
        self.assertFalse(run.matches(asked, "session-launcher", front=True))
        self.assertFalse(run.matches(asked, "revive"))

    def test_a_list_means_any(self):
        self.assertTrue(run.matches((["jobs:handle"], []), ["terminal", "jobs"]))


class Checks(unittest.TestCase):
    def test_every_check_is_well_formed_and_names_a_mod_this_repo_has(self):
        checks = run.load_checks(None)
        self.assertGreater(len(checks), 15)
        names = [c["name"] for c in checks]
        self.assertEqual(len(names), len(set(names)), "duplicate check names")
        known = {"do", "keyboard", "overlay", "state", "remember", "cwd", "shot", "wait", "write", "focus_unchanged", "mark_calls", "called"}
        for c in checks:
            self.assertTrue(c.get("about"), c["name"])
            self.assertTrue((APP / "mods" / c["mod"] / "mod.json").is_file(), f"{c['name']}: no mod {c['mod']}")
            for step in c["steps"]:
                self.assertTrue(known & set(step), f"{c['name']}: unknown step {step}")

    def test_every_mod_with_a_window_or_a_panel_has_a_check(self):
        covered = {c["mod"] for c in run.load_checks(None)}
        # Mods with nothing to open: a notification sink and a launcher that opens another mod's header.
        exempt = {"demo-quiet", "diagnose-shortcut", "usage-limits"}
        for manifest in sorted((APP / "mods").glob("*/mod.json")):
            name = manifest.parent.name
            if name not in exempt:
                self.assertIn(name, covered, f"{name} has no smoke check in smoke/panels.json")

    def test_templates_expand_to_steps(self):
        panel = run.side_panel({"panel": "jobs", "mod": "jobs"})
        self.assertEqual(panel[0]["do"], "my-tabs.panel-jobs")
        self.assertEqual(panel[-1], {"keyboard": "terminal", "for": run.HOLD})
        reads = run.side_panel({"panel": "ops-tasks", "mod": "ops-tasks", "reads": "ops-tasks"})
        self.assertEqual(sum("called" in s for s in reads), 3)
        over = run.overlay({"mod": "revive"})
        self.assertIn({"overlay": "revive"}, over)
        self.assertEqual(json.dumps(over).count("pane.split"), 1)
        self.assertNotIn("pane.split", json.dumps(run.overlay({"mod": "revive", "churn": False})))

    def test_the_test_cores_socket_path_fits(self):
        window = run.Window(None, Path("/tmp/out"))
        sock = window.root / "s/herdr-core" / run.SESSION / f"{run.SESSION}.sock"
        self.assertLess(len(str(sock).encode()), 100)


if __name__ == "__main__":
    unittest.main()
