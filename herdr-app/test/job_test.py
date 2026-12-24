"""Tests for herdr-app/jobs/job: definitions, both schedulers, hooks, pause and per-machine sources.

Run: python3 -m unittest herdr-app/test/job_test.py
Nothing is loaded into launchd or systemd (JOB_SCHEDULER=none) and hc is a fake.
"""
import json
import os
import plistlib
import socket
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JOB = ROOT / "jobs/job"


class JobTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(subprocess.run, ["rm", "-rf", str(self.tmp)])
        self.defs = self.tmp / "defs"
        self.defs.mkdir()
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        bin_ = self.tmp / "bin"
        bin_.mkdir()
        # hc: every call answers an empty object, `get` reports nothing live.
        (bin_ / "hc").write_text("#!/bin/sh\necho '{}'\n")
        (bin_ / "hc").chmod(0o755)
        self.env = {**os.environ, "JOB_DEFS": str(self.defs), "JOB_STATE_DIR": str(self.tmp / "state"),
                    "JOB_SCHEDULER": "none", "JOB_LAUNCHD_DIR": str(self.tmp / "launchd"),
                    "JOB_POLL_SECONDS": "0.01",
                    "JOB_SYSTEMD_DIR": str(self.tmp / "systemd"),
                    "JOB_PATH": f"{bin_}:{Path(sys.executable).parent}:/usr/bin:/bin",
                    "WAYLAND_DISPLAY": ""}

    def write(self, name, body, folder=None):
        path = (folder or self.defs) / f"{name}.toml"
        path.write_text(textwrap.dedent(body))
        return path

    def hook_script(self, name="hook.py", status=None, fail=False):
        """A hook script that records each check and answers status."""
        status = status or {"ok": True, "hooks": [{"last_check": {"ts": 1, "state": "ok", "result": "no new"}}]}
        script = self.defs / name
        script.write_text(textwrap.dedent(f"""\
            import json, sys, pathlib
            if sys.argv[1] == "check":
                pathlib.Path({str(self.tmp / 'checked')!r}).write_text("yes")
                print(json.dumps({{"ok": True, "triggered": 0}}))
            elif sys.argv[1] == "status":
                {"sys.exit('boom')" if fail else f"print(json.dumps({status!r}))"}
            """))
        return script

    def job(self, *args, env=None, check=True):
        out = subprocess.run([sys.executable, str(JOB), *args], capture_output=True, text=True,
                             env={**self.env, **(env or {})})
        if check and out.returncode != 0:
            self.fail(f"job {' '.join(args)} exited {out.returncode}: {out.stderr}")
        return out

    def weekly(self, name="weekly"):
        self.write(name, f"""\
            repo = "{self.repo}"
            agent = "claude"
            prompt = "do it"
            [schedule]
            times = ["05:00", "12:30"]
            weekdays = [1, 7]
            """)

    def hook(self, name="mail-inbox", **kw):
        self.hook_script(**kw)
        self.write(name, """\
            title = "Mail inbox"
            check = "hook.py"
            interval = 300
            """)

    # ---- definitions

    def test_lists_jobs_and_hooks_from_every_source(self):
        other = self.tmp / "other"
        other.mkdir()
        self.weekly()
        self.hook()
        self.write("manual", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\n', folder=other)
        out = self.job("list", env={"JOB_DEFS": f"{self.defs}{os.pathsep}{other}"}).stdout
        self.assertRegex(out, r"weekly\s+job\s+claude\s+05:00, 12:30 days \[1, 7\]")
        self.assertRegex(out, r"mail-inbox\s+hook\s+every 5 min")
        self.assertRegex(out, r"manual\s+job\s+codex\s+manual")

    def test_a_name_defined_twice_is_an_error(self):
        other = self.tmp / "other"
        other.mkdir()
        self.weekly()
        self.weekly_path = self.write("weekly", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n', folder=other)
        out = self.job("list", env={"JOB_DEFS": f"{self.defs}{os.pathsep}{other}"})
        self.assertRegex(out.stdout, r"weekly\s+job\s+broken: 'weekly' is defined twice")

    def test_a_hook_needs_a_real_interval(self):
        self.hook_script()
        self.write("fast", 'check = "hook.py"\ninterval = 5\n')
        # A broken file is listed with its reason, not hidden, and doesn't stop the others.
        self.weekly()
        out = self.job("list").stdout
        self.assertRegex(out, r"fast\s+hook\s+broken: .*at least 60")
        self.assertIn("weekly", out)

    # ---- launchd

    def test_launchd_job_runs_at_each_time_and_weekday(self):
        self.weekly()
        self.job("install", "weekly", env={"JOB_SCHEDULER_FORMAT": "launchd"})
        plist = plistlib.loads((self.tmp / "launchd/com.parker.job.weekly.plist").read_bytes())
        self.assertEqual(plist["ProgramArguments"][-2:], ["run", "weekly"])
        # launchd counts Sunday as 0; job files use 1 = Monday ... 7 = Sunday.
        self.assertEqual(plist["StartCalendarInterval"], [
            {"Hour": 5, "Minute": 0, "Weekday": 1}, {"Hour": 5, "Minute": 0, "Weekday": 0},
            {"Hour": 12, "Minute": 30, "Weekday": 1}, {"Hour": 12, "Minute": 30, "Weekday": 0}])

    def test_launchd_hook_checks_every_interval_through_the_engine(self):
        self.hook()
        self.job("install", "mail-inbox", env={"JOB_SCHEDULER_FORMAT": "launchd"})
        plist = plistlib.loads((self.tmp / "launchd/com.parker.hook.mail-inbox.plist").read_bytes())
        self.assertEqual(plist["Label"], "com.parker.hook.mail-inbox")
        self.assertEqual(plist["ProgramArguments"][-2:], ["check", "mail-inbox"])
        self.assertEqual((plist["StartInterval"], plist["RunAtLoad"]), (300, True))

    # ---- systemd

    def test_systemd_job_timer_uses_calendar_times(self):
        self.weekly()
        self.job("install", "weekly", env={"JOB_SCHEDULER_FORMAT": "systemd"})
        timer = (self.tmp / "systemd/parker-job-weekly.timer").read_text()
        service = (self.tmp / "systemd/parker-job-weekly.service").read_text()
        self.assertIn("OnCalendar=Mon,Sun *-*-* 05:00:00\n", timer)
        self.assertIn("OnCalendar=Mon,Sun *-*-* 12:30:00\n", timer)
        self.assertIn("Persistent=true", timer)
        self.assertIn("WantedBy=timers.target", timer)
        self.assertRegex(service, r"ExecStart=\S+python\S* \S+/jobs/job run weekly\n")
        # The agent session belongs to herdr-core; ending the unit must not kill it.
        self.assertIn("KillMode=process", service)
        self.assertIn("TimeoutStartSec=infinity", service)

    def test_systemd_daily_job_has_no_weekday_prefix(self):
        self.write("daily", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\n[schedule]\ntimes = ["09:00"]\n')
        self.job("install", "daily", env={"JOB_SCHEDULER_FORMAT": "systemd"})
        self.assertIn("OnCalendar=*-*-* 09:00:00\n", (self.tmp / "systemd/parker-job-daily.timer").read_text())

    def test_systemd_hook_timer_repeats_after_each_check(self):
        self.hook()
        self.job("install", "mail-inbox", env={"JOB_SCHEDULER_FORMAT": "systemd"})
        timer = (self.tmp / "systemd/parker-hook-mail-inbox.timer").read_text()
        self.assertIn("OnUnitActiveSec=300", timer)
        self.assertIn("OnActiveSec=10", timer)
        self.assertIn("check mail-inbox", (self.tmp / "systemd/parker-hook-mail-inbox.service").read_text())

    def test_uninstall_removes_both_systemd_units(self):
        self.hook()
        env = {"JOB_SCHEDULER_FORMAT": "systemd"}
        self.job("install", "mail-inbox", env=env)
        self.job("uninstall", "mail-inbox", env=env)
        self.assertEqual(list((self.tmp / "systemd").iterdir()), [])

    def test_a_job_without_a_schedule_cannot_be_installed(self):
        self.write("manual", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n')
        out = self.job("install", "manual", check=False)
        self.assertIn("no [schedule]", out.stderr)

    # ---- status

    def test_status_reports_jobs_hooks_and_what_is_loaded(self):
        self.weekly()
        self.hook()
        self.job("install", "mail-inbox")
        data = json.loads(self.job("status").stdout)
        self.assertTrue(data["ok"])
        job, = data["jobs"]
        self.assertEqual((job["name"], job["loaded"], job["times"], job["weekdays"]), ("weekly", False, ["05:00", "12:30"], [1, 7]))
        hook, = data["hooks"]
        self.assertEqual((hook["name"], hook["title"], hook["interval"], hook["loaded"]), ("mail-inbox", "Mail inbox", 300, True))
        self.assertEqual(hook["last_check"]["result"], "no new")
        self.assertIsNone(hook["error"])

    def test_a_failing_hook_status_shows_its_error_without_hiding_jobs(self):
        self.weekly()
        self.hook(fail=True)
        data = json.loads(self.job("status").stdout)
        self.assertEqual(len(data["jobs"]), 1)
        self.assertIn("hook.py", data["hooks"][0]["error"])

    # ---- running

    def test_check_skips_while_paused_and_runs_with_force(self):
        self.hook()
        self.job("pause", "--by", "demo")
        out = json.loads(self.job("check", "mail-inbox").stdout)
        self.assertEqual(out["result"], "paused")
        self.assertFalse((self.tmp / "checked").exists())
        self.job("check", "mail-inbox", "--force")
        self.assertTrue((self.tmp / "checked").exists())

    def hook_lines(self):
        return [json.loads(line) for line in (self.tmp / "state/hooks.jsonl").read_text().splitlines()]

    def test_each_check_appends_a_dated_private_line_to_hooks_jsonl(self):
        self.hook()
        self.assertFalse((self.tmp / "state/hooks.jsonl").exists())  # no history yet is fine
        self.job("check", "mail-inbox", env={"XPC_SERVICE_NAME": "com.parker.hook.mail-inbox"})
        line, = self.hook_lines()
        self.assertEqual({k: line[k] for k in ("hook", "ok", "via")}, {"hook": "mail-inbox", "ok": True, "via": "schedule"})
        self.assertIsInstance(line["duration_ms"], int)
        self.assertAlmostEqual(line["ts"], __import__("time").time(), delta=60)
        self.assertEqual((self.tmp / "state/hooks.jsonl").stat().st_mode & 0o777, 0o600)
        self.job("pause", "--by", "demo")
        self.job("check", "mail-inbox")
        self.assertEqual({k: self.hook_lines()[-1][k] for k in ("ok", "skipped", "by", "duration_ms")},
                         {"ok": True, "skipped": "paused", "by": "demo", "duration_ms": 0})

    def test_a_failed_check_records_its_error_without_long_urls(self):
        self.hook()
        token = "https://graph.microsoft.com/v1.0/me/mailFolders('inbox')/messages/delta?$deltatoken=" + "x" * 300
        (self.defs / "hook.py").write_text(textwrap.dedent(f"""\
            import json, sys
            print("Graph GET {token} failed: 502", file=sys.stderr)
            print(json.dumps({{"ok": False, "error": "Graph check failed at {token}"}}))
            sys.exit(1)
            """))
        self.assertEqual(self.job("check", "mail-inbox", check=False).returncode, 1)
        line, = self.hook_lines()
        self.assertEqual((line["ok"], line["exit"]), (False, 1))
        self.assertEqual(line["error"], "Graph check failed at graph.microsoft.com")
        self.assertNotIn("deltatoken", (self.tmp / "state/hooks.jsonl").read_text())
        # With nothing usable on stdout, the last stderr line stands in, cut to its host and 200 characters.
        (self.defs / "hook.py").write_text(f"import sys\nprint({'could not reach ' + token + ' '!r} + 'y' * 400, file=sys.stderr)\nsys.exit(3)\n")
        self.job("check", "mail-inbox", check=False)
        err = self.hook_lines()[-1]["error"]
        self.assertTrue(err.startswith("could not reach graph.microsoft.com y"))
        self.assertEqual(len(err), 200)

    def test_hooks_jsonl_keeps_thirty_days(self):
        self.hook()
        state = self.tmp / "state"
        state.mkdir()
        now = int(__import__("time").time())
        old = [{"hook": "mail-inbox", "ts": now - d * 86400, "ok": True} for d in (40, 32, 29, 1)]
        (state / "hooks.jsonl").write_text("".join(json.dumps(x) + "\n" for x in old))
        (state / "hooks.jsonl").chmod(0o644)
        self.job("check", "mail-inbox")
        self.assertEqual([round((now - x["ts"]) / 86400) for x in self.hook_lines()], [29, 1, 0])
        self.assertEqual((state / "hooks.jsonl").stat().st_mode & 0o777, 0o600)

    def test_resume_by_someone_else_keeps_the_pause(self):
        self.job("pause")
        self.assertIsNotNone(json.loads(self.job("resume", "--by", "demo").stdout)["paused"])
        self.assertIsNone(json.loads(self.job("resume").stdout)["paused"])

    def test_run_skips_while_paused(self):
        self.weekly()
        self.job("pause")
        out = json.loads(self.job("run", "weekly").stdout)
        self.assertEqual((out["started"], out["paused"]), (False, True))

    def runs(self):
        path = self.tmp / "state/runs.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def test_a_paused_skip_is_recorded_with_who_paused_and_how_it_started(self):
        self.weekly()
        self.job("pause", "--by", "demo")
        self.job("run", "weekly", env={"XPC_SERVICE_NAME": "com.parker.job.weekly"})
        skip, = self.runs()
        self.assertEqual({k: skip[k] for k in ("job", "session", "address", "skipped", "by", "via")},
                         {"job": "weekly", "session": None, "address": None, "skipped": "paused", "by": "demo", "via": "schedule"})
        # A run by hand (no launchd label) carries no via.
        self.job("run", "weekly")
        self.assertNotIn("via", self.runs()[-1])

    def test_status_keeps_the_last_started_run_after_old_lines_and_a_skip(self):
        # Lines as engines before 27 Nov wrote them (start only), a completion line, then a skip last.
        self.weekly()
        log = self.tmp / "calls.log"
        (self.tmp / "bin/hc").write_text(f"#!/bin/sh\necho \"hc $*\" >> {log}\necho '{{}}'\n")
        state = self.tmp / "state"
        state.mkdir()
        (state / "runs.jsonl").write_text(
            '{"job": "weekly", "session": "weekly-1120-0500", "address": "t1", "ts": 1795000000}\n'
            "not json\n"
            '{"job": "weekly", "session": "weekly-1121-0500", "address": "t2", "ts": 1795100000}\n'
            '{"job": "weekly", "session": "weekly-1121-0500", "address": "t2", "ts": 1795100000, "status": "done", '
            '"turn": 1, "duration": 9, "outcome": "ok: done", "closed": true}\n'
            '{"job": "weekly", "session": null, "address": null, "ts": 1795200000, "skipped": "paused"}\n')
        row, = json.loads(self.job("status").stdout)["jobs"]
        self.assertEqual((row["last"]["session"], row["last"]["ts"]), ("weekly-1121-0500", 1795100000))
        self.assertIn("hc get --json weekly-1121-0500", log.read_text())
        self.assertNotIn("None", log.read_text())

    def test_a_run_records_whether_a_completion_line_is_due(self):
        self.write("brief", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\nclose_when_done = true\n')
        self.write("plain", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n')
        self.fake_session("working")
        self.job("run", "plain")
        self.assertNotIn("expect", self.runs()[0])
        self.fake_session("error")
        self.job("run", "brief")
        self.assertEqual(self.runs()[1]["expect"], "close")

    def test_resume_names_what_the_pause_skipped_and_starts_nothing(self):
        self.weekly()
        self.hook()
        log = self.tmp / "calls.log"
        (self.tmp / "bin/hc").write_text(f"#!/bin/sh\necho \"hc $*\" >> {log}\necho '{{}}'\n")
        self.write_runs([{"job": "weekly", "session": None, "address": None, "ts": 1000, "skipped": "paused"}])  # an older pause
        self.job("pause", "--by", "demo")
        self.job("run", "weekly")
        self.job("check", "mail-inbox")
        self.job("check", "mail-inbox")
        # Another owner's resume lifts nothing and reports nothing.
        self.assertNotIn("skipped", json.loads(self.job("resume", "--by", "someone").stdout))
        out = self.job("resume", "--by", "demo")
        data = json.loads(out.stdout)
        self.assertIsNone(data["paused"])
        self.assertEqual([s["job"] for s in data["skipped"]], ["weekly"])
        self.assertEqual(data["hooks_skipped"], {"mail-inbox": 2})
        self.assertIn("skipped while paused: weekly", out.stderr)
        self.assertIn("job run weekly --force", out.stderr)
        self.assertIn("2 mail-inbox checks", out.stderr)
        self.assertFalse(log.exists())  # no hc call: nothing was started
        self.assertFalse((self.tmp / "checked").exists())

    def test_pause_until_lifts_itself(self):
        out = json.loads(self.job("pause", "--until", "90m").stdout)["paused"]
        self.assertAlmostEqual(out["until"] - out["ts"], 5400, delta=5)
        state = self.tmp / "state/paused"
        state.write_text(json.dumps({"ts": 1, "until": 2}))
        self.assertIsNone(json.loads(self.job("status").stdout)["paused"])
        self.assertFalse(state.exists())
        self.assertIn("--until wants", self.job("pause", "--until", "soon", check=False).stderr)

    def test_pause_until_a_clock_time_is_the_next_one(self):
        out = json.loads(self.job("pause", "--until", "23:59").stdout)["paused"]
        self.assertTrue(0 < out["until"] - out["ts"] <= 86400)

    def fake_session(self, status, turn=1):
        """hc whose run starts t1 and whose get reports this status."""
        get = json.dumps({"state": "live", "status": {"state": status}, "turn": turn})
        (self.tmp / "bin/hc").write_text(f"""#!/bin/sh
case "$1" in
  run) echo '{{"address": "t1"}}' ;;
  get) echo '{get}' ;;
  *) echo '{{}}' ;;
esac
""")

    def test_job_closes_after_codex_reports_startup_idle(self):
        self.write("prep", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\nclose_when_done = true\n')
        (self.tmp / "bin/hc").write_text(f"""#!/bin/sh
case "$1" in
  run) echo '{{"address": "t1"}}' ;;
  wait) echo '{{"status": "done", "reason": "status"}}' ;;
  get)
    if [ -f '{self.tmp}/exited' ]; then
      echo '{{"state": "exited"}}'
    elif [ -f '{self.tmp}/startup-idle' ]; then
      echo 'ok: drafted prep' > '{self.tmp}/state/prep.outcome'
      echo '{{"state": "live", "status": {{"state": "done"}}, "turn": 1}}'
    else
      touch '{self.tmp}/startup-idle'
      echo '{{"state": "live", "status": {{"state": "idle"}}, "turn": 0}}'
    fi ;;
  send) touch '{self.tmp}/exited'; echo '{{}}' ;;
  *) echo '{{}}' ;;
esac
""")
        out = json.loads(self.job("run", "prep").stdout)
        self.assertTrue(out["started"])
        self.assertTrue(out["closed"])
        self.assertEqual(out["outcome"], "ok: drafted prep")
        self.assertTrue((self.tmp / "exited").exists())

    def test_a_slow_start_keeps_watching_and_records_a_completion_line(self):
        # Idle at turn 0 until the start window has passed (the runner records start=slow),
        # then a finished turn a few polls later.
        self.write("prep", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\nclose_when_done = true\n')
        (self.tmp / "bin/hc").write_text(f"""#!/bin/sh
case "$1" in
  run) echo '{{"address": "t1"}}' ;;
  wait) echo '{{"status": "done", "reason": "status"}}' ;;
  get)
    if grep -q '"start": "slow"' '{self.tmp}/state/runs.jsonl' 2>/dev/null; then
      n=$(cat '{self.tmp}/polls' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '{self.tmp}/polls'
    else
      n=0
    fi
    if [ -f '{self.tmp}/exited' ]; then
      echo '{{"state": "exited"}}'
    elif [ $n -gt 3 ]; then
      echo 'ok: drafted prep' > '{self.tmp}/state/prep.outcome'
      echo '{{"state": "live", "status": {{"state": "done"}}, "turn": 1}}'
    else
      echo '{{"state": "live", "status": {{"state": "idle"}}, "turn": 0}}'
    fi ;;
  send) touch '{self.tmp}/exited'; echo '{{}}' ;;
  *) echo '{{}}' ;;
esac
""")
        out = json.loads(self.job("run", "prep").stdout)
        self.assertTrue(out["started"])
        self.assertEqual(out["outcome"], "ok: drafted prep")
        runs = [json.loads(line) for line in (self.tmp / "state/runs.jsonl").read_text().splitlines()]
        self.assertEqual(runs[1].get("start"), "slow")
        self.assertEqual(runs[-1]["outcome"], "ok: drafted prep")
        self.assertTrue(runs[-1]["closed"])

    def test_a_run_that_never_starts_records_why(self):
        self.write("prep", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\nclose_when_done = true\n')
        self.fake_session("idle", turn=0)
        r = self.job("run", "prep", env={"JOB_POLL_SECONDS": "0.0001"}, check=False)
        self.assertEqual(r.returncode, 2)
        self.assertFalse(json.loads(r.stdout)["started"])
        last = json.loads((self.tmp / "state/runs.jsonl").read_text().splitlines()[-1])
        self.assertEqual(last["status"], "not-started")
        self.assertIn("10 minutes", last["outcome"])

    def test_a_slow_start_records_what_the_screen_shows(self):
        # A startup prompt (folder trust, Codex's hook review) holds the first turn back and says why on
        # screen. On 2026-12-08 that cost a session-prep run, and runs.jsonl only said "no outcome".
        self.write("prep", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\nclose_when_done = true\n')
        banner = "".join(f"banner line {i} of the agent's logo and settings\n" for i in range(40))
        (self.tmp / "screen.json").write_text(json.dumps({"complete": True, "how": "screen", "text": (
            banner + "╭──────────╮\n│  Hooks need review  │\n\n 2 hooks changed, see https://example.com/docs/hooks?t=secret\n"
            "> Trust all\n╰──────────╯\n")}))
        hc = f"""#!/bin/sh
case "$1" in
  run) echo '{{"address": "t1"}}' ;;
  read) cat '{self.tmp}/screen.json' ;;
  wait) echo '{{"status": "idle", "reason": "status"}}' ;;
  get)
    if grep -q '"start": "slow"' '{self.tmp}/state/runs.jsonl' 2>/dev/null; then
      n=$(cat '{self.tmp}/polls' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '{self.tmp}/polls'
    else
      n=0
    fi
    if [ $n -gt 3 ] && [ -f '{self.tmp}/answered' ]; then
      echo '{{"state": "live", "status": {{"state": "idle"}}, "turn": 1}}'
    else
      echo '{{"state": "live", "status": {{"state": "idle"}}, "turn": 0}}'
    fi ;;
  *) echo '{{}}' ;;
esac
"""
        (self.tmp / "bin/hc").write_text(hc)
        tail = "Hooks need review | 2 hooks changed, see example.com | > Trust all"
        # Never answered: the slow mark and the not-started line both carry the screen, with the URL cut to its host.
        r = self.job("run", "prep", env={"JOB_POLL_SECONDS": "0.0001"}, check=False)
        self.assertEqual(r.returncode, 2)
        runs = [json.loads(line) for line in (self.tmp / "state/runs.jsonl").read_text().splitlines()]
        shown = runs[1]["screen"]
        self.assertEqual(runs[1]["start"], "slow")
        self.assertTrue(shown.startswith("…") and shown.endswith(tail) and len(shown) == 300, shown)  # the bottom of the screen
        self.assertEqual(runs[-1]["outcome"], f"error: agent did not start a turn in 10 minutes; on screen: {shown}")
        self.assertIn(tail, json.loads(r.stdout)["why"])
        # Answered late, then the turn ends with no outcome line (what happened on 2026-12-08).
        (self.tmp / "state/runs.jsonl").unlink()
        (self.tmp / "answered").touch()
        out = json.loads(self.job("run", "prep").stdout)
        self.assertRegex(out["outcome"], r"^no outcome: session ended with status idle after \d+s, 1 turn, no outcome reported; "
                                         r"the start was slow, with this on screen: …")
        self.assertTrue(out["outcome"].endswith(tail))
        self.assertEqual((self.tmp / "state/prep.outcome").read_text().strip(), out["outcome"])

    def test_a_slow_start_is_not_blamed_for_a_session_that_stopped_turns_later(self):
        self.write("prep", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\nclose_when_done = true\n')
        (self.tmp / "bin/hc").write_text(f"""#!/bin/sh
case "$1" in
  run) echo '{{"address": "t1"}}' ;;
  read) echo '{{"text": "Hooks need review"}}' ;;
  wait) echo '{{"status": "error", "reason": "status"}}' ;;
  get)
    if grep -q '"start": "slow"' '{self.tmp}/state/runs.jsonl' 2>/dev/null; then
      echo '{{"state": "live", "status": {{"state": "working"}}, "turn": 4}}'
    else
      echo '{{"state": "live", "status": {{"state": "idle"}}, "turn": 0}}'
    fi ;;
  *) echo '{{}}' ;;
esac
""")
        out = json.loads(self.job("run", "prep").stdout)
        self.assertRegex(out["outcome"], r"^error: session ended with status error after \d+s, 4 turns, no outcome reported$")

    def test_a_hung_screen_read_does_not_hang_the_run(self):
        self.write("prep", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\nclose_when_done = true\n')
        (self.tmp / "bin/hc").write_text(f"""#!/bin/sh
case "$1" in
  run) echo '{{"address": "t1"}}' ;;
  read) echo "$$" >> '{self.tmp}/reads'; exec sleep 600 ;;
  get) echo '{{"state": "live", "status": {{"state": "idle"}}, "turn": 0}}' ;;
  *) echo '{{}}' ;;
esac
""")
        began = time.time()
        r = self.job("run", "prep", env={"JOB_POLL_SECONDS": "0.0001", "JOB_SCREEN_TIMEOUT": "0.2"}, check=False)
        self.assertEqual(r.returncode, 2)
        self.assertLess(time.time() - began, 30)
        self.assertEqual(len((self.tmp / "reads").read_text().split()), 2)  # both reads were tried and given up on
        last = json.loads((self.tmp / "state/runs.jsonl").read_text().splitlines()[-1])
        self.assertEqual(last["outcome"], "error: agent did not start a turn in 10 minutes")

    def test_a_slow_start_with_no_readable_screen_records_as_before(self):
        self.write("prep", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\nclose_when_done = true\n')
        self.fake_session("idle", turn=0)  # read answers {}, as an older hc would
        self.assertEqual(self.job("run", "prep", env={"JOB_POLL_SECONDS": "0.0001"}, check=False).returncode, 2)
        runs = [json.loads(line) for line in (self.tmp / "state/runs.jsonl").read_text().splitlines()]
        self.assertNotIn("screen", runs[1])
        self.assertEqual(runs[-1]["outcome"], "error: agent did not start a turn in 10 minutes")

    def test_a_session_that_errors_still_records_an_outcome(self):
        self.fake_session("error")
        self.write("brief", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\nclose_when_done = true\n')
        out = json.loads(self.job("run", "brief").stdout)
        self.assertFalse(out["closed"])
        self.assertRegex(out["outcome"], r"^error: session ended with status error after \d+s, 1 turn, no outcome reported$")
        self.assertEqual((self.tmp / "state/brief.outcome").read_text().strip(), out["outcome"])
        runs = [json.loads(l) for l in (self.tmp / "state/runs.jsonl").read_text().splitlines()]
        self.assertEqual(len(runs), 2)
        self.assertEqual(runs[0]["ts"], runs[1]["ts"])
        self.assertEqual({k: runs[1][k] for k in ("status", "turn", "outcome", "closed")},
                         {"status": "error", "turn": 1, "outcome": out["outcome"], "closed": False})

    def test_a_job_without_close_when_done_records_an_outcome_only_on_error(self):
        self.write("plain", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n')
        self.fake_session("working")
        self.job("run", "plain")
        self.assertEqual(len((self.tmp / "state/runs.jsonl").read_text().splitlines()), 1)
        self.fake_session("error")
        self.assertTrue(json.loads(self.job("run", "plain").stdout)["outcome"].startswith("error:"))

    def keep_session(self, blocked_waits=0, outcome="ok: proposed two rules"):
        """hc for a keep run: run starts t1, get reports a working turn, wait answers blocked
        blocked_waits times and then done, after writing the outcome file. Logs every call."""
        log = self.tmp / "calls.log"
        (self.tmp / "bin/hc").write_text(f"""#!/bin/sh
echo "hc $*" >> '{log}'
case "$1" in
  run) echo '{{"address": "t1"}}' ;;
  get) echo '{{"state": "live", "status": {{"state": "working"}}, "turn": 1}}' ;;
  wait)
    n=$(cat '{self.tmp}/waits' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '{self.tmp}/waits'
    if [ $n -le {blocked_waits} ]; then echo '{{"status": "blocked", "reason": "status"}}'
    else echo '{outcome}' > '{self.tmp}/state/review.outcome'; echo '{{"status": "done", "reason": "status"}}'; fi ;;
  *) echo '{{}}' ;;
esac
""")
        return log

    def test_a_keep_job_records_its_outcome_and_leaves_the_session_open(self):
        self.write("review", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "Review it. End with a table."\noutcome = "keep"\n')
        log = self.keep_session(blocked_waits=2)
        out = json.loads(self.job("run", "review").stdout)
        self.assertEqual((out["status"], out["outcome"], out["closed"]), ("done", "ok: proposed two rules", False))
        calls = log.read_text()
        # The prompt asks for the same outcome line as close_when_done, after the job's own ending.
        self.assertIn("End with a table.\n\n## Recording the outcome\n\nAs your very last step, write one line to", calls)
        self.assertIn("leaves this session open for me to review", calls)
        self.assertNotIn("/exit", calls)
        self.assertNotIn("keep --json t1 --off", calls)
        self.assertNotIn("hc rm", calls)
        # It waited out the two blocked answers instead of recording "blocked".
        self.assertEqual((self.tmp / "waits").read_text().strip(), "3")
        start, done = self.runs()
        self.assertEqual(start["expect"], "keep")
        self.assertEqual({k: done[k] for k in ("session", "ts", "status", "outcome", "closed")},
                         {"session": start["session"], "ts": start["ts"], "status": "done",
                          "outcome": "ok: proposed two rules", "closed": False})
        # job status shows the outcome after the pane is gone (hc get reports nothing live now).
        (self.tmp / "bin/hc").write_text("#!/bin/sh\necho '{}'\n")
        row, = json.loads(self.job("status").stdout)["jobs"]
        self.assertEqual((row["keep"], row["outcome"]["text"], row["outcome"]["session"]),
                         (True, "ok: proposed two rules", start["session"]))
        self.assertEqual(row["last"]["state"], "gone")

    def test_a_keep_run_gives_up_on_a_blocked_session_after_its_limit(self):
        self.write("review", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\noutcome = "keep"\n')
        self.keep_session(blocked_waits=10**6)
        out = json.loads(self.job("run", "review", env={"JOB_POLL_SECONDS": "0.000001"}).stdout)
        self.assertEqual(out["status"], "blocked")
        self.assertTrue(out["outcome"].startswith("no outcome: session ended with status blocked"))

    def test_an_outcome_written_after_the_completion_line_shows_in_status(self):
        self.write("review", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\noutcome = "keep"\n')
        state = self.tmp / "state"
        state.mkdir()
        (state / "runs.jsonl").write_text(
            '{"job": "review", "session": "review-1127-1600", "address": "t1", "ts": 1000, "expect": "keep"}\n'
            '{"job": "review", "session": "review-1127-1600", "address": "t1", "ts": 1000, "status": "blocked", '
            '"duration": 60, "outcome": "no outcome: session ended with status blocked", "closed": false}\n')
        row, = json.loads(self.job("status").stdout)["jobs"]
        self.assertEqual((row["outcome"]["text"], row["outcome"]["ts"]), ("no outcome: session ended with status blocked", 1060))
        (state / "review.outcome").write_text("blocked: needs a decision on rule 2\n")
        row, = json.loads(self.job("status").stdout)["jobs"]
        self.assertEqual((row["outcome"]["text"], row["outcome"]["session"]), ("blocked: needs a decision on rule 2", "review-1127-1600"))

    def test_outcome_accepts_only_keep_and_not_with_close_when_done(self):
        self.write("a", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\noutcome = "close"\n')
        self.write("b", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\noutcome = "keep"\nclose_when_done = true\n')
        rows = {r["name"]: r["error"] for r in json.loads(self.job("status").stdout)["jobs"]}
        self.assertIn('can only be "keep"', rows["a"])
        self.assertIn("drop close_when_done", rows["b"])

    # ---- job missed and the clock offset

    @staticmethod
    def slots(times, days, now):
        """Local slots in the last `days`, the way the engine expands a daily schedule."""
        out = set()
        for d in range(days + 1):
            day = time.localtime(now - d * 86400)
            for t in times:
                h, m = (int(x) for x in t.split(":"))
                at = int(time.mktime((day.tm_year, day.tm_mon, day.tm_mday, h, m, 0, 0, 0, -1)))
                if now - days * 86400 <= at <= now:
                    out.add(at)
        return sorted(out)

    def installed_daily(self, name, times, extra=""):
        self.write(name, f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n{extra}[schedule]\ntimes = {json.dumps(times)}\n')
        self.job("install", name, env={"JOB_SCHEDULER_FORMAT": "launchd"})
        plist = self.tmp / f"launchd/com.parker.job.{name}.plist"
        then = time.time() - 30 * 86400
        os.utime(plist, (then, then))  # scheduled long before the window

    def write_runs(self, lines):
        (self.tmp / "state").mkdir(exist_ok=True)
        (self.tmp / "state/runs.jsonl").write_text("".join(json.dumps(x) + "\n" for x in lines))

    def test_missed_lists_missed_late_skipped_and_lost_completion_lines(self):
        times = ["03:00", "09:00", "15:00", "21:00"]
        self.installed_daily("brief", times, extra="close_when_done = true\n")
        self.installed_daily("plain", ["03:00"])
        now = int(time.time())
        slots = self.slots(times, 7, now)
        old = [s for s in slots if s < now - 3 * 3600]
        missed, late, skipped, lost = old[0], old[1], old[2], old[-1]  # lost is after completion lines began
        lines = []
        for s in slots:
            if s in (missed, skipped):
                continue
            ts = s + (40 * 60 if s == late else 60)
            # Old-format start lines (no expect): close_when_done makes the completion line due.
            lines.append({"job": "brief", "session": f"brief-{s}", "address": "t1", "ts": ts})
            if s != lost:
                lines.append({"job": "brief", "session": f"brief-{s}", "address": "t1", "ts": ts, "status": "done", "outcome": "ok"})
        lines.append({"job": "brief", "session": None, "address": None, "ts": skipped + 30, "skipped": "paused", "by": "demo"})
        # A job without close_when_done owes no completion line.
        lines += [{"job": "plain", "session": f"plain-{s}", "address": "t2", "ts": s + 5} for s in self.slots(["03:00"], 7, now)]
        self.write_runs(lines)
        out = self.job("missed", "--json")
        self.assertEqual(out.returncode, 0)
        report = json.loads(out.stdout)
        self.assertEqual((report["jobs"], report["offset"]), (["brief", "plain"], None))
        got = {(i["kind"], i.get("slot") or i.get("started")) for i in report["items"]}
        self.assertEqual(got, {("missed", missed), ("late", late), ("skipped", skipped), ("no-completion", lost + 60)})
        by = {i["kind"]: i for i in report["items"]}
        self.assertNotIn("outcome", by["no-completion"])
        self.assertEqual((by["skipped"]["reason"], by["skipped"]["by"]), ("paused", "demo"))
        self.assertIn("started 40 min late", by["late"]["detail"])
        text = self.job("missed").stdout
        self.assertIn("2 jobs over 7 days: 1 missed, 1 late, 1 skipped, 1 without a completion line", text)

    def test_a_lost_completion_line_names_the_outcome_its_agent_wrote(self):
        self.installed_daily("prep", ["03:00"], extra="close_when_done = true\n")
        now = int(time.time())
        self.write_runs([{"job": "prep", "session": "prep-old", "address": "t1", "ts": now - 5 * 3600, "expect": "close"},
                         {"job": "prep", "session": "prep-new", "address": "t2", "ts": now - 2 * 3600, "expect": "close"}])
        (self.tmp / "state/prep.outcome").write_text("ok: drafted two preps\n")
        items = {i["session"]: i for i in json.loads(self.job("missed", "--json").stdout)["items"] if i["kind"] == "no-completion"}
        self.assertNotIn("outcome", items["prep-old"])  # the file belongs to the latest run only
        self.assertEqual(items["prep-new"]["outcome"], "ok: drafted two preps")
        self.assertIn('its agent wrote "ok: drafted two preps"', items["prep-new"]["detail"])

    def test_missed_skips_slots_before_the_schedule_was_written_and_runs_still_going(self):
        self.installed_daily("brief", ["03:00", "15:00"], extra="close_when_done = true\n")
        os.utime(self.tmp / "launchd/com.parker.job.brief.plist")  # written just now
        self.write_runs([{"job": "brief", "session": "brief-x", "address": "t1", "ts": int(time.time()) - 7200, "expect": "close"}])
        self.fake_session("working")
        self.assertEqual(json.loads(self.job("missed", "--json").stdout)["items"], [])

    def stale(self, now):
        return {"JOB_BOOT_TIME": f"{{ sec = {now - 40 * 86400}, usec = 0 }}", "JOB_ZONE_CHANGED": str(now - 30 * 86400)}

    def test_a_steady_clock_offset_is_reported_once_and_slots_are_judged_against_it(self):
        times = ["04:00", "16:00"]
        self.installed_daily("brief", times)
        now = int(time.time())
        # launchd fires every slot an hour (and a few seconds) late; one of them is 30 minutes later still.
        fired = [s for s in self.slots(times, 7, now) if s + 3600 < now]
        lines = [{"job": "brief", "session": f"b-{s}", "address": "t1", "ts": s + 3600 + (1800 if i == 1 else 20),
                  "via": "schedule"} for i, s in enumerate(fired)]
        self.write_runs(lines)
        report = json.loads(self.job("missed", "--json", env=self.stale(now)).stdout)
        self.assertEqual((report["offset"]["seconds"], report["offset"]["samples"]), (3600, len(fired)))
        self.assertEqual([(i["kind"], i["slot"]) for i in report["items"]], [("late", fired[1])])
        self.assertIn("due", report["items"][0]["detail"])
        text = self.job("missed", env=self.stale(now)).stdout.splitlines()
        self.assertTrue(text[0].startswith("offset: launchd fires jobs 60 min late (median of"))
        self.assertEqual(sum(line.startswith("offset:") for line in text), 1)
        # job status adds the offset to next and keeps the schedule's own time beside it.
        data = json.loads(self.job("status", env=self.stale(now)).stdout)
        row, = data["jobs"]
        self.assertEqual(data["clock_offset"]["seconds"], 3600)
        self.assertIn("restart the Mac", data["clock"])  # a measured offset keeps the warning
        self.assertEqual(row["next"] - row["next_scheduled"], 3600)
        self.assertGreater(row["next"], now)
        self.assertIn(time.strftime("%H:%M", time.localtime(row["next_scheduled"])), times)
        # Without a zone change there is no offset and next is the schedule's time.
        row, = json.loads(self.job("status").stdout)["jobs"]
        self.assertEqual(row["next"], row["next_scheduled"])

    def test_status_warns_when_the_zone_changed_after_boot(self):
        changed = {"JOB_BOOT_TIME": "{ sec = 1000, usec = 0 } Mon", "JOB_ZONE_CHANGED": "2000"}
        self.assertIn("restart the Mac", json.loads(self.job("status", env=changed).stdout)["clock"])
        same = {"JOB_BOOT_TIME": "{ sec = 3000, usec = 0 }", "JOB_ZONE_CHANGED": "2000"}
        self.assertIsNone(json.loads(self.job("status", env=same).stdout)["clock"])

    def test_the_clock_warning_goes_once_fires_since_the_change_are_on_time(self):
        # macOS can rewrite /etc/localtime right after a restart (17:07:48 after a 17:06:14 boot on
        # 2026-12-07). That reads as a zone change after boot, though launchd is on the right clock.
        times = ["04:00", "16:00"]
        self.installed_daily("brief", times)
        now = int(time.time())
        boot = now - 3 * 86400
        env = {"JOB_BOOT_TIME": f"{{ sec = {boot}, usec = 0 }}", "JOB_ZONE_CHANGED": str(boot + 94)}
        fired = sorted(s for s in self.slots(times, 3, now) if boot + 94 < s < now - 60)
        runs = [{"job": "brief", "session": f"b-{s}", "address": "t1", "ts": s + 5, "via": "schedule"} for s in fired]
        # Nothing has fired yet, or only once: the warning stands, because nothing has measured the clock.
        for lines in ([], runs[:1]):
            self.write_runs(lines)
            self.assertIn("restart the Mac", json.loads(self.job("status", env=env).stdout)["clock"])
        # Two fires on time: launchd is on the schedule's clock, so nothing tells Parker to restart.
        self.write_runs(runs)
        self.assertGreaterEqual(len(runs), 2)
        data = json.loads(self.job("status", env=env).stdout)
        self.assertIsNone(data["clock"])
        self.assertIsNone(data["clock_offset"])
        report = json.loads(self.job("missed", "--json", env=env).stdout)
        self.assertIsNone(report["clock"])
        self.assertIsNone(report["offset"])
        self.assertEqual([i for i in report["items"] if i.get("slot") in fired], [])
        text = self.job("missed", env=env).stdout
        self.assertNotIn("restart the Mac", text)
        self.assertNotIn("offset:", text)
        self.assertNotIn("restart the Mac", self.job("list", env=env).stderr)
        # Fires that ran hours late after a sleep don't bring the warning back, though they move the median.
        woke = [{"job": "brief", "session": f"w-{i}", "address": "t1", "ts": fired[0] + 3 * 3600 + i, "via": "schedule"}
                for i in range(5)]
        self.write_runs(runs[:2] + woke)
        data = json.loads(self.job("status", env=env).stdout)
        self.assertIsNone(data["clock"])
        self.assertIsNone(data["clock_offset"])

    def test_runs_started_by_hand_do_not_clear_the_clock_warning(self):
        # A run from the panel or `job run` near a slot says nothing about the zone launchd is on.
        times = ["04:00", "16:00"]
        self.installed_daily("brief", times)
        now = int(time.time())
        boot = now - 3 * 86400
        env = {"JOB_BOOT_TIME": f"{{ sec = {boot}, usec = 0 }}", "JOB_ZONE_CHANGED": str(boot + 94)}
        fired = sorted(s for s in self.slots(times, 3, now) if boot + 94 < s < now - 60)
        self.assertGreaterEqual(len(fired), 2)
        self.write_runs([{"job": "brief", "session": f"b-{s}", "address": "t1", "ts": s + 5} for s in fired])
        self.assertIn("restart the Mac", json.loads(self.job("status", env=env).stdout)["clock"])

    def test_fires_minutes_off_their_slots_do_not_clear_the_clock_warning(self):
        # launchd catching up a slept-through slot fires at wake, wherever that falls.
        times = ["04:00", "16:00"]
        self.installed_daily("brief", times)
        now = int(time.time())
        boot = now - 3 * 86400
        env = {"JOB_BOOT_TIME": f"{{ sec = {boot}, usec = 0 }}", "JOB_ZONE_CHANGED": str(boot + 94)}
        fired = sorted(s for s in self.slots(times, 3, now) if boot + 94 < s < now - 600)
        self.assertGreaterEqual(len(fired), 2)
        self.write_runs([{"job": "brief", "session": f"b-{s}", "address": "t1", "ts": s + 300, "via": "schedule"} for s in fired])
        self.assertIn("restart the Mac", json.loads(self.job("status", env=env).stdout)["clock"])

    def test_the_cleared_clock_warning_stays_cleared_after_a_quiet_week(self):
        times = ["04:00", "16:00"]
        self.installed_daily("brief", times)
        now = int(time.time())
        boot = now - 12 * 86400
        env = {"JOB_BOOT_TIME": f"{{ sec = {boot}, usec = 0 }}", "JOB_ZONE_CHANGED": str(boot + 94)}
        old = sorted(s for s in self.slots(times, 12, now) if boot + 94 < s < now - 8 * 86400)
        self.assertGreaterEqual(len(old), 2)
        self.write_runs([{"job": "brief", "session": f"b-{s}", "address": "t1", "ts": s + 5, "via": "schedule"} for s in old])
        self.assertIsNone(json.loads(self.job("status", env=env).stdout)["clock"])

    def test_run_and_check_refuse_the_other_kind(self):
        self.weekly()
        self.hook()
        self.assertIn("is a hook", self.job("run", "mail-inbox", check=False).stderr)
        self.assertIn("is a job", self.job("check", "weekly", check=False).stderr)

    # ---- machines

    def test_each_machine_sees_only_its_own_jobs(self):
        env = {k: v for k, v in self.env.items() if k != "JOB_DEFS"}
        home = self.tmp / "home"
        kit_defs = home / "Documents/internal/repos/parker-agent-kit/jobs/defs"
        kit_defs.mkdir(parents=True)
        (kit_defs / "client-brief.toml").write_text(f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n')
        (home / "dotfiles").symlink_to(ROOT.parent)

        def listed(machine):
            out = subprocess.run([sys.executable, str(JOB), "list"], capture_output=True, text=True,
                                 env={**env, "PARKER_MACHINE": machine, "HOME": str(home)})
            self.assertEqual(out.returncode, 0, out.stderr)
            return out.stdout
        self.assertIn("client-brief", listed("mac"))
        self.assertNotIn("dotfiles-check", listed("mac"))
        self.assertIn("dotfiles-check", listed("omarchy"))
        self.assertNotIn("client-brief", listed("omarchy"))

    # ---- review fixes

    def test_schedules_name_the_engine_in_home_dotfiles_not_this_checkout(self):
        self.weekly()
        out = self.job("unit", "weekly", env={"JOB_SCHEDULER_FORMAT": "systemd", "HOME": str(self.tmp)}).stdout
        self.assertIn(f"{self.tmp}/dotfiles/herdr-app/jobs/job run weekly", out)

    def test_real_installs_refuse_to_run_from_another_checkout(self):
        self.weekly()
        # HOME has no dotfiles, so this checkout isn't ~/dotfiles; it must stop before writing anything.
        out = self.job("install", "weekly", env={"JOB_SCHEDULER": "launchd", "HOME": str(self.tmp)}, check=False)
        self.assertIn("run this from ~/dotfiles", out.stderr)
        self.assertFalse((self.tmp / "launchd").exists())

    def test_refresh_rewrites_old_schedules_and_reports_with_exit_codes(self):
        self.weekly()
        self.hook()
        self.job("install", "weekly")
        self.job("install", "mail-inbox")
        plist = self.tmp / "launchd/com.parker.job.weekly.plist"
        if plist.exists():  # macOS format; on Linux the systemd files are checked instead
            plist.write_bytes(plist.read_bytes().replace(b"run", b"old"))
        else:
            unit = self.tmp / "systemd/parker-job-weekly.service"
            unit.write_text(unit.read_text().replace("run weekly", "old weekly"))
        self.assertEqual(self.job("refresh", "--check", check=False).returncode, 3)
        self.assertIn("rewrote the job schedule for weekly", self.job("refresh").stdout)
        self.assertEqual(self.job("refresh", "--check", check=False).returncode, 0)

    def test_refresh_keeps_going_past_a_broken_definition(self):
        self.weekly()
        self.write("aaa-broken", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n[schedule]\ntimes = ["01:00"]\n')
        self.job("install", "aaa-broken")
        self.job("install", "weekly")
        (self.defs / "aaa-broken.toml").write_text('repo = "/nonexistent"\nagent = "claude"\nprompt = "x"\n[schedule]\ntimes = ["01:00"]\n')
        out = self.job("refresh", "--check", check=False)
        self.assertEqual(out.returncode, 4)
        self.assertIn("aaa-broken", out.stderr)

    def test_status_shows_a_broken_definition_on_its_own_row(self):
        self.weekly()
        self.write("gone", 'repo = "/nonexistent"\nagent = "claude"\nprompt = "x"\n')
        data = json.loads(self.job("status").stdout)
        rows = {r["name"]: r for r in data["jobs"]}
        self.assertIsNone(rows["weekly"]["error"])
        self.assertIn("not a folder", rows["gone"]["error"])

    def test_a_broken_hook_can_still_be_turned_off(self):
        self.hook()
        self.job("install", "mail-inbox", env={"JOB_SCHEDULER_FORMAT": "systemd"})
        (self.defs / "hook.py").unlink()
        self.job("uninstall", "mail-inbox", env={"JOB_SCHEDULER_FORMAT": "systemd"})
        self.assertEqual(list((self.tmp / "systemd").iterdir()), [])

    def test_malformed_files_become_broken_rows_not_crashes(self):
        self.weekly()
        self.write("badtime", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n[schedule]\ntimes = ["7"]\n')
        self.write("nofile", f'repo = "{self.repo}"\nagent = "claude"\nprompt_file = "missing.md"\n')
        self.hook_script()
        self.write("badinterval", 'check = "hook.py"\ninterval = "abc"\n')
        self.write("unparsable", 'repo = [\n')
        data = json.loads(self.job("status").stdout)
        errors = {r["name"]: r["error"] for r in data["jobs"] + data["hooks"]}
        self.assertIsNone(errors["weekly"])
        self.assertIn("HH:MM", errors["badtime"])
        self.assertIn("missing.md", errors["nofile"])
        self.assertIn("badinterval", errors)
        self.assertIn("can't read", errors["unparsable"])

    def test_a_turned_on_job_that_lost_its_schedule_is_stale_not_failed(self):
        self.weekly()
        self.job("install", "weekly")
        self.write("weekly", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\n')
        out = self.job("refresh", "--check", check=False)
        self.assertEqual(out.returncode, 3)
        self.assertIn("has no [schedule] now (job uninstall weekly)", out.stdout)

    def test_a_schedule_whose_definition_changed_kind_is_stale_and_uninstall_removes_it(self):
        self.weekly()
        env = {"JOB_SCHEDULER_FORMAT": "systemd"}
        self.job("install", "weekly", env=env)
        self.hook_script()
        self.write("weekly", 'check = "hook.py"\ninterval = 300\n')
        out = self.job("refresh", "--check", env=env, check=False)
        self.assertEqual(out.returncode, 3)
        self.assertIn("defined as a hook now", out.stdout)
        self.job("uninstall", "weekly", env=env)
        self.assertEqual(list((self.tmp / "systemd").iterdir()), [])

    def test_a_hook_status_that_is_not_an_object_stays_on_its_row(self):
        self.weekly()
        self.hook(status=1)
        data = json.loads(self.job("status").stdout)
        self.assertIn("answered badly", data["hooks"][0]["error"])
        self.assertEqual(len(data["jobs"]), 1)

    def test_an_unparsable_definition_can_still_be_turned_off(self):
        self.hook()
        env = {"JOB_SCHEDULER_FORMAT": "systemd"}
        self.job("install", "mail-inbox", env=env)
        (self.defs / "mail-inbox.toml").write_text("check = [\n")
        self.job("uninstall", "mail-inbox", env=env)
        self.assertEqual(list((self.tmp / "systemd").iterdir()), [])

    def fake_herdr(self, spaces, *, ls_exit=0, tab_reply=None, agent_status="working", open_on_launch=False):
        """Fake hc and herdr-app that log their arguments; run reports a working agent."""
        log = self.tmp / "calls.log"
        bin_ = self.tmp / "bin"
        (bin_ / "hc").write_text(f"""#!/bin/sh
echo "hc $*" >> {log}
case "$1" in
  run) echo '{{"address": "t1"}}' ;;
  get) echo '{{"state": "live", "status": {{"state": "{agent_status}"}}, "turn": 1}}' ;;
  *) echo '{{}}' ;;
esac
""")
        ready = self.tmp / "app-ready"
        readiness = f'test -e "{ready}" || exit 1' if open_on_launch else ""
        (bin_ / "herdr-app").write_text(f"""#!/bin/sh
echo "herdr-app $*" >> {log}
case "$1 $2" in
  "ls "*) {readiness + ";" if readiness else ""} echo '{json.dumps({"spaces": spaces})}'; exit {ls_exit} ;;
  "do space.new") echo '{{"space": "spNEW", "tab": "tbSHELL", "terminal": "t9"}}' ;;
  "do tab.new") echo '{json.dumps(tab_reply or {})}' ;;
  *) echo '{{"ok": true}}' ;;
esac
""")
        (bin_ / "herdr-app").chmod(0o755)
        (bin_ / "systemd-run").write_text(f"""#!/bin/sh
echo "systemd-run $*" >> {log}
touch "{ready}"
""")
        (bin_ / "systemd-run").chmod(0o755)
        return log

    def test_a_job_without_a_space_goes_in_a_new_jobs_space_and_its_shell_tab_closes(self):
        log = self.fake_herdr(spaces=[])
        self.write("manual", f'repo = "{self.repo}"\nagent = "codex"\nprompt = "x"\n')
        self.assertTrue(json.loads(self.job("run", "manual").stdout)["started"])
        calls = log.read_text()
        self.assertIn('space.new {"name": "Jobs"', calls)
        self.assertIn("--label herdr.space=spNEW", calls)
        self.assertIn('tab.close {"id": "tbSHELL", "confirmed": true}', calls)

    def test_a_job_starts_its_agent_with_the_herdr_plugin(self):
        log = self.fake_herdr(spaces=[{"id": "sp1", "name": "Jobs", "tabs": []}])
        surface = self.tmp / "bin/agent-surface"
        surface.write_text("""#!/bin/sh
[ "$1" = env ] && echo "[\\"MARK=$2\\"]" || echo "[\\"--flag-for\\", \\"$2-$4\\"]"
""")
        surface.chmod(0o755)
        for agent, start in (("claude", "claude"), ("codex", "codex --no-daemon")):
            with self.subTest(agent=agent):
                self.write(f"with-{agent}", f'repo = "{self.repo}"\nagent = "{agent}"\nprompt = "do it"\n')
                self.job("run", f"with-{agent}")
                self.assertIn(f"env MARK={agent} {start} --flag-for {agent}-herdr do it", log.read_text())

    def test_a_job_goes_in_its_named_space_when_it_exists(self):
        log = self.fake_herdr(spaces=[{"id": "spVAULT", "name": "devclarity-vault", "tabs": []}])
        self.write("vault", f'repo = "{self.repo}"\nagent = "claude"\nprompt = "x"\nspace = "devclarity-vault"\n')
        self.job("run", "vault")
        calls = log.read_text()
        self.assertIn("--label herdr.space=spVAULT", calls)
        self.assertNotIn("space.new", calls)

    def visible_job(self, name="visible", extra=""):
        body = textwrap.dedent(f"""\
            repo = "{self.repo}"
            agent = "codex"
            space = "Jobs"
            tab = "Visible job"
            require_visible = true
            prompt = "do the job"
            """)
        self.write(name, body + extra)

    def test_visible_job_without_local_space_or_app_stops_before_launch(self):
        self.visible_job()
        for ls_exit, error in [(1, "Herdr app unavailable"), (0, "local Herdr space 'Jobs' unavailable")]:
            with self.subTest(ls_exit=ls_exit):
                log = self.fake_herdr([{"id": "spREMOTE", "name": "Jobs", "machine": "mac"}], ls_exit=ls_exit)
                log.write_text("")
                out = self.job("run", "visible", "--force", check=False)
                self.assertNotEqual(out.returncode, 0)
                self.assertIn(error, out.stderr)
                self.assertEqual(log.read_text().splitlines(), ["herdr-app ls"])

    def test_visible_job_sends_only_after_idle_and_placement_readback(self):
        self.visible_job()
        tab = {"id": "tb1", "name": "Visible job", "terminals": [{"terminal": "t1"}]}
        log = self.fake_herdr([{"id": "sp1", "name": "Jobs", "tabs": [tab]}],
                              tab_reply={"tab": "tb1", "terminal": "t1"}, agent_status="idle")
        out = json.loads(self.job("run", "visible").stdout)
        self.assertEqual((out["started"], out["address"]), (True, "t1"))
        calls = log.read_text().splitlines()
        self.assertEqual(json.loads(calls[1].split("tab.new ", 1)[1]), {
            "space": "sp1", "name": "Visible job", "folder": str(self.repo.resolve()),  # macOS /var is a link to /private/var
            "argv": ["codex", "--no-daemon"], "focus": False,
        })
        self.assertEqual(calls[2:6], ["hc wait --json t1 --timeout 30", "hc get --json t1",
                                      "herdr-app ls", "hc send --json --if idle t1 do the job"])
        row, = json.loads(self.job("status").stdout)["jobs"]
        self.assertEqual(row["last"]["session"], "t1")

    @unittest.skipUnless(sys.platform.startswith("linux"), "starts Herdr from a Linux graphical session")
    def test_visible_job_reopens_herdr_before_it_creates_a_tab(self):
        self.visible_job()
        tab = {"id": "tb1", "name": "Visible job", "terminals": [{"terminal": "t1"}]}
        log = self.fake_herdr([{"id": "sp1", "name": "Jobs", "tabs": [tab]}],
                              tab_reply={"tab": "tb1", "terminal": "t1"}, agent_status="idle",
                              open_on_launch=True)
        with socket.socket(socket.AF_UNIX) as wayland:
            wayland.bind(str(self.tmp / "wayland-test"))
            out = self.job("run", "visible", env={"XDG_RUNTIME_DIR": str(self.tmp),
                                                "WAYLAND_DISPLAY": "wayland-test"})
        self.assertTrue(json.loads(out.stdout)["started"])
        calls = log.read_text().splitlines()
        self.assertEqual(calls[0], "herdr-app ls")
        self.assertEqual(calls[1], "systemd-run --user --collect --unit=parker-herdr-jobs-app "
                                  f"--property=Type=exec -- {self.tmp / 'bin/herdr-app'}")
        self.assertEqual(calls[2], "herdr-app ls")
        self.assertIn("herdr-app do tab.new", calls[3])
        self.assertIn("hc send --json --if idle t1 do the job", calls[7])

    def test_finance_jobs_opt_in_to_automatic_review_in_the_visible_tab(self):
        tab = {"id": "tb1", "name": "Visible job", "terminals": [{"terminal": "t1"}]}
        log = self.fake_herdr([{"id": "sp1", "name": "Jobs", "tabs": [tab]}],
                              tab_reply={"tab": "tb1", "terminal": "t1"}, agent_status="idle")
        for name in ("household-budget", "weekly-finances"):
            with self.subTest(name=name):
                self.visible_job(name, extra="approve_for_me = true\n")
                log.write_text("")
                self.job("run", name)
                calls = log.read_text().splitlines()
                launch = json.loads(calls[1].split("tab.new ", 1)[1])
                self.assertEqual(launch["argv"], ["codex", "--no-daemon", "--approve-for-me"])
                self.assertNotIn("task", launch)
                self.assertEqual(calls[4:6], ["herdr-app ls", "hc send --json --if idle t1 do the job"])

    def test_automatic_review_rejects_invalid_type_agent_visibility_or_job(self):
        log = self.fake_herdr([])
        for name, agent, visible, option, error in [
            ("weekly-finances", "codex", "true", '"true"', "must be a boolean"),
            ("weekly-finances", "codex", "true", "1", "must be a boolean"),
            ("weekly-finances", "claude", "true", "true", "only supported for visible Codex jobs"),
            ("weekly-finances", "codex", "false", "true", "only supported for visible Codex jobs"),
            ("other", "codex", "true", "true", "only supported for visible Codex jobs"),
        ]:
            with self.subTest(name=name, agent=agent, visible=visible, option=option):
                self.write(name, f"""\
                    repo = "{self.repo}"
                    agent = "{agent}"
                    require_visible = {visible}
                    approve_for_me = {option}
                    prompt = "do the job"
                    """)
                out = self.job("run", name, check=False)
                self.assertNotEqual(out.returncode, 0)
                self.assertIn(error, out.stderr)
                self.assertFalse(log.exists())

    def test_visible_job_withholds_prompt_on_creation_placement_or_startup_failure(self):
        self.visible_job()
        tab = {"id": "tb1", "name": "Visible job", "terminals": [{"terminal": "t1"}]}
        reply = {"tab": "tb1", "terminal": "t1"}
        for tabs, tab_reply, error, kill in [
            ([], None, "did not confirm tab creation", False),
            ([{**tab, "name": "Other tab"}], reply, "could not verify placement", True),
            ([tab], reply, "agent did not become idle", False),
        ]:
            with self.subTest(error=error):
                log = self.fake_herdr([{"id": "sp1", "name": "Jobs", "tabs": tabs}],
                                      tab_reply=tab_reply, agent_status="blocked")
                log.write_text("")
                out = self.job("run", "visible", check=False)
                self.assertNotEqual(out.returncode, 0)
                self.assertIn(error, out.stderr)
                calls = log.read_text()
                self.assertNotIn("do the job", calls)
                self.assertNotIn("hc run", calls)
                self.assertEqual("hc kill --json t1" in calls, kill)

    @unittest.skipIf(sys.version_info < (3, 11), "loads the engine in-process, which needs tomllib (run under /opt/homebrew/bin/python3)")
    def test_systemd_words_escape_percent_and_dollar(self):
        sys.path.insert(0, str(ROOT))
        import importlib.machinery, importlib.util
        loader = importlib.machinery.SourceFileLoader("job_engine", str(JOB))
        spec = importlib.util.spec_from_loader("job_engine", loader)
        engine = importlib.util.module_from_spec(spec)
        loader.exec_module(engine)
        self.assertEqual(engine.systemd_arg("PATH=/a b", exec_word=False), '"PATH=/a b"')
        self.assertEqual(engine.systemd_arg("50%$x"), "50%%$$x")
        self.assertEqual(engine.systemd_arg("$x", exec_word=False), "$x")
        self.assertEqual(engine.systemd_arg('say "hi"'), '"say \\"hi\\""')

if __name__ == "__main__":
    unittest.main()
