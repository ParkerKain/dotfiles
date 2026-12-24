"""zsh/herdr-codex.zshrc: which flags and variables `claude` and `codex` start with on each surface."""
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

RC = Path(__file__).resolve().parents[2] / "zsh/herdr-codex.zshrc"
AGENT = '#!/bin/sh\necho "$(basename "$0")|${AGENT_SURFACE:-}|${AGENT_HARNESS:-}|$*"\n'
# Stands in for the kit's command: `get surface` answers $FAKE, `flags` and `env <agent> --surface <where>` print two lines.
SURFACE = """#!/bin/sh
if [ "$1" = get ]; then echo "$FAKE"; exit; fi
if [ "$1" = env ]; then echo "AGENT_SURFACE=$4"; echo "AGENT_HARNESS=$2"; exit; fi
[ "$4" = terminal ] || printf '%s\\n%s\\n' --plug "$2 for $4"
"""


@unittest.skipUnless(shutil.which("zsh"), "needs zsh")
class AgentLaunch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.bin = Path(self.tmp.name)
        for name, body in (("claude", AGENT), ("codex", AGENT), ("agent-surface", SURFACE)):
            (self.bin / name).write_text(body)
            (self.bin / name).chmod(0o755)

    def run_it(self, command, where="", socket=False):
        env = {"PATH": f"{self.bin}{os.pathsep}/usr/bin:/bin", "HOME": self.tmp.name, "FAKE": where}
        if socket:
            env["HC_TERMINAL_SOCKET"] = "x"
        # An agent's shell sources a snapshot of the functions, without those whose names start with an underscore.
        snapshot = self.bin / "snapshot.sh"
        subprocess.run(["zsh", "-fc", f"source {RC}; functions ${{(k)functions:#_*}} > {snapshot}"], check=True, env=env)
        typed, agents = (subprocess.run(["zsh", "-fc", f"source {rc}; {command}"], capture_output=True, text=True, env=env)
                         for rc in (RC, snapshot))
        self.assertEqual(typed.stderr, "")
        self.assertEqual((agents.stdout, agents.stderr), (typed.stdout, typed.stderr), "differs in an agent's shell")
        return typed.stdout.strip()

    def test_exit_codes_pass_through(self):
        (self.bin / "claude").write_text("#!/bin/sh\nexit 3\n")
        for where in ("terminal", "roam"):
            self.assertEqual(self.run_it("claude hi; echo $?; claude mcp; echo $?", where), "3\n3")

    def test_herdr_turns_the_plugin_on(self):
        self.assertEqual(self.run_it("claude 'a  b'", "herdr", True), "claude|herdr|claude|--plug claude for herdr a  b")
        self.assertEqual(self.run_it("codex hi", "herdr", True), "codex|herdr|codex|--plug codex for herdr --no-daemon hi")
        self.assertEqual(self.run_it("codex --no-daemon hi", "herdr", True), "codex|herdr|codex|--plug codex for herdr --no-daemon hi")

    def test_a_terminal_gets_the_variables_and_no_plugin(self):
        self.assertEqual(self.run_it("claude hi", "terminal"), "claude|terminal|claude|hi")
        self.assertEqual(self.run_it("codex", "terminal"), "codex|terminal|codex|")

    def test_roam_and_a_machine_without_agent_surface_are_left_alone(self):
        self.assertEqual(self.run_it("claude hi", "roam"), "claude|||hi")
        (self.bin / "agent-surface").unlink()
        self.assertEqual(self.run_it("claude hi"), "claude|||hi")
        self.assertEqual(self.run_it("codex hi", socket=True), "codex|||--no-daemon hi")

    def test_a_caller_with_its_own_settings_keeps_them(self):
        self.assertEqual(self.run_it("claude --settings x hi", "herdr", True), "claude|herdr|claude|--settings x hi")
        self.assertEqual(self.run_it("claude --settings=x hi", "herdr", True), "claude|herdr|claude|--settings=x hi")

    def test_no_arguments_work_in_a_shell_that_rejects_unset_parameters(self):
        for where in ("terminal", "herdr", ""):
            with self.subTest(where=where):
                self.assertEqual(self.run_it("setopt nounset; claude; codex", where).splitlines(),
                                 self.run_it("claude; codex", where).splitlines())

    def test_subcommands_are_left_alone(self):
        self.assertEqual(self.run_it("claude mcp list", "herdr", True), "claude|||mcp list")
        self.assertEqual(self.run_it("codex plugin list", "herdr", True), "codex|||plugin list")


if __name__ == "__main__":
    unittest.main()
