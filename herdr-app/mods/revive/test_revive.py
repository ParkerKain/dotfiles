import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("revive", Path(__file__).with_name("revive.py"))
revive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(revive)


def wrapped(*argv):
    return ["/bin/zsh", "-lic", '\"$@\"; exec \"$0\" -li', "/bin/zsh", *argv]


FLAGS = {"claude": ["--settings", '{"env":{"AGENT_SURFACE":"herdr","AGENT_HARNESS":"claude"},"enabledPlugins":{"p@k":true}}'],
         "codex": ["-c", "plugins.parker-herdr@parker-kit.enabled=true"]}


class ReviveTests(unittest.TestCase):
    def setUp(self):
        # The kit's agent-surface may be installed on this machine. These tests expect plain commands.
        flags = patch.object(revive, "surface_flags", return_value=[])
        flags.start()
        self.addCleanup(flags.stop)

    def test_a_resumed_session_gets_the_herdr_plugin(self):
        for kind, expected in [("claude", ["claude", *FLAGS["claude"], "--resume", "matched-id"]),
                               ("codex", ["codex", "--no-daemon", *FLAGS["codex"], "resume", "matched-id"])]:
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as home, \
                    patch.object(revive, "surface_flags", side_effect=FLAGS.get):
                self.assertEqual(self.resume_plan(kind, {}, home)["argv"], expected)

    def test_launch_flags_are_not_read_as_a_prompt(self):
        for kind, flags in FLAGS.items():
            with self.subTest(kind=kind):
                self.assertEqual(revive.launch_argv({"argv": wrapped(kind, *flags)}), [kind])
                self.assertEqual(revive.launch_argv({"argv": [kind, *flags, "Do it"]}), [kind, "Do it"])
                self.assertEqual(revive.launch_argv({"argv": ["env", "PATH=/bin", "AGENT_HARNESS=x", kind, *flags, "a=b"]}), [kind, "a=b"])

    def test_prompt_mentions_other_agent(self):
        for argv, expected in [
            (["codex", "--no-daemon", "Compare Claude Code and Codex"], "codex"),
            (["claude", "Compare codex and Claude Code"], "claude"),
        ]:
            for command in (argv, wrapped(*argv)):
                with self.subTest(command=command):
                    self.assertEqual(revive.kind_of({"agent": "zsh"}, {"argv": command}, []), expected)

    def test_reported_agent_overrides_screen_and_title(self):
        for agent, expected in [("codex", "codex"), ("claude-code", "claude")]:
            with self.subTest(agent=agent):
                info = {"argv": ["/bin/zsh"], "cwd": "/work", "title": "Task | work"}
                self.assertEqual(revive.kind_of({"agent": agent}, info, ["✻ old Claude screen"]), expected)

    def test_executable_overrides_screen(self):
        info = {"argv": ["/usr/local/bin/codex", "--no-daemon"]}
        self.assertEqual(revive.kind_of({"agent": "zsh"}, info, ["✻ old Claude screen"]), "codex")

    def test_shell_prompt_does_not_become_agent(self):
        info = {"argv": ["/bin/sh", "-c", "echo claude and codex"]}
        self.assertEqual(revive.kind_of({"agent": "sh"}, info, []), "shell")

    def test_title_and_screen_fallbacks(self):
        self.assertEqual(revive.kind_of({"agent": "zsh"}, {"cwd": "/work", "title": "Task | work"}, []), "codex")
        self.assertEqual(revive.kind_of({"agent": "zsh"}, {}, ["✻ Working"]), "claude")
        self.assertIsNone(revive.kind_of({}, {}, []))

    def test_codex_lookup_uses_prompt_after_no_daemon(self):
        with tempfile.TemporaryDirectory() as home:
            folder = Path(home) / ".codex/sessions/2026/11/15"
            folder.mkdir(parents=True)
            # The CLI flag is absent from the rollout. Only the prompt identifies it.
            (folder / "rollout-matching.jsonl").write_text(
                json.dumps({"payload": {"id": "matching-id", "cwd": "/work"}}) + "\n" +
                json.dumps({"prompt": "Compare Claude Code and Codex"}) + "\n"
            )
            (folder / "rollout-other.jsonl").write_text(
                json.dumps({"payload": {"id": "other-id", "cwd": "/work"}}) + "\n"
            )
            for argv in (["codex", "--no-daemon", "Compare Claude Code and Codex"], wrapped("codex", "--no-daemon", "Compare Claude Code and Codex")):
                with self.subTest(argv=argv), patch.object(revive, "HOME", home):
                    info = {"argv": argv, "cwd": "/work", "created_ms": 1794741233587, "finished_ms": 1794767182263}
                    self.assertEqual(revive.codex_session(info), "matching-id")

    def test_repeated_revive_keeps_session_id(self):
        sid = "019abcde-1234-1234-1234-123456789abc"
        self.assertEqual(revive.codex_session({"argv": wrapped("codex", "--no-daemon", "resume", sid)}), sid)

    def test_resume_plan_preserves_codex_and_no_daemon(self):
        for sid in ("matching-id", None):
            info = {"argv": wrapped("codex", "--no-daemon", "Compare Claude Code and Codex")}
            terms = {"terminals": [{"address": "t1", "agent": "zsh"}]}
            with self.subTest(sid=sid), patch.object(revive, "hc", side_effect=[json.dumps(info), json.dumps(terms)]), patch.object(revive, "read_screen", return_value=[]), patch.object(revive, "codex_session", return_value=sid), contextlib.redirect_stdout(io.StringIO()) as output:
                revive.cmd_resume("t1")
            expected = ["codex", "--no-daemon", "resume"] + ([sid] if sid else [])
            self.assertEqual(json.loads(output.getvalue())["argv"], expected)

    def resume_plan(self, kind, labels, home, matched="matched-id"):
        """cmd_resume for one finished terminal, with prompt matching stubbed to `matched`."""
        argv = ["claude"] if kind == "claude" else ["codex", "--no-daemon"]
        info = {"argv": wrapped(*argv), "cwd": "/term", "labels": labels}
        terms = {"terminals": [{"address": "t1", "agent": kind}]}
        with patch.object(revive, "HOME", home), patch.object(revive, "hc", side_effect=[json.dumps(info), json.dumps(terms)]), \
                patch.object(revive, "read_screen", return_value=[]), \
                patch.object(revive, "claude_session", return_value=matched), patch.object(revive, "codex_session", return_value=matched), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            revive.cmd_resume("t1")
        return json.loads(output.getvalue())

    def transcript(self, home, kind, sid):
        if kind == "claude":
            path = Path(home) / ".claude/projects/-work" / f"{sid}.jsonl"
        else:
            path = Path(home) / ".codex/sessions/2026/12/09" / f"rollout-2026-12-09T06-00-00-{sid}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("{}\n")

    def test_resume_uses_the_session_the_hook_recorded(self):
        sid = "5a8e8ac7-5817-4b66-ae50-d4074c5313d5"
        for kind, key in [("claude", "agent.session"), ("codex", "agent.session"), ("claude", "diagnose-session")]:
            with self.subTest(kind=kind, key=key), tempfile.TemporaryDirectory() as home:
                self.transcript(home, kind, sid)
                labels = {key: json.dumps({"id": sid, "agent": kind, "cwd": home})}
                plan = self.resume_plan(kind, labels, home)
                self.assertEqual(plan["argv"][-1], sid)

    def test_a_label_that_does_not_fit_falls_back_to_prompt_matching(self):
        sid = "5a8e8ac7-5817-4b66-ae50-d4074c5313d5"
        with tempfile.TemporaryDirectory() as home:
            self.transcript(home, "claude", sid)
            cases = {
                "other agent": {"agent.session": json.dumps({"id": sid, "agent": "codex", "cwd": home})},
                "no transcript": {"agent.session": json.dumps({"id": "0d4b6a43-31a2-4b0d-9df4-1a1d1f8e7c11", "agent": "claude"})},
                "not a uuid": {"agent.session": json.dumps({"id": "../../x", "agent": "claude"})},
                "not json": {"agent.session": "{"},
                "none": {},
            }
            for name, labels in cases.items():
                with self.subTest(name):
                    plan = self.resume_plan("claude", labels, home)
                    self.assertEqual(plan["argv"], ["claude", "--resume", "matched-id"])

    def test_labels_that_disagree_fall_back_to_prompt_matching(self):
        # A hard kill during a nested run leaves diagnose-session on the nested conversation.
        a, b = "5a8e8ac7-5817-4b66-ae50-d4074c5313d5", "0d4b6a43-31a2-4b0d-9df4-1a1d1f8e7c11"
        with tempfile.TemporaryDirectory() as home:
            self.transcript(home, "claude", a)
            self.transcript(home, "claude", b)
            same = {key: json.dumps({"id": a, "agent": "claude"}) for key in revive.SESSION_LABELS}
            self.assertEqual(self.resume_plan("claude", same, home)["argv"][-1], a)
            differ = {"agent.session": json.dumps({"id": a, "agent": "claude"}),
                      "diagnose-session": json.dumps({"id": b, "agent": "claude"})}
            self.assertEqual(self.resume_plan("claude", differ, home)["argv"][-1], "matched-id")


