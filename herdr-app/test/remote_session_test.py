"""remote.py: the New Omarchy session helper (Tailscale SSH probe, reconnect and folder listing)."""
import importlib.util
import io
from pathlib import Path
import subprocess
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("remote", HERE.parent / "mods/remote-session/remote.py")
remote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(remote)

LISTING = {"machines": [{"host": "omarchy", "name": "100.121.1.109", "target": "parker@100.121.1.109", "state": "unreachable"}]}


class FakeProc:
    def __init__(self, stderr, code):
        self.stderr = io.StringIO(stderr)
        self.code = code
        self.killed = False

    def poll(self):
        return None if self.code is None else self.code

    def kill(self):
        self.killed = True


class ProbeTest(unittest.TestCase):
    def probe(self, stderr, code):
        self.proc = FakeProc(stderr, code)
        ticks = iter(range(1000))
        return remote.probe("parker@omarchy", run=lambda *a, **k: self.proc, clock=lambda: next(ticks) * 0.01)

    def test_reports_the_tailscale_sign_in_link_and_stops_ssh(self):
        stderr = "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/abc123\n"
        self.assertEqual(self.probe(stderr, None), {"login": "https://login.tailscale.com/a/abc123"})
        self.assertTrue(self.proc.killed)

    def test_ok_when_ssh_connects(self):
        self.assertEqual(self.probe("", 0), {"ok": True})

    def test_error_is_the_last_ssh_line(self):
        self.assertEqual(self.probe("Host key verification failed.\n", 255), {"error": "Host key verification failed."})


class SettingsTest(unittest.TestCase):
    def test_reads_the_remote_machines_launcher_folders(self):
        s = remote.settings(local={"remote": {"machine": "omarchy"}},
                            remote={"launcher": {"repo_roots": ["~/Projects"], "extra_folders": ["~/dotfiles"], "default_folder": "~/Documents"}})
        self.assertEqual(s, {"machine": "omarchy", "repo_roots": ["~/Projects"], "extra_folders": ["~/dotfiles"], "default_folder": "~/Documents"})

    def test_needs_a_remote_block(self):
        with self.assertRaises(SystemExit):
            remote.settings(local={}, remote={})

    def test_matches_hc_machine_by_host_or_name(self):
        self.assertEqual(remote.hc_machine("omarchy", LISTING)["target"], "parker@100.121.1.109")
        self.assertEqual(remote.hc_machine("100.121.1.109", LISTING)["host"], "omarchy")
        with self.assertRaises(SystemExit):
            remote.hc_machine("vps", LISTING)


class FoldersTest(unittest.TestCase):
    SETTINGS = {"machine": "omarchy", "repo_roots": ["~/Projects"], "extra_folders": ["~/dotfiles", "/opt/my dir"], "default_folder": "~/Documents"}

    def test_script_keeps_home_expandable_and_quotes_paths(self):
        script = remote.folder_script(self.SETTINGS)
        self.assertIn('for d in "$HOME"/Projects/*/; do [ -d "$d.git" ]', script)
        self.assertIn("p='/opt/my dir'", script)
        self.assertTrue(script.endswith("exit 0"))

    def test_lists_unique_folders_by_name(self):
        out = "/home/parker/Projects/app\n/home/parker/dotfiles\n/home/parker/dotfiles\n"
        fake = lambda *a, **k: subprocess.CompletedProcess(a, 0, out, "")  # noqa: E731
        self.assertEqual(remote.folders("parker@omarchy", self.SETTINGS, run=fake),
                         [{"name": "app", "folder": "/home/parker/Projects/app"}, {"name": "dotfiles", "folder": "/home/parker/dotfiles"}])


class ReconnectTest(unittest.TestCase):
    def test_returns_once_hc_reaches_the_machine(self):
        states = iter(["unreachable", "unreachable", "connected"])
        listing = lambda: {"machines": [dict(LISTING["machines"][0], state=next(states))]}  # noqa: E731
        ticks = iter(range(100))
        result = remote.reconnect("omarchy", seconds=10, listing=listing, login=lambda: None,
                                  clock=lambda: next(ticks), pause=lambda _s: None)
        self.assertEqual(result, {"ok": True, "state": "connected"})

    def test_asks_hc_to_log_in_halfway_then_gives_up(self):
        calls = []
        ticks = iter(range(100))
        result = remote.reconnect("omarchy", seconds=4, listing=lambda: LISTING, login=lambda: calls.append(1),
                                  clock=lambda: next(ticks), pause=lambda _s: None)
        self.assertIn("error", result)
        self.assertEqual(calls, [1])


class CodexModelsTest(unittest.TestCase):
    def test_newest_model_per_family_by_strength_with_menu_default(self):
        cache = {"models": [
            {"slug": "gpt-6.1-sol", "visibility": "list", "priority": 3},
            {"slug": "gpt-6.2-sol", "visibility": "list", "priority": 1,
             "supported_reasoning_levels": [{"effort": "low"}, {"effort": "high"}]},
            {"slug": "gpt-6-luna", "visibility": "list", "priority": 2},
            {"slug": "internal", "visibility": "hide", "priority": 0},
        ]}
        self.assertEqual(remote.codex_models(__import__("json").dumps(cache)), [
            {"id": "gpt-6-luna", "name": "Luna 6"},
            {"id": "gpt-6.2-sol", "name": "Sol 6.2", "efforts": ["low", "high"], "default": True},
        ])

    def test_empty_when_the_cache_is_missing_or_broken(self):
        self.assertEqual(remote.codex_models(""), [])
        self.assertEqual(remote.codex_models("{not json"), [])
        self.assertEqual(remote.codex_models("[]"), [])


if __name__ == "__main__":
    unittest.main()
