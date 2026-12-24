"""Tests for definitions with surface = "roam": what the job engine asks Pi Roam and what it records.

Pi Roam is a fake that answers on a Unix socket in a temp folder, and hc is a fake that says when it is called.
The other side, Panels in a Pi of its own, is tested in pi-roam-panels (test/jobs-open.test.ts).
"""
import json
import os
import socket
import subprocess
import sys
import tempfile
import textwrap
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JOB = ROOT / "jobs/job"


class FakePi:
    """Answers each request with `answer(name, args)`, and keeps what was asked."""

    def __init__(self, folder, answer):
        self.asked, self.answer = [], answer
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.bind(str(folder / "server.sock"))
        self.sock.listen()
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            with conn:
                said = b""
                while not said.endswith(b"\n"):
                    said += conn.recv(65536)
                request = json.loads(said)
                self.asked.append((request["name"], request.get("args")))
                conn.sendall((json.dumps(self.answer(request["name"], request.get("args"))) + "\n").encode())

    def close(self):
        self.sock.close()


def value(answer):
    return {"kind": "answer", "value": answer}


class RoamJobTest(unittest.TestCase):
    def setUp(self):
        # /tmp, because a socket's path may have at most 103 bytes on a Mac.
        self.tmp = Path(tempfile.mkdtemp(prefix="job-roam-", dir="/tmp"))
        self.addCleanup(subprocess.run, ["rm", "-rf", str(self.tmp)])
        for name in ("defs", "repo", "bin", "pi", "state"):
            (self.tmp / name).mkdir()
        self.herdr = self.tmp / "herdr.log"
        for name in ("hc", "herdr-app"):
            (self.tmp / "bin" / name).write_text(f"#!/bin/sh\necho \"{name} $*\" >> {self.herdr}\necho '{{}}'\n")
            (self.tmp / "bin" / name).chmod(0o755)
        self.env = {**os.environ, "JOB_DEFS": str(self.tmp / "defs"), "JOB_STATE_DIR": str(self.tmp / "state"),
                    "JOB_SCHEDULER": "none", "JOB_LAUNCHD_DIR": str(self.tmp / "launchd"), "JOB_POLL_SECONDS": "0.001",
                    "JOB_ROAM_DATA": str(self.tmp / "pi"),
                    "JOB_PATH": f"{self.tmp / 'bin'}:{Path(sys.executable).parent}:/usr/bin:/bin"}
        self.states = [("none", 9e12)]

    def pi(self, open_=None):
        """A Pi Roam whose session answers self.states in turn, the last one again and again."""
        states = iter(self.states)
        last = [self.states[-1]]

        def answer(name, args):
            if name == "panels-job-open":
                return value({"kind": "opened", "session": "s1"}) if open_ is None else open_(args)
            if name == "panels-job-states":
                last[0] = next(states, last[0])
                return value([{"session": "s1", "state": last[0][0], "answeredAt": last[0][1]}])
            return value({"closed": True, "why": None})
        pi = FakePi(self.tmp / "pi", answer)
        self.addCleanup(pi.close)
        return pi

    def write(self, name, body):
        (self.tmp / "defs" / f"{name}.toml").write_text(textwrap.dedent(body))

    def brief(self, more="close_when_done = true", surface='surface = "roam"'):
        self.write("brief", f'repo = "{self.tmp / "repo"}"\nagent = "claude"\nprompt = "Write it."\n{surface}\n{more}\n')

    def job(self, *args, check=True, env=None, stdin=None):
        out = subprocess.run([sys.executable, str(JOB), *args], capture_output=True, text=True, timeout=30,
                             env=self.env | (env or {}), input=stdin)
        if check and out.returncode:
            self.fail(f"job {args}: {out.stderr or out.stdout}")
        return out

    def runs(self):
        path = self.tmp / "state/runs.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    # ---- jobs

    def test_a_run_opens_in_roam_waits_and_archives_after_ok(self):
        self.brief()
        outcome = self.tmp / "state/brief.outcome"
        self.states = [("working", 0), ("needs-you", 0), ("working", 0), ("none", 9e12)]
        pi = self.pi(lambda args: (outcome.write_text("ok: 2 items\n"), value({"kind": "opened", "session": "s1"}))[1])
        out = json.loads(self.job("run", "brief", env={"XPC_SERVICE_NAME": "com.parker.job.brief"}).stdout)
        self.assertEqual((out["session"], out["status"], out["outcome"], out["closed"]), ("s1", "done", "ok: 2 items", True))
        self.assertEqual([name for name, _ in pi.asked],
                         ["panels-job-open", *["panels-job-states"] * 4, "panels-job-close"])
        asked = pi.asked[0][1]
        self.assertEqual({k: asked[k] for k in ("definition", "agent", "name", "perHour", "perDay")},
                         {"definition": "brief", "agent": "claude", "name": "Brief", "perHour": 10, "perDay": 24})
        self.assertEqual(Path(asked["folder"]).resolve(), (self.tmp / "repo").resolve())
        self.assertTrue(asked["task"].startswith("Write it."))
        self.assertIn(str(outcome), asked["task"])
        start, end = self.runs()
        self.assertEqual({k: start[k] for k in ("job", "session", "surface", "expect", "via")},
                         {"job": "brief", "session": "s1", "surface": "roam", "expect": "close", "via": "schedule"})
        self.assertEqual((end["ts"], end["status"], end["outcome"], end["closed"]), (start["ts"], "done", "ok: 2 items", True))
        self.assertFalse(self.herdr.exists(), "nothing opens in Herdr too")

    def test_a_blocked_or_silent_run_stays_open(self):
        self.brief()
        pi = self.pi()
        out = json.loads(self.job("run", "brief").stdout)
        self.assertEqual((out["closed"], out["outcome"].split(":")[0]), (False, "no outcome"))
        self.assertNotIn("panels-job-close", [name for name, _ in pi.asked])

    def test_a_keep_run_is_recorded_and_stays_open(self):
        self.brief('outcome = "keep"')
        pi = self.pi(lambda args: ((self.tmp / "state/brief.outcome").write_text("ok: read it\n"),
                                   value({"kind": "opened", "session": "s1"}))[1])
        out = json.loads(self.job("run", "brief").stdout)
        self.assertEqual((out["outcome"], out["closed"]), ("ok: read it", False))
        self.assertNotIn("panels-job-close", [name for name, _ in pi.asked])

    def test_a_scheduled_run_keeps_asking_under_one_key_while_it_has_to_wait(self):
        self.brief("")
        answers = iter([{"kind": "starting", "step": "x"}, value({"kind": "waiting", "why": "full"})])
        pi = self.pi(lambda args: next(answers, value({"kind": "opened", "session": "s1"})))
        self.job("run", "brief")
        self.assertEqual(len(pi.asked), 3)
        self.assertEqual(len({args["key"] for _, args in pi.asked}), 1)

    def test_a_run_by_hand_says_at_once_that_roam_is_closed(self):
        self.brief()
        out = self.job("run", "brief", "--force", check=False)
        self.assertEqual((out.returncode, json.loads(out.stdout)["why"]), (2, "Pi Roam isn't open"))
        line, = self.runs()
        self.assertEqual((line["session"], line["skipped"]), (None, "Pi Roam isn't open"))
        # Resuming a pause names only what the pause skipped.
        self.job("pause")
        self.assertEqual(json.loads(self.job("resume").stdout)["skipped"], [])

    def test_a_refusal_ends_the_run_with_its_reason(self):
        self.brief()
        self.pi(lambda args: {"kind": "failed", "error": "jobs: no provider"})
        out = self.job("run", "brief", check=False)
        self.assertEqual((out.returncode, json.loads(out.stdout)["why"]), (2, "jobs: no provider"))

    def test_status_asks_the_surface_a_run_was_on(self):
        self.brief()
        lines = [{"job": "brief", "session": "s1", "address": None, "ts": 1795100000, "surface": "roam"}]
        (self.tmp / "state/runs.jsonl").write_text("".join(json.dumps(x) + "\n" for x in lines))
        row, = json.loads(self.job("status").stdout)["jobs"]
        self.assertEqual((row["surface"], row["last"]["state"], row["last"]["address"]), ("roam", "unknown", None))
        self.states = [("needs-you", 0)]
        self.pi()
        row, = json.loads(self.job("status").stdout)["jobs"]
        self.assertEqual((row["last"]["state"], row["last"]["session"]), ("blocked", "s1"))
        self.assertFalse(self.herdr.exists())

    # ---- hooks

    def hook(self, more='surface = "roam"'):
        (self.tmp / "defs/hook.py").write_text("print('{}')\n")
        self.write("mail", f'check = "hook.py"\ninterval = 300\n{more}\n')

    def open(self, key="m1", **kw):
        return self.job("open", "mail", "--key", key, "--title", "Hello", "--folder", str(self.tmp), stdin="Review it.", **kw)

    def test_a_hooks_event_opens_in_roam_with_its_own_limits(self):
        self.hook('surface = "roam"\nmax_per_hour = 4\nmax_per_day = 9\nmodel = "opus"\nthinking = "low"')
        pi = self.pi()
        self.assertEqual(json.loads(self.open().stdout), {"ok": True, "surface": "roam", "session": "s1"})
        self.assertEqual(pi.asked, [("panels-job-open", {
            "definition": "mail", "key": "m1", "name": "Hello", "task": "Review it.", "agent": "claude",
            "folder": str(self.tmp), "perHour": 4, "perDay": 9, "model": "opus", "thinking": "low"})])

    def test_an_event_with_an_ops_project_says_so(self):
        self.hook()
        pi = self.pi()
        self.assertTrue(json.loads(self.job("open", "mail", "--key", "m2", "--title", "Hi", "--folder", str(self.tmp),
                                            "--ops-project=77", stdin="Review it.").stdout)["ok"])
        self.assertEqual(pi.asked[0][1]["opsProject"], "77")

    def test_a_hook_in_herdr_never_reaches_roam(self):
        for more in ("", 'surface = "herdr"'):
            self.hook(more)
            pi = self.pi()
            self.assertEqual(json.loads(self.open().stdout), {"ok": True, "surface": "herdr"})
            self.assertEqual(pi.asked, [])
            pi.close()
            (self.tmp / "pi/server.sock").unlink()

    def test_a_hook_can_say_it_opens_no_session(self):
        self.hook('surface = "none"')
        pi = self.pi()
        row, = json.loads(self.job("status").stdout)["hooks"]
        self.assertEqual((row["surface"], row["title"]), ("none", "Mail"))
        self.assertIn("(opens no session)", self.job("list").stdout)
        out = self.open(check=False)
        self.assertEqual((out.returncode, json.loads(out.stdout)["ok"]), (1, False))
        self.assertEqual(pi.asked, [])
        self.assertFalse(self.herdr.exists())

    def test_an_event_that_has_to_wait_is_no_failure(self):
        self.hook()
        self.assertEqual(json.loads(self.open().stdout), {"ok": False, "waiting": True, "error": "Pi Roam isn't open"})
        self.pi(lambda args: value({"kind": "waiting", "why": "mail opened 10 sessions in the last hour"}))
        out = json.loads(self.open().stdout)
        self.assertEqual((out["waiting"], out["error"]), (True, "mail opened 10 sessions in the last hour"))

    def test_an_older_panels_is_a_failure(self):
        self.hook()
        self.pi(lambda args: {"kind": "unknown", "name": "x"})
        out = self.open(check=False)
        self.assertEqual(out.returncode, 1)
        self.assertIn("too old for jobs", json.loads(out.stdout)["error"])

    def test_the_hooks_script_gets_this_engine(self):
        self.hook()
        (self.tmp / "defs/hook.py").write_text("import json, os\nprint(json.dumps({'ok': True, 'result': os.environ['JOB_ENGINE']}))\n")
        self.assertEqual(json.loads(self.job("check", "mail").stdout)["result"], str(JOB))

    # ---- definitions

    def test_a_definition_that_mixes_surfaces_is_refused(self):
        for more, surface, why in (
                ("", 'surface = "both"', 'surface must be "herdr" or "roam"'),
                ("", 'surface = "none"', "is for hooks"),
                ('model = "opus"', "", 'model only works with surface = "roam"'),
                ("require_visible = true", 'surface = "roam"', "are Herdr's"),
                ("max_per_hour = 31", 'surface = "roam"', "from 1 to 30"),
                ("max_per_day = true", 'surface = "roam"', "from 1 to 200")):
            self.brief(more, surface)
            self.assertIn(why, self.job("run", "brief", check=False).stderr)
        self.write("codex", f'repo = "{self.tmp}"\nagent = "codex"\nprompt = "x"\nsurface = "roam"\n')
        self.assertIn("needs a model", self.job("run", "codex", check=False).stderr)
        self.assertEqual(self.runs(), [])


if __name__ == "__main__":
    unittest.main()