class TranscriptPreviewTests(unittest.TestCase):
    SID = "89f1eafb-80f4-4ac0-9ca3-e4b979830b05"

    def claude_file(self, home, records):
        folder = Path(home) / ".claude/projects/-work"
        folder.mkdir(parents=True)
        (folder / f"{self.SID}.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records))

    def test_claude_transcript_reads_like_the_screen(self):
        records = [
            {"type": "user", "isMeta": True, "message": {"content": "meta"}},
            {"type": "user", "message": {"content": "<command-message>skill</command-message>"}},
            {"type": "user", "message": {"content": "fix gx<system-reminder>noise</system-reminder>"}},
            {"type": "assistant", "message": {"content": [{"type": "thinking", "thinking": "hm"},
                                                          {"type": "tool_use", "name": "Bash"}]}},
            {"type": "user", "message": {"content": [{"type": "tool_result", "content": "ok"}]}},
            {"type": "assistant", "isSidechain": True, "message": {"content": [{"type": "text", "text": "sub"}]}},
            {"type": "assistant", "message": {"content": [{"type": "text", "text": "Done\n- merged"}]}},
        ]
        with tempfile.TemporaryDirectory() as home, patch.object(revive, "HOME", home):
            self.claude_file(home, records)
            self.assertEqual(revive.transcript_preview("claude", self.SID),
                             ["", "❯ fix gx", "  ⎿ Bash", "", "⏺ Done", "  - merged"])

    def test_codex_transcript(self):
        with tempfile.TemporaryDirectory() as home, patch.object(revive, "HOME", home):
            folder = Path(home) / ".codex/sessions/2026/12/14"
            folder.mkdir(parents=True)
            records = [
                {"payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "# AGENTS.md instructions"}]}},
                {"payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "review it"}]}},
                {"payload": {"type": "function_call", "name": "shell"}},
                {"payload": {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Looks fine."}]}},
            ]
            (folder / f"rollout-x-{self.SID}.jsonl").write_text("".join(json.dumps(r) + "\n" for r in records))
            self.assertEqual(revive.transcript_preview("codex", self.SID),
                             ["", "❯ review it", "  ⎿ shell", "", "⏺ Looks fine."])

    def test_session_id_from_exit_stub_and_argv(self):
        self.assertEqual(revive.screen_session(["Resume this session with:", f"claude --resume {self.SID}"]), self.SID)
        self.assertEqual(revive.argv_session({"argv": ["claude", "--resume", self.SID]}), self.SID)
        self.assertIsNone(revive.screen_session(["❯ hello"]))

    def test_blank_screen_uses_transcript_and_full_screen_does_not(self):
        label = {"agent.session": json.dumps({"id": self.SID, "agent": "claude"})}
        records = [{"type": "user", "message": {"content": "hello there"}}]
        with tempfile.TemporaryDirectory() as home, patch.object(revive, "HOME", home):
            self.claude_file(home, records)
            for screen, source in [([], "transcript"), ([f"line {i}" for i in range(8)], "screen")]:
                with self.subTest(source=source):
                    info = {"labels": label, "argv": ["claude"], "cwd": "/work"}
                    with patch.object(revive, "hc", lambda *a, info=info: json.dumps(info)), \
                         patch.object(revive, "read_screen", lambda t, screen=screen: screen):
                        row = revive.describe({"address": "t1", "agent": "claude"})
                    self.assertEqual(row["preview_source"], source)


if __name__ == "__main__":
    unittest.main()
