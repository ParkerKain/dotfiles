"""Tests for herdr-app/kit-doctor: each check's pass and fail case against a fixture home and fixture repos.

Nothing here reads the real home or repos: every check gets a Ctx pointing into a temp folder.
"""
import importlib.machinery
import importlib.util
import io
import json
import os
import plistlib
import subprocess
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from typing import Any
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
GIT_ENV = {"GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1", "GIT_AUTHOR_NAME": "t",
           "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}


def load():
    loader = importlib.machinery.SourceFileLoader("kit_doctor", str(ROOT / "kit-doctor"))
    spec = importlib.util.spec_from_loader("kit_doctor", loader)
    assert spec
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


def write(path, text="", mode=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    if mode is not None:
        path.chmod(mode)
    return path


class Base(unittest.TestCase):
    kd: Any

    @classmethod
    def setUpClass(cls):
        cls.kd = load()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(os.path.realpath(self.tmp.name))
        self.home = self.root / "home"
        self.home.mkdir()
        env = mock.patch.dict(os.environ, GIT_ENV)
        env.start()
        self.addCleanup(env.stop)
        self.repos = {}

    def repo(self, role, files=None):
        path = self.root / role
        path.mkdir()
        git(path, "init", "-q", "-b", "main")
        for rel, text in (files or {}).items():
            write(path / rel, text)
        self.repos[role] = path
        return path

    def ctx(self, **kw):
        return self.kd.Ctx(self.home, self.repos, **kw)

    def statuses(self, ctx, check):
        return [(r["status"], r["subject"]) for r in ctx.results if r["check"] == check]

    def run_check(self, check, **kw):
        ctx = self.ctx(**kw)
        self.kd.CHECKS[check](ctx)
        return ctx


class TestsCheck(Base):
    def test_passing_and_failing_entry_points(self):
        kit = self.repo("kit")
        write(kit / "scripts/test", "#!/bin/sh\necho 'PASS python (1s)'\necho 'PASS node (1s)'\n", 0o755)
        dot = self.repo("dotfiles")
        write(dot / "herdr-app/test/run", "#!/bin/sh\necho 'PASS python (1s)'\necho 'FAIL node (2s), log: /tmp/x'\nexit 1\n", 0o755)
        ctx = self.run_check("tests")
        self.assertEqual(self.statuses(ctx, "tests"), [("ok", "kit"), ("fail", "dotfiles")])
        self.assertEqual(ctx.results[1]["detail"], "failed: node")

    def test_no_tests_skips_them(self):
        write(self.repo("kit") / "scripts/test", "#!/bin/sh\nexit 1\n", 0o755)
        self.assertEqual(self.run_check("tests", no_tests=True).results, [])


class PluginFreshCheck(Base):
    def setUp(self):
        super().setUp()
        kit = self.repo("kit", {"plugins/parker-work/plugin.json": '{"version": "1.2.3"}',
                                "plugins/parker-work/skills/a/SKILL.md": "a\n"})
        self.src = kit / "plugins/parker-work"
        self.copy = self.home / ".codex/plugins/cache/parker-kit/parker-work/1.2.3"
        write(self.copy / "plugin.json", '{"version": "1.2.3"}')
        write(self.copy / "skills/a/SKILL.md", "a\n")
        write(self.copy / "gpui-kit.d.ts", "written by a tool\n")

    def claude(self, source):
        write(self.home / ".claude/plugins/installed_plugins.json", json.dumps({"plugins": {
            "parker-work@parker-kit": [{"installPath": str(self.copy)}]}}))
        write(self.home / ".claude/plugins/known_marketplaces.json", json.dumps({"parker-kit": {"source": {"source": source}}}))

    def test_matching_copies_pass(self):
        self.claude("directory")
        ctx = self.run_check("plugin-fresh")
        self.assertEqual(self.statuses(ctx, "plugin-fresh"), [("ok", "parker-work in Codex"), ("ok", "parker-work in Claude Code")])

    def test_a_stale_codex_copy_fails_with_the_install_fix(self):
        write(self.copy / "skills/a/SKILL.md", "old\n")
        ctx = self.run_check("plugin-fresh")
        self.assertEqual(self.statuses(ctx, "plugin-fresh"), [("fail", "parker-work in Codex")])
        self.assertIn("skills/a/SKILL.md", ctx.results[0]["detail"])
        self.assertTrue(ctx.results[0]["fix"].endswith("scripts/install-work-plugins.sh"))

    def test_a_surface_plugin_in_the_kit_is_checked_too(self):
        write(self.src.parent / "parker-herdr/plugin.json", '{"version": "0.1.0"}')
        write(self.home / ".codex/plugins/cache/parker-kit/parker-herdr/0.0.9/plugin.json", '{"version": "0.0.9"}')
        ctx = self.run_check("plugin-fresh")
        self.assertEqual(self.statuses(ctx, "plugin-fresh"), [("ok", "parker-work in Codex"), ("fail", "parker-herdr in Codex")])

    def test_roam_core_is_checked_against_the_personal_marketplace(self):
        self.repo("core", {"plugins/parker-roam-core/plugin.json": '{"version": "0.1.0"}'})
        write(self.home / ".claude/plugins/installed_plugins.json", json.dumps({"plugins": {
            "parker-roam-core@parker-personal": [{"installPath": str(self.home / "missing")}],
        }}))
        ctx = self.run_check("plugin-fresh")
        self.assertIn(("fail", "parker-roam-core in Claude Code"), self.statuses(ctx, "plugin-fresh"))

    def test_a_missing_version_fails(self):
        write(self.src / "plugin.json", '{"version": "1.2.4"}')
        ctx = self.run_check("plugin-fresh")
        self.assertIn("no copy of 1.2.4", ctx.results[0]["detail"])

    def test_a_copied_claude_install_is_compared(self):
        self.claude("github")
        write(self.copy / "skills/b/SKILL.md", "extra\n")
        ctx = self.run_check("plugin-fresh")
        self.assertEqual(self.statuses(ctx, "plugin-fresh"), [("fail", "parker-work in Codex"), ("fail", "parker-work in Claude Code")])


class LinksCheck(Base):
    def setUp(self):
        super().setUp()
        self.kit = self.repo("kit", {"tools/a.py": "", "herdr-mods/m/main.js": "",
                                     "scripts/links.txt": "# comment\ntools/a.py  .local/bin/a   # the a CLI\n\nherdr-mods/m  .config/mods/m\n"})

    def link(self, rel, target):
        dest = self.home / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.symlink_to(target)

    def test_every_link_resolving_passes(self):
        self.link(".local/bin/a", self.kit / "tools/a.py")
        self.link(".config/mods/m", self.kit / "herdr-mods/m")
        self.assertEqual(self.statuses(self.run_check("links"), "links"), [("ok", "kit links")])

    def test_missing_and_wrong_links_fail(self):
        self.link(".config/mods/m", self.root / "elsewhere")
        ctx = self.run_check("links")
        self.assertEqual(self.statuses(ctx, "links"), [("fail", "~/.local/bin/a"), ("fail", "~/.config/mods/m")])
        self.assertEqual(ctx.results[0]["detail"], "missing")
        self.assertIn("points at", ctx.results[1]["detail"])

    def test_parker_core_links_are_checked_with_the_kit(self):
        self.link(".local/bin/a", self.kit / "tools/a.py")
        self.link(".config/mods/m", self.kit / "herdr-mods/m")
        self.repo("core", {"plugins/parker-core/skills/writing/scripts/voice-scan.sh": ""})
        ctx = self.run_check("links")
        self.assertEqual([s for _, s in self.statuses(ctx, "links")], ["~/.config/parker-agent-kit/core", "~/.local/bin/voice-scan"])


class HookChecks(Base):
    def hooks(self, *commands, path=".claude/settings.json"):
        write(self.home / path, json.dumps({"hooks": {"PreToolUse": [{"hooks": [{"type": "command", "command": c} for c in commands]}]}}))

    def test_hook_programs_that_exist_pass(self):
        write(self.home / "bin/good", "", 0o755)
        write(self.home / "bin/script.sh", "")  # run by bash, so it need not be executable
        write(self.home / ".local/bin/on-path", "", 0o755)
        self.hooks('"$HOME/bin/good" claude Stop', "bash '$HOME/bin/script.sh' session", "on-path # kit:x", "X=1 on-path")
        self.assertEqual(self.statuses(self.run_check("hook-targets"), "hook-targets"), [("ok", "hooks")])

    def test_missing_or_not_executable_programs_fail(self):
        write(self.home / "bin/plain", "")
        self.hooks('"$HOME/bin/gone" claude', "$HOME/bin/plain", "no-such-program-kd # tag")
        self.hooks("bash /no/such/script.sh", path=".codex/hooks.json")
        ctx = self.run_check("hook-targets")
        subjects = [s for _, s in self.statuses(ctx, "hook-targets")]
        self.assertEqual(sorted(subjects), sorted([str(self.home / "bin/gone"), str(self.home / "bin/plain"),
                                                   "no-such-program-kd", "/no/such/script.sh"]))
        self.assertTrue(all(r["status"] == "fail" for r in ctx.results))

    def test_hooks_live_warns_only_while_their_app_is_down(self):
        self.hooks('"$HOME/.tmux/scripts/claude-state" claude Stop', "bash '$HOME/.claude/hooks/herdr-agent-state.sh' session")
        with mock.patch.object(self.kd, "tmux_running", lambda: False), mock.patch.object(self.kd, "running", lambda name: True):
            ctx = self.run_check("hooks-live")
        self.assertEqual(self.statuses(ctx, "hooks-live"), [("warn", "claude-state"), ("ok", "herdr-agent-state.sh")])
        with mock.patch.object(self.kd, "tmux_running", lambda: True), mock.patch.object(self.kd, "running", lambda name: False):
            ctx = self.run_check("hooks-live")
        self.assertEqual(self.statuses(ctx, "hooks-live"), [("ok", "claude-state"), ("warn", "herdr-agent-state.sh")])


class SkillsCheck(Base):
    def skill(self, kit, name, front):
        write(kit / f"plugins/parker-work/skills/{name}/SKILL.md", f"---\n{front}\n---\n\nBody.\n")

    def test_good_skills_and_prompts_pass(self):
        kit = self.repo("kit", {"tools/real.py": ""})
        self.skill(kit, "alpha", "name: alpha\ndescription: Does alpha.")
        (self.home / ".local/share").mkdir(parents=True)
        write(kit / "jobs/defs/job.md", "Run `tools/real.py`, read `~/Projects/other-machine/x`, write `out/YYYY-MM-DD.md` "
              "and type `/model`. Skip `<path>` and `~/.local/share/store-*`.\n")
        self.assertEqual(self.statuses(self.run_check("skills"), "skills"), [("ok", "skills and job prompts")])

    def test_bad_frontmatter_and_missing_paths_fail(self):
        kit = self.repo("kit")
        self.skill(kit, "alpha", "name: beta\ndescription: Wrong name.")
        self.skill(kit, "gamma", "name: gamma")
        (kit / "plugins/parker-work/skills/empty").mkdir()
        (self.home / ".local/share").mkdir(parents=True)
        write(kit / "jobs/defs/job.md", "Run `tools/gone.py` and read `~/.local/share/store/gone.jsonl`.\n")
        ctx = self.run_check("skills")
        details = {r["subject"].rsplit("/", 1)[-1]: r["detail"] for r in ctx.results}
        self.assertIn("'beta'", details["alpha"])
        self.assertIn("description is missing", details["gamma"])
        self.assertEqual(details["empty"], "has no SKILL.md")
        self.assertIn("tools/gone.py, ~/.local/share/store/gone.jsonl", details["job.md"])
        self.assertTrue(all(r["status"] == "fail" for r in ctx.results))

    def test_a_path_found_in_another_repo_passes(self):
        kit = self.repo("kit")
        self.repo("core", {"plugins/parker-core/context/preferences.md": ""})
        write(kit / "jobs/defs/job.md", "Edit `plugins/parker-core/context/preferences.md`.\n")
        self.assertEqual(self.statuses(self.run_check("skills"), "skills"), [("ok", "skills and job prompts")])


class VendoredCheck(Base):
    def test_copies_must_match_lib(self):
        shared = "// vendored from dotfiles:herdr-app/lib/hold-keyboard.js\n"
        dot = self.repo("dotfiles", {
            "herdr-app/lib/hold-keyboard.js": "v2\n",
            "herdr-app/mods/a/hold-keyboard.js": shared + "v2\n",
        })
        kit = self.repo("kit", {
            "herdr-mods/b/hold-keyboard.js": shared + "v2\n",
            "herdr-mods/_lib/motion.js": "moves\n",
            "herdr-mods/c/lib/panel-motion.js": "// vendored from kit:herdr-mods/_lib/motion.js\nmoves\n",
        })
        ctx = self.run_check("vendored")
        self.assertEqual(self.statuses(ctx, "vendored"), [("ok", "Herdr mod helpers")])
        self.assertEqual(ctx.results[0]["detail"], "3 copies match")
        write(kit / "herdr-mods/b/hold-keyboard.js", shared + "v1\n")
        ctx = self.run_check("vendored")
        self.assertEqual([r["status"] for r in ctx.results], ["fail"])
        self.assertEqual(ctx.results[0]["fix"], f"{dot / 'herdr-app/lib/sync'} --kit-root {kit}")

    def test_missing_header_and_missing_source_fail(self):
        self.repo("dotfiles", {
            "herdr-app/lib/color.js": "alpha\n",
            "herdr-app/mods/a/color.js": "alpha\n",
            "herdr-app/mods/b/vendor.js": "// vendored from dotfiles:herdr-app/lib/deleted.js\n",
        })
        ctx = self.run_check("vendored")
        self.assertEqual([r["status"] for r in ctx.results], ["fail", "fail"])
        self.assertIn("missing vendored source header", ctx.results[0]["detail"])
        self.assertIn("vendored source missing", ctx.results[1]["detail"])


class StoreChecks(Base):
    def test_modes(self):
        store = self.home / ".local/share/parker-voice"
        write(store / "sessions/s1/after.md", "x", 0o600)
        (store / "sessions/s1").chmod(0o700)
        (store / "sessions").chmod(0o700)
        store.chmod(0o700)
        self.assertEqual(self.statuses(self.run_check("modes"), "modes"), [("ok", "~/.local/share/parker-voice")])
        write(store / "sessions/s1/comments.json", "{}", 0o644)
        ctx = self.run_check("modes")
        self.assertEqual(ctx.results[0]["status"], "warn")
        self.assertIn("1 entries", ctx.results[0]["detail"])

    def test_feedback(self):
        events = [{"event": "edited", "id": "a", "changed_lines": 3}, {"event": "edited", "id": "b", "changed_lines": 0},
                  {"event": "classified", "id": "b"}, {"event": "edited", "id": "c", "changed_lines": 0}]
        write(self.home / ".local/share/parker-voice/edits.jsonl", "\n".join(json.dumps(e) for e in events) + "\n")
        ctx = self.run_check("feedback")
        self.assertEqual(ctx.results[0]["status"], "warn")
        self.assertIn("2 edited drafts have no classified event, 1 of them with edits", ctx.results[0]["detail"])
        events.append({"event": "classified", "id": "a"})
        events.append({"event": "classified", "id": "c"})
        write(self.home / ".local/share/parker-voice/edits.jsonl", "\n".join(json.dumps(e) for e in events) + "\n")
        self.assertEqual(self.run_check("feedback").results[0]["status"], "ok")


class CommandChecks(Base):
    def test_mod_links_runs_link_check(self):
        dot = self.repo("dotfiles")
        link = write(dot / "herdr-app/link.py", "import sys\nassert sys.argv[1:] == ['--check']\nprint('Checking Herdr')\n")
        self.assertEqual(self.run_check("mod-links").results[0]["status"], "ok")
        write(link, "import sys\nprint('would link /h/.local/bin/kit-doctor -> x')\nsys.exit(1)\n")
        ctx = self.run_check("mod-links")
        self.assertEqual(ctx.results[0]["status"], "fail")
        self.assertEqual(ctx.results[0]["detail"], "would link /h/.local/bin/kit-doctor -> x")
        # What link.py can't settle itself shows too, not only its last line.
        write(link, "import sys\nprint('unlisted /h/mods/ask -> /kit/ask (add it)')\nprint('missing /h/mods/factory (x)')\n"
                    "print('rewrote nothing')\nsys.exit(1)\n")
        detail = self.run_check("mod-links").results[0]["detail"]
        self.assertIn("unlisted /h/mods/ask", detail)
        self.assertIn("missing /h/mods/factory", detail)

    def fake_agent_wt(self, kit, prune=None, status=None, stderr=""):
        """An agent-wt that answers prune with `prune` (rows, or a string printed as is, or None for an
        old agent-wt with no prune command) and status with `status`, and records each call's arguments."""
        calls = kit / "calls.jsonl"
        write(kit / "tools/worktrees/agent-wt", "\n".join([
            "import json, sys",
            f"open({str(calls)!r}, 'a').write(json.dumps(sys.argv[1:]) + '\\n')",
            f"prune, status = {prune!r}, {status!r}",
            f"sys.stderr.write({stderr!r})",
            "if sys.argv[1] == 'prune' and prune is not None:",
            "    print(prune if isinstance(prune, str) else json.dumps(prune))",
            "elif sys.argv[1] == 'status' and status is not None:",
            "    print(json.dumps(status))",
            "else:",
            "    sys.exit('Unknown command: ' + ' '.join(sys.argv[1:]))",
            ""]))
        return lambda: [json.loads(line) for line in calls.read_text().splitlines()] if calls.exists() else []

    def test_worktrees_warns_on_each_row_prune_marks_safe_or_needing_a_look(self):
        kit = self.repo("kit")
        rows = [{"kind": "worktree", "path": "/w/keep", "verdict": "keep", "reason": "a live session is in it"},
                {"kind": "worktree", "path": str(self.home / "worktrees/ops/agenda"), "verdict": "needs a look",
                 "reason": "1 file(s) flagged assume-unchanged or skip-worktree (Gemfile.lock)"},
                {"kind": "clone", "path": "/w/a-clone", "verdict": "needs a look", "reason": "no remote"},
                {"kind": "worktree", "path": "/w/z-merged", "verdict": "safe to remove", "reason": "its tip is already in the default branch"},
                {"kind": "folder", "path": "/w/notes", "verdict": "keep", "reason": "not a git checkout"}]
        calls = self.fake_agent_wt(kit, prune=rows)
        ctx = self.run_check("worktrees")
        self.assertEqual(calls(), [["prune", "--json"]])
        # Safe rows first, then the ones that need a look, each sorted by full path (the test home is under
        # /private or /var, before /w), and home shown as ~.
        self.assertEqual(self.statuses(ctx, "worktrees"),
                         [("warn", "/w/z-merged"), ("warn", "~/worktrees/ops/agenda"), ("warn", "/w/a-clone")])
        self.assertEqual(ctx.results[0]["detail"], "safe to remove: its tip is already in the default branch")
        self.assertEqual(ctx.results[0]["fix"], "agent-wt prune, then agent-wt prune --apply")
        self.assertEqual(ctx.results[1]["detail"],
                         "needs a look: 1 file(s) flagged assume-unchanged or skip-worktree (Gemfile.lock)")
        self.assertEqual(ctx.results[1]["fix"], "agent-wt prune")
        self.assertFalse(any("done" in r["fix"] for r in ctx.results))

    def test_worktrees_is_ok_when_prune_keeps_everything_and_passes_offline_on(self):
        kit = self.repo("kit")
        calls = self.fake_agent_wt(kit, prune=[{"path": "/w/a", "verdict": "keep", "reason": "x"},
                                               {"path": "/w/b", "verdict": "keep", "reason": "y"}])
        ctx = self.run_check("worktrees", offline=True)
        self.assertEqual(calls(), [["prune", "--json", "--offline"]])
        self.assertEqual([(r["status"], r["detail"]) for r in ctx.results],
                         [("ok", "2 checkouts, none safe to remove or needing a look")])
        # A warning on stderr doesn't spoil the JSON on stdout.
        self.fake_agent_wt(kit, prune=[], stderr="DeprecationWarning: something\n")
        self.assertEqual(self.statuses(self.run_check("worktrees"), "worktrees"), [("ok", "worktrees")])

    def test_worktrees_falls_back_to_status_with_a_warn_when_prune_cannot_answer(self):
        kit = self.repo("kit")
        now = int(time.time())
        status = [{"path": "/w/merged", "branch": "wt/b", "sessions": [], "merged": True, "last_commit": now}]
        for prune, why in [(None, "exit 1: Unknown command: prune --json"),
                           ("Traceback (most recent call last)", "output is not JSON: Traceback (most recent call last)"),
                           ({"rows": []}, "output is not a list of rows"),
                           ([{"verdict": "keep"}], "a row has no path"),
                           ([{"path": "/w/a", "verdict": "maybe"}], "unknown verdict 'maybe' for /w/a")]:
            with self.subTest(why=why):
                calls = self.fake_agent_wt(kit, prune=prune, status=status)
                (kit / "calls.jsonl").unlink(missing_ok=True)
                ctx = self.run_check("worktrees")
                self.assertEqual(calls(), [["prune", "--json"], ["status", "--json"]])
                self.assertEqual(self.statuses(ctx, "worktrees"), [("warn", "agent-wt prune --json"), ("warn", "/w/merged")])
                self.assertEqual(ctx.results[0]["detail"], f"can't read its report ({why}), so these rows come from agent-wt status")
                self.assertEqual(ctx.results[1]["fix"], "agent-wt done /w/merged")

    def test_worktrees_falls_back_on_a_timeout_and_on_empty_output(self):
        kit = self.repo("kit")
        status = [{"path": "/w/merged", "branch": "wt/b", "sessions": [], "merged": True, "last_commit": int(time.time())}]
        self.fake_agent_wt(kit, prune="", status=status)
        ctx = self.run_check("worktrees")
        self.assertEqual(ctx.results[0]["detail"], "can't read its report (output is not JSON: no output), so these rows come from agent-wt status")
        real = subprocess.run

        def slow_prune(args, **kw):
            if "prune" in args:
                raise subprocess.TimeoutExpired(args, kw.get("timeout"))
            return real(args, **kw)
        with mock.patch.object(self.kd.subprocess, "run", slow_prune):
            ctx = self.run_check("worktrees")
        self.assertEqual(self.statuses(ctx, "worktrees"), [("warn", "agent-wt prune --json"), ("warn", "/w/merged")])
        self.assertIn("(timed out after 300s)", ctx.results[0]["detail"])

    def test_a_row_with_no_reason_still_warns(self):
        kit = self.repo("kit")
        self.fake_agent_wt(kit, prune=[{"path": "/w/a", "verdict": "needs a look"}])
        self.assertEqual(self.run_check("worktrees").results[0]["detail"], "needs a look: no reason given")

    def test_worktrees_runs_after_the_checks_its_fetch_would_change(self):
        # agent-wt prune fetches origin with --prune, which would hide tracking-refs' stale refs.
        import tomllib
        orders = {"ALL_CHECKS": self.kd.ALL_CHECKS}
        for toml in (Path(__file__).resolve().parent.parent / "machines").glob("*.toml"):
            orders[toml.name] = tomllib.loads(toml.read_text()).get("doctor", {}).get("checks", [])
        for name, checks in orders.items():
            if "worktrees" not in checks:
                continue
            for earlier in ("checkouts", "tracking-refs"):
                if earlier in checks:
                    with self.subTest(name=name, check=earlier):
                        self.assertLess(checks.index(earlier), checks.index("worktrees"))

    def test_worktrees_by_status_warns_on_merged_or_old_ones_with_no_session(self):
        kit = self.repo("kit")
        now = int(time.time())
        rows = [{"path": "/w/live", "branch": "wt/a", "sessions": ["t1"], "merged": True, "last_commit": now},
                {"path": "/w/merged", "branch": "wt/b", "sessions": [], "merged": True, "last_commit": now, "dirty": False},
                {"path": "/w/old", "branch": "wt/c", "sessions": [], "merged": False, "last_commit": now - 30 * 86400, "dirty": True},
                {"path": "/w/fresh", "branch": "wt/d", "sessions": [], "merged": False, "last_commit": now - 86400},
                {"path": "/w/detached", "repo": "/r", "branch": None, "sessions": [], "merged": True, "last_commit": now}]
        write(kit / "tools/worktrees/agent-wt",
              f"import sys, json\nassert sys.argv[1:] == ['status', '--json', '--offline'], sys.argv\nprint(json.dumps({rows!r}))\n")
        ctx = self.ctx(offline=True)
        self.kd.check_worktrees_by_status(ctx, kit)
        self.assertEqual(self.statuses(ctx, "worktrees"), [("warn", "/w/merged"), ("warn", "/w/old"), ("warn", "/w/detached")])
        self.assertEqual(ctx.results[0]["fix"], "agent-wt done /w/merged")
        self.assertEqual(ctx.results[1]["fix"], "check it, then agent-wt done /w/old --force")
        self.assertEqual(ctx.results[2]["fix"], "git -C /r worktree remove /w/detached")
        self.assertIn("last commit 30 days ago, uncommitted changes", ctx.results[1]["detail"])
        write(kit / "tools/worktrees/agent-wt", f"import json\nprint(json.dumps({rows[:1]!r}))\n")
        ctx = self.ctx()
        self.kd.check_worktrees_by_status(ctx, kit)
        self.assertEqual(self.statuses(ctx, "worktrees"), [("ok", "worktrees")])


class GitChecks(Base):
    def clone(self, role):
        origin = self.root / f"{role}-origin.git"
        seed = self.root / f"{role}-seed"
        seed.mkdir()
        git(seed, "init", "-q", "-b", "main")
        write(seed / "README.md", "hi\n")
        git(seed, "add", "-A")
        git(seed, "commit", "-q", "-m", "init")
        git(self.root, "clone", "-q", "--bare", str(seed), str(origin))
        path = self.root / role
        git(self.root, "clone", "-q", str(origin), str(path))
        self.repos[role] = path
        return path, seed, origin

    def test_checkouts(self):
        kit, _, _ = self.clone("kit")
        dot, _, _ = self.clone("dotfiles")
        self.repos["core"] = self.root / "nowhere"
        for offline in (True, False):
            ctx = self.run_check("checkouts", offline=offline)
            self.assertEqual([r["status"] for r in ctx.results], ["ok", "ok", "fail"], offline)
        write(kit / "new.txt", "x\n")
        git(kit, "add", "-A")
        git(kit, "commit", "-q", "-m", "local")
        git(dot, "switch", "-q", "-c", "feature")
        ctx = self.run_check("checkouts")
        by = {r["subject"]: r for r in ctx.results}
        self.assertEqual((by["kit"]["status"], by["kit"]["detail"], by["kit"]["fix"]), ("warn", "1 commits not pushed", f"git -C {kit} push"))
        self.assertEqual(by["dotfiles"]["status"], "fail")
        self.assertIn("on feature, not main", by["dotfiles"]["detail"])

    def test_checkouts_behind_origin(self):
        kit, seed, origin = self.clone("kit")
        write(seed / "more.txt", "x\n")
        git(seed, "add", "-A")
        git(seed, "commit", "-q", "-m", "more")
        git(seed, "push", "-q", str(origin), "main")
        ctx = self.run_check("checkouts")
        self.assertEqual(ctx.results[0]["status"], "warn")
        self.assertIn("origin has commits this checkout lacks", ctx.results[0]["detail"])

    def test_tracking_refs(self):
        kit, _, origin = self.clone("kit")
        git(origin, "branch", "gone", "main")
        git(kit, "fetch", "-q", "origin")
        self.assertEqual(self.run_check("tracking-refs").results[0]["status"], "ok")
        git(origin, "branch", "-D", "gone")
        ctx = self.run_check("tracking-refs")
        self.assertEqual((ctx.results[0]["status"], ctx.results[0]["detail"]), ("warn", "1 refs to deleted branches: origin/gone"))
        self.assertEqual(self.run_check("tracking-refs", offline=True).results, [])


class JobChecks(Base):
    def engine(self, report, code=0):
        """A dotfiles repo whose job engine answers `missed --json --days 7` with this report."""
        dot = self.repos.get("dotfiles") or self.repo("dotfiles")
        write(dot / "herdr-app/jobs/job", "import json, sys\n"
              "assert sys.argv[1:] == ['missed', '--json', '--days', '7'], sys.argv\n"
              f"print(json.dumps({report!r}))\nsys.exit({code})\n")

    def report(self, items=(), offset=None, clock=None):
        return {"ok": True, "days": 7, "jobs": ["client-brief", "session-prep"], "clock": clock, "offset": offset,
                "items": list(items)}

    def test_quiet_records_pass_all_three(self):
        self.engine(self.report())
        ctx = self.ctx()
        self.kd.doctor(ctx, ["jobs-missed", "jobs-outcomes", "jobs-clock"])
        self.assertEqual([r["status"] for r in ctx.results], ["ok", "ok", "ok"])
        self.assertIn("2 jobs, every slot in 7 days", ctx.results[0]["detail"])

    def test_missed_late_skipped_lost_and_the_clock_each_warn(self):
        now = int(time.time())
        items = [{"job": "client-brief", "kind": "missed", "slot": now - 3 * 86400, "detail": "no start within 90 minutes"},
                 {"job": "client-brief", "kind": "skipped", "slot": now - 3600, "detail": "skipped: paused (by demo)"},
                 {"job": "client-brief", "kind": "late", "slot": now - 86400 * 2, "detail": "started 34 min late, at 06:34"},
                 {"job": "session-prep", "kind": "no-completion", "session": "session-prep-1127-1730",
                  "started": now - 4 * 86400, "detail": "session-prep-1127-1730 has no completion line"}]
        offset = {"seconds": 3600, "median": 3651, "samples": 13, "since": now - 24 * 86400}
        self.engine(self.report(items, offset, clock="the time zone changed"))
        ctx = self.ctx()
        self.kd.doctor(ctx, ["jobs-missed", "jobs-outcomes", "jobs-clock"])
        rows = [(r["check"], r["status"], r["subject"]) for r in ctx.results]
        self.assertEqual(rows, [("jobs-missed", "warn", "client-brief")] * 3 + [
            ("jobs-outcomes", "warn", "session-prep"), ("jobs-clock", "warn", "launchd")])
        missed, skipped, late, lost, clock = ctx.results
        self.assertEqual(missed["fix"], "")  # three days ago: nothing to run now
        self.assertEqual(skipped["fix"], "job run client-brief --force, if that run still matters")
        self.assertIn("started 34 min late", late["detail"])
        self.assertIn("session-prep-1127-1730", lost["detail"])
        self.assertEqual(lost["fix"], "hc ls --all shows session-prep-1127-1730 if Herdr still has it")
        self.assertEqual((clock["fix"], clock["detail"][:36]), ("restart the Mac", "scheduled jobs fire 60 min late (med"))

    def test_a_lost_completion_line_whose_agent_wrote_an_outcome_needs_nothing_run(self):
        self.engine(self.report([{"job": "session-prep", "kind": "no-completion", "session": "s1", "started": 1,
                                  "outcome": "ok: two drafts", "detail": "s1 has no completion line"}]))
        r, = self.run_check("jobs-outcomes").results
        self.assertIn('its agent wrote "ok: two drafts" to the outcome file', r["detail"])
        self.assertEqual(r["fix"], "nothing to run: the runner stopped before recording it")

    def test_maintenance_note_warns_only_when_installed_and_last_note_is_old(self):
        notes = self.home / self.kd.MAINTENANCE_NOTES
        notes.mkdir(parents=True)
        self.engine(self.report())  # job not installed: nothing to say
        self.assertEqual(self.run_check("maintenance-note").results, [])
        report = self.report()
        report["jobs"].append("weekly-maintenance-review")
        self.engine(report)
        self.assertEqual(self.run_check("maintenance-note").results[0]["detail"], "no note yet")
        old = time.strftime("%Y-%m-%d", time.localtime(time.time() - 10 * 86400))
        write(notes / f"{old}-weekly-maintenance.md", "note")
        write(notes / "2099-01-01-weekly-context-review.md", "another review")
        r, = self.run_check("maintenance-note").results
        self.assertEqual((r["status"], r["detail"]), ("warn", f"the newest note is from {old}, more than 8 days ago"))
        recent = time.strftime("%Y-%m-%d", time.localtime(time.time() - 2 * 86400))
        write(notes / f"{recent}-weekly-maintenance.md", "note")
        r, = self.run_check("maintenance-note").results
        self.assertEqual((r["status"], r["detail"]), ("ok", f"newest note {recent}"))

    def test_an_engine_that_cannot_answer_warns_once_per_check(self):
        dot = self.repo("dotfiles")
        write(dot / "herdr-app/jobs/job", "import sys\nprint('usage: job ...', file=sys.stderr)\nsys.exit(2)\n")
        ctx = self.ctx()
        self.kd.doctor(ctx, ["jobs-missed", "jobs-clock"])
        self.assertEqual([(r["status"], r["detail"]) for r in ctx.results], [("warn", "usage: job ...")] * 2)

    def test_stale_panes(self):
        now_ms = int(time.time() * 1000)
        terminals = {"terminals": [
            {"address": "t5v", "name": "weekly-voice-review-1113-1530", "state": "live", "status": "done"},
            {"address": "t6", "name": "fresh", "state": "live", "status": "done"},
            {"address": "t7", "name": "mine", "state": "live", "status": "done"},
            {"address": "t8", "name": "busy", "state": "live", "status": "working"},
            {"address": "t9", "machine": "omarchy", "state": "live", "status": "done"}]}
        gets = {"t5v": {"labels": {"job": "weekly-voice-review"}, "status_ms": now_ms - 17 * 86400000,
                        "status": {"state": "done", "msg": "2 rules on a branch"}},
                "t6": {"labels": {"job": "client-brief"}, "status_ms": now_ms - 3600000},
                "t7": {"labels": {}, "status_ms": now_ms - 30 * 86400000}}
        calls = []

        def hc(*args):
            calls.append(args)
            return terminals if args == ("ls",) else gets.get(args[1])
        with mock.patch.object(self.kd, "hc_json", hc):
            ctx = self.run_check("jobs-stale-panes")
        self.assertEqual(self.statuses(ctx, "jobs-stale-panes"), [("warn", "weekly-voice-review-1113-1530 (t5v)")])
        self.assertIn("done for 17 days: 2 rules on a branch", ctx.results[0]["detail"])
        self.assertEqual(ctx.results[0]["fix"], "read it, then run herdr-closeout in t5v")
        self.assertNotIn(("get", "t8"), calls)
        terminals["terminals"] = terminals["terminals"][1:]
        with mock.patch.object(self.kd, "hc_json", hc):
            self.assertEqual(self.statuses(self.run_check("jobs-stale-panes"), "jobs-stale-panes"), [("ok", "job sessions")])
        with mock.patch.object(self.kd, "hc_json", lambda *a: None):  # no hc on this machine
            self.assertEqual(self.run_check("jobs-stale-panes").results, [])


class HooksCheck(Base):
    def install(self, *names, interval=300):
        for name in names:
            write(self.home / f"Library/LaunchAgents/com.parker.hook.{name}.plist",
                  plistlib.dumps({"Label": f"com.parker.hook.{name}", "StartInterval": interval}).decode())

    def log(self, rows):
        write(self.home / ".local/state/parker-jobs/hooks.jsonl", "".join(json.dumps(r) + "\n" for r in rows))

    def checks(self, hook, start, end, step=300, **extra):
        return [{"hook": hook, "ts": t, "ok": True, "duration_ms": 900} | extra for t in range(int(start), int(end), step)]

    def test_a_missing_history_warns_only_when_hooks_are_installed(self):
        self.assertEqual(self.run_check("hooks").results, [])
        self.install("mail-inbox", "new-meetings")
        ctx = self.run_check("hooks")
        self.assertEqual(self.statuses(ctx, "hooks"), [("warn", "hooks.jsonl")])
        self.assertIn("mail-inbox, new-meetings", ctx.results[0]["detail"])

    def test_healthy_hooks_report_their_numbers(self):
        self.install("mail-inbox", "new-meetings")
        now = time.time()
        # Both stop overnight together (the Mac asleep), which is not this hook's gap.
        rows = []
        for hook in ("mail-inbox", "new-meetings"):
            rows += self.checks(hook, now - 2 * 86400, now - 86400 - 8 * 3600) + self.checks(hook, now - 86400, now)
        rows.append({"hook": "mail-inbox", "ts": int(now - 86400 + 30), "ok": False, "error": "DNS"})
        rows.append({"hook": "mail-inbox", "ts": int(now - 86400 + 60), "ok": True, "skipped": "paused"})
        self.log(rows)
        ctx = self.run_check("hooks")
        self.assertEqual(self.statuses(ctx, "hooks"), [("ok", "mail-inbox"), ("ok", "new-meetings")])
        self.assertRegex(ctx.results[0]["detail"], r"^\d+ checks since .+, 1 failed \(0%\), longest gap 8 h from ")

    def test_failures_a_gap_only_one_hook_had_and_a_stopped_hook_warn(self):
        self.install("mail-inbox", "new-meetings")
        now = time.time()
        mail = self.checks("mail-inbox", now - 86400, now - 10 * 3600) + self.checks("mail-inbox", now - 5 * 3600, now)
        meet = self.checks("new-meetings", now - 86400, now - 3600, ok=False, error="Transcript Machine returned HTTP 502")
        self.log(mail + meet)
        ctx = self.run_check("hooks")
        by = {r["subject"]: r for r in ctx.results}
        self.assertEqual(by["mail-inbox"]["status"], "warn")
        self.assertIn("no checks for 5 h from", by["mail-inbox"]["detail"])
        self.assertEqual(by["new-meetings"]["status"], "warn")
        self.assertIn("(100%)", by["new-meetings"]["detail"])
        self.assertIn("last: Transcript Machine returned HTTP 502", by["new-meetings"]["detail"])
        self.assertRegex(by["new-meetings"]["detail"], r"last check 6\d min ago")

    def test_an_installed_hook_with_no_lines_in_the_window_warns(self):
        self.install("mail-inbox")
        self.log([{"hook": "mail-inbox", "ts": int(time.time() - 9 * 86400), "ok": True}])
        ctx = self.run_check("hooks")
        self.assertEqual((ctx.results[0]["status"], ctx.results[0]["detail"]), ("warn", "no checks recorded in 7 days"))


class Main(Base):
    def manifest(self, checks):
        return {"name": "mac", "doctor": {"repos": {k: str(v) for k, v in self.repos.items()}, "checks": checks}}

    def test_text_output_and_exit_code(self):
        self.repo("dotfiles", {"herdr-app/lib/hold-keyboard.js": "v2\n", "herdr-app/mods/a/hold-keyboard.js": "// vendored from dotfiles:herdr-app/lib/hold-keyboard.js\nv1\n"})
        write(self.home / ".local/share/parker-voice/edits.jsonl", "")
        out = io.StringIO()
        with mock.patch.object(self.kd.machine, "manifest", lambda _name=None: self.manifest(["vendored", "feedback"])), \
             mock.patch.dict(os.environ, {"HOME": str(self.home)}), redirect_stdout(out):
            code = self.kd.main(["--offline", "--no-tests"])
        lines = out.getvalue().splitlines()
        self.assertEqual(code, 1)
        self.assertTrue(lines[0].startswith("FAIL  vendored  "))
        self.assertIn("herdr-app/lib/sync", lines[0])
        self.assertEqual(lines[-1], "1 ok, 0 warn, 1 fail")

    def test_json_output_and_only(self):
        self.repo("dotfiles", {"herdr-app/lib/hold-keyboard.js": "v2\n"})
        out = io.StringIO()
        with mock.patch.object(self.kd.machine, "manifest", lambda _name=None: self.manifest(["vendored", "modes"])), \
             mock.patch.dict(os.environ, {"HOME": str(self.home)}), redirect_stdout(out):
            code = self.kd.main(["--json", "--only", "vendored"])
        data = json.loads(out.getvalue())
        self.assertEqual(code, 0)
        self.assertEqual((data["machine"], data["checks"], data["summary"]), ("mac", ["vendored"], {"ok": 1, "warn": 0, "fail": 0}))

    def test_progress_goes_to_stderr_and_quiet_silences_it(self):
        self.repo("dotfiles", {"herdr-app/lib/hold-keyboard.js": "v2\n"})
        for argv, expected in ((["--json", "--offline"], ["kit-doctor: [1/2] vendored", "kit-doctor: [2/2] modes"]),
                               (["--json", "--offline", "--quiet"], [])):
            out, err = io.StringIO(), io.StringIO()
            with mock.patch.object(self.kd.machine, "manifest", lambda _name=None: self.manifest(["vendored", "modes"])), \
                 mock.patch.dict(os.environ, {"HOME": str(self.home)}), redirect_stdout(out), redirect_stderr(err):
                self.kd.main(argv)
            self.assertEqual(err.getvalue().splitlines(), expected)
            self.assertEqual(json.loads(out.getvalue())["checks"], ["vendored", "modes"])

    def test_a_crashing_check_is_a_fail_not_a_crash(self):
        ctx = self.ctx()
        with mock.patch.dict(self.kd.CHECKS, {"modes": lambda c: 1 / 0}):
            summary = self.kd.doctor(ctx, ["modes"])
        self.assertEqual(summary["fail"], 1)
        self.assertIn("ZeroDivisionError", ctx.results[0]["detail"])


if __name__ == "__main__":
    unittest.main()
