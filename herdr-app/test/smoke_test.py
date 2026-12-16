"""The smoke run's parts that work without a Herdr window: wrapping mods, reading checks, judging focus."""
import importlib.machinery
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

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


STEP_KEYS = {"do", "keyboard", "overlay", "pane", "state", "remember", "cwd", "shot", "wait", "write", "focus_unchanged",
             "mark_calls", "called", "send", "launcher", "stub", "look_unchanged"}


def validate(check, mods):
    """Problems in one check's steps that would otherwise only show in a live run."""
    problems, marks = [], set()
    who = lambda w: w == "terminal" or w.split(":")[0] in mods  # noqa: E731
    for step in check["steps"]:
        keys = STEP_KEYS & set(step)
        if len(keys) != 1:
            problems.append(f"step needs one action: {step}")
            continue
        key = keys.pop()
        if key == "keyboard":
            wants = step["keyboard"] if isinstance(step["keyboard"], list) else [step["keyboard"]]
            problems += [f"no mod {w}" for w in wants if not who(w)]
        if key == "overlay" and step["overlay"] is not None and step["overlay"] not in mods:
            problems.append(f"no overlay mod {step['overlay']}")
        if key in ("remember", "mark_calls"):
            marks.add(step[key])
        for ref in ([step["since"]] if "since" in step else []) + ([step[key]] if key in ("focus_unchanged", "look_unchanged") else []):
            if ref not in marks:
                problems.append(f"{key} refers to {ref}, which no earlier remember or mark_calls step sets")
        if key == "called" and step["called"] not in run.LOGGED_TOOLS:
            problems.append(f"{step['called']} is not a logged CLI")
    return problems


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


def kb(owners=(), asked=(), quiet=()):
    return run.Keyboard(sorted(owners), sorted(asked), sorted(quiet))


class Keyboard(unittest.TestCase):
    def test_terminal_means_no_mod_holds_it_and_no_field_was_asked_for_since_the_last_action(self):
        self.assertTrue(run.matches(kb(), "terminal"))
        self.assertFalse(run.matches(kb(["jobs:handle"]), "terminal"))
        # A field asked for before the last action began is an old request.
        self.assertTrue(run.matches(kb(asked=[("revive:input", 900)]), "terminal", since=1000))

    def test_a_field_that_took_the_keyboard_after_the_last_action_fails_terminal_in_the_background(self):
        # Cmd+R at 1000 ran refresh(), which focused the filter at 1050: the terminal lost the keyboard.
        took = kb(asked=[("ops-tasks:filter", 1050)])
        self.assertFalse(run.matches(took, "terminal", since=1000))
        # With the window in front, field focus is reported exactly, so a bare request doesn't count.
        self.assertTrue(run.matches(took, "terminal", front=True, since=1000))

    def test_a_mod_matches_by_handle_or_field(self):
        self.assertTrue(run.matches(kb(["jobs:handle"]), "jobs"))
        self.assertTrue(run.matches(kb(["revive:input"]), "revive"))
        self.assertFalse(run.matches(kb(["ask:handle"], [("session-launcher:input", 1)]), "session-launcher"))
        self.assertTrue(run.matches(kb(["revive:input"]), "revive:input"))
        self.assertFalse(run.matches(kb(["revive:handle"]), "revive:input"))

    def test_a_background_run_goes_by_the_field_a_mod_asked_for(self):
        asked = kb(asked=[("session-launcher:input", 5)])
        self.assertTrue(run.matches(asked, "session-launcher"))
        self.assertTrue(run.matches(asked, "session-launcher:input"))
        self.assertFalse(run.matches(asked, "session-launcher", front=True))
        self.assertFalse(run.matches(asked, "revive"))

    def test_a_list_means_any(self):
        self.assertTrue(run.matches(kb(["jobs:handle"]), ["terminal", "jobs"]))


class ReadKeyboard(unittest.TestCase):
    NOW = 100000

    def report(self, mod, age=100, **kw):
        return {"mod": mod, "beat": self.NOW - age, "handle": False, "fields": [], "asked": None, "askedAt": 0,
                "closed": False, **kw}

    def test_two_copies_of_one_mod_each_report_and_the_one_with_the_keyboard_wins(self):
        have = run.read_keyboard({
            "pane-header@block.p1-a": self.report("pane-header"),
            "pane-header@block.p2-b": self.report("pane-header", handle=True),
        }, self.NOW)
        self.assertEqual(have.owners, ["pane-header:handle"])

    def test_two_mods_claiming_at_once_are_both_owners(self):
        have = run.read_keyboard({"a@block.1": self.report("a", handle=True), "b@overlay.2": self.report("b", fields=["input"])}, self.NOW)
        self.assertEqual(have.owners, ["a:handle", "b:input"])
        self.assertFalse(run.matches(have, "a"))

    def test_a_copy_that_closed_or_ended_long_ago_is_ignored(self):
        have = run.read_keyboard({
            "revive@overlay.1": self.report("revive", handle=True, closed=True),
            "music@overlay.2": self.report("music", age=run.GONE_MS + 1, handle=True),
        }, self.NOW)
        self.assertEqual(have, kb())

    def test_a_copy_that_went_quiet_while_holding_the_keyboard_is_unknown_not_terminal(self):
        have = run.read_keyboard({"jobs@block.1": self.report("jobs", age=run.QUIET_MS + 500, handle=True)}, self.NOW)
        self.assertEqual(have.quiet, ["jobs"])
        self.assertEqual(have.owners, [])

    def test_a_quiet_copy_without_a_claim_is_just_ignored(self):
        have = run.read_keyboard({"jobs@block.1": self.report("jobs", age=run.QUIET_MS + 500)}, self.NOW)
        self.assertEqual(have, kb())

    def test_an_ask_carries_its_time(self):
        have = run.read_keyboard({"revive@overlay.1": self.report("revive", asked="input", askedAt=99950)}, self.NOW)
        self.assertEqual(have.asked, [("revive:input", 99950)])


class Checks(unittest.TestCase):
    def test_every_check_is_well_formed_and_names_a_mod_this_repo_has(self):
        checks = run.load_checks(None)
        self.assertGreater(len(checks), 15)
        names = [c["name"] for c in checks]
        self.assertEqual(len(names), len(set(names)), "duplicate check names")
        for c in checks:
            self.assertTrue(c.get("about"), c["name"])
            self.assertTrue((APP / "mods" / c["mod"] / "mod.json").is_file(), f"{c['name']}: no mod {c['mod']}")
            self.assertEqual(validate(c, {p.name for p in (APP / "mods").iterdir()}), [], c["name"])

    def test_the_validator_catches_typos(self):
        mods = {"jobs", "revive"}
        bad = {"name": "x", "steps": [{"keyboard": "jbos"}, {"overlay": "revive"}, {"cwd": "/", "since": "nope"},
                                      {"called": "ops-taks"}, {"dooo": 1}, {"keyboard": ["terminal", "revive:input"]}]}
        problems = validate(bad, mods)
        self.assertEqual(len(problems), 4, problems)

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
        self.assertEqual(panel[-2:], [{"keyboard": "terminal", "for": run.HOLD}, {"pane": "{home_pane}"}])
        self.assertEqual(panel.count({"pane": "{home_pane}"}), 3)
        self.assertEqual(run.overlay({"mod": "revive"})[-1], {"pane": "{home_pane}"})
        self.assertIn({"x": 1}, run.overlay({"mod": "revive", "while_open": [{"x": 1}]}))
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


class ModShapes(unittest.TestCase):
    """What the wrapper relies on: fields come from main.js, and a view's focus handle is this.handle."""

    def mod_files(self):
        return [p for p in (APP / "mods").rglob("*.js") if "test" not in p.relative_to(APP / "mods").parts]

    def test_only_main_js_imports_the_text_field_factories(self):
        imports = re.compile(r"^import\b[^;]*\b(InputState|TextareaState|EditorState)\b[^;]*from", re.M | re.S)
        for path in self.mod_files():
            if path.name != "main.js":
                self.assertIsNone(imports.search(path.read_text()), f"{path}: instrument.py only tracks fields made in main.js")

    def test_main_js_imports_the_factories_in_a_form_instrument_reads(self):
        for path in (APP / "mods").glob("*/main.js"):
            text = path.read_text()
            for match in re.finditer(r"^import\b[^;]*?from\s*[\"'][^\"']+[\"'];?", text, re.M | re.S):
                if re.search(r"\b(InputState|TextareaState|EditorState)\b", match.group(0)):
                    self.assertRegex(match.group(0), instrument.IMPORT, f"{path}: {match.group(0)!r}")

    def test_every_focus_handle_is_this_handle(self):
        for path in self.mod_files():
            for line in path.read_text().splitlines():
                if "focus_handle()" in line and not line.strip().startswith("//"):
                    self.assertIn("this.handle = cx.focus_handle()", line, f"{path}: the wrapper reads this.handle")


FAKE_MOD = """import { View, div } from "gpui-kit";
import { InputState } from "gpui-base";

export default class Fake extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.input = InputState.new({});
    this.input.focus();
  }
}
"""

# Runs a wrapped copy of FAKE_MOD in node with stand-ins for Herdr, and prints what it wrote.
DRIVE = r"""
const fs = require('node:fs'), vm = require('node:vm'), dir = process.argv[1];
const IMPORT = /^import\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["'];?[^\S\n]*\n?/gm;
const read = f => fs.readFileSync(`${dir}/${f}`, 'utf8').replace(IMPORT, '');
const fields = read('smoke-fields.js').replace(/^export /gm, '');
const orig = read('main.orig.js').replace('export default class ', 'const __Orig = class ');
const wrap = read('main.js').replace('export default class ', 'globalThis.Wrapped = class ');
const writes = {}, files = {};
let focused = false, hang = false;
const ctx = {
  console, Date, JSON, Promise, Proxy, Reflect, Object, Math, String, Boolean, Map, Set, Array, Number,
  View: class {}, div: () => null,
  __smoke_InputState: {new: () => ({on() {}, focus() {}, blur() {}})},
  appHome: () => '/app', checking: () => false, props: () => ({overlay: 'o7'}), shared: () => null,
  readTextFile: async p => files[p] ?? null,
  writeTextFile: (p, text, expected) => hang ? new Promise(() => {}) : (async () => {
    if ((files[p] ?? null) !== expected) throw new Error('stale');
    files[p] = text; writes[p] = (writes[p] ?? 0) + 1; return null;
  })(),
};
vm.runInNewContext(`${fields}\nconst __smokeTracked = tracked;\n${orig}\nconst Mod = __Orig;\n${wrap}`, ctx);
let tick;
const cx = {focus_handle: () => ({is_focused: () => focused, focus() {}}), timer: {every(_ms, fn) { tick = fn; }, after(_ms, fn) { setTimeout(fn, 1); }}};
const view = new ctx.Wrapped();
view.init({}, cx);
const kb = () => JSON.parse(Object.entries(files).find(([p]) => p.startsWith('/app/data/smoke/kb.'))[1]);
(async () => {
  await new Promise(r => setTimeout(r, 10));
  const first = kb();
  focused = true; tick(); await new Promise(r => setTimeout(r, 10));
  const second = kb();
  // A write that never settles: later reports still go out once STUCK_MS has passed.
  hang = true; focused = false; tick(); await new Promise(r => setTimeout(r, 10)); hang = false;
  const realNow = Date.now; ctx.Date.now = () => realNow() + 2500;
  tick(); await new Promise(r => setTimeout(r, 10));
  const afterHang = kb();
  ctx.Date.now = realNow;
  await view.close(cx);
  console.log(JSON.stringify({first, second, afterHang, closed: kb(), keys: Object.keys(files)}));
})();
"""


@unittest.skipUnless(NODE, "node is not installed")
class Wrapper(unittest.TestCase):
    def test_a_wrapped_copy_reports_its_ask_then_its_handle_then_its_close_to_its_own_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "fake"
            src.mkdir()
            (src / "mod.json").write_text("{}")
            (src / "main.js").write_text(FAKE_MOD)
            self.assertTrue(instrument.instrument(src, Path(tmp) / "out" / "fake"))
            r = subprocess.run([NODE, "-e", DRIVE, str(Path(tmp) / "out" / "fake")], capture_output=True, text=True, timeout=30)
            self.assertEqual(r.returncode, 0, r.stderr[-800:])
            seen = json.loads(r.stdout)
        # The field init focused: asked, with a time, and no handle.
        self.assertEqual(seen["first"]["asked"], "input")
        self.assertGreater(seen["first"]["askedAt"], 0)
        self.assertFalse(seen["first"]["handle"])
        self.assertEqual(seen["first"]["overlay"], "o7")
        # The handle took the keyboard: the old ask no longer counts.
        self.assertTrue(seen["second"]["handle"])
        self.assertIsNone(seen["second"]["asked"])
        self.assertFalse(seen["afterHang"]["handle"], "a hung write stopped later reports")
        self.assertTrue(seen["closed"]["closed"])
        # One file per copy, keyed by the copy, under the app home's data folder.
        self.assertEqual(len(seen["keys"]), 1)
        self.assertRegex(seen["keys"][0], r"^/app/data/smoke/kb\.fake@overlay\.o7-\w+\.json$")


@unittest.skipUnless(sys.platform == "darwin" and (Path.home() / ".local/bin/herdr-core").exists(), "needs the installed core")
class Isolation(unittest.TestCase):
    def test_the_test_home_links_nowhere_writable_outside_itself_and_takes_no_caller_identity(self):
        root = Path(tempfile.mkdtemp(prefix="smk", dir="/tmp"))
        try:
            with mock.patch.dict(os.environ, {"HC_SOCKET": "/real/core.sock", "HC_TERMINAL_ID": "t9",
                                              "HERDR_APP_HOME": "/real/app", "PATH": f"{Path.home()}/go/bin:/usr/bin"}):
                window = run.Window(None, root / "out", root=root / "r1")
                window.build()
                env = window.env()
            self.assertEqual(window.links_out(), [])
            checkout = str(APP.parent) + os.sep
            for folder, dirs, files in os.walk(window.root):
                for name in dirs + files:
                    path = Path(folder) / name
                    if path.is_symlink() and path not in window.allowed_links:
                        self.assertFalse(os.path.realpath(path).startswith(checkout), path)
            for path in window.allowed_links:
                self.assertTrue(os.access(path, os.X_OK), f"{path}: only programs may link out")
            self.assertEqual(env["HC_SOCKET"], str(window.sock))
            self.assertEqual(env["HERDR_APP_HOME"], str(window.app))
            self.assertEqual(env["HC_TERMINAL_ID"], "")
            self.assertEqual(env["JOB_SCHEDULER"], "none")
            self.assertNotIn(str(Path.home() / "go/bin"), env["PATH"])
            self.assertNotIn(str(Path.home() / ".local/bin"), env["PATH"])
            self.assertTrue((window.app / "look.py").is_file() and not (window.app / "look.py").is_symlink())
        finally:
            shutil.rmtree(root, ignore_errors=True)


class PruneOutputs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def make(self, name, days, files=("report.json",)):
        d = self.root / name
        d.mkdir()
        age = (run.time.time() - days * 86400,) * 2
        for f in files:
            (d / f).write_text("{}")
            os.utime(d / f, age)
        os.utime(d, age)
        return d

    def test_removes_old_default_outputs_only(self):
        old = self.make("herdr-smoke.ab12cd_9", 3, files=("report.json", "a-FAILED.png"))
        emptied = self.make("herdr-smoke.zz99yy88", 3, files=())
        recent = self.make("herdr-smoke.new12345", 1)
        named = self.make("my-shots", 9)
        other = self.make("herdr-smoke.toolong123", 9)
        self.assertEqual(sorted(run.prune_outputs(self.root)), sorted([old.name, emptied.name]))
        for d in (recent, named, other):
            self.assertTrue(d.exists(), d.name)

    def test_one_new_shot_keeps_the_folder(self):
        d = self.make("herdr-smoke.ab12cd_9", 3)
        (d / "new.png").write_text("x")
        self.assertEqual(run.prune_outputs(self.root), [])

    def test_never_follows_a_link(self):
        target = self.make("keep", 9)
        (self.root / "herdr-smoke.linked12").symlink_to(target)
        self.assertEqual(run.prune_outputs(self.root), [])
        self.assertTrue((target / "report.json").exists())


if __name__ == "__main__":
    unittest.main()
