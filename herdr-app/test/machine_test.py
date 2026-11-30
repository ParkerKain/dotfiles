"""Tests for herdr-app/machine.py need_tomllib(): re-run a script under Python 3.11+, or exit with a reason.

Run: /opt/homebrew/bin/python3 -m unittest discover -s herdr-app/test -p '*_test.py'
"""
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import machine  # noqa: E402


class NeedTomllibTest(unittest.TestCase):
    def test_returns_when_tomllib_loads(self):
        with mock.patch.object(machine, "tomllib", object()), mock.patch("os.execv") as execv:
            machine.need_tomllib()
        execv.assert_not_called()

    def test_under_dash_m_exits_with_a_reason_instead_of_a_broken_re_exec(self):
        with mock.patch.object(machine, "tomllib", None), \
                mock.patch.object(sys, "argv", ["python3 -m unittest"]), mock.patch("os.execv") as execv:
            with self.assertRaises(SystemExit) as cm:
                machine.need_tomllib()
        execv.assert_not_called()
        self.assertIn("3.11", str(cm.exception))

    def test_a_script_re_runs_under_a_newer_python(self):
        script = str(ROOT / "link.py")
        with mock.patch.object(machine, "tomllib", None), mock.patch.object(sys, "argv", [script, "--check"]), \
                mock.patch.object(sys, "executable", "/usr/bin/python3"), \
                mock.patch("os.path.exists", return_value=True), \
                mock.patch("os.execv", side_effect=RuntimeError("exec")) as execv:
            with self.assertRaises(RuntimeError):  # a real execv never returns
                machine.need_tomllib()
        execv.assert_called_once_with("/opt/homebrew/bin/python3", ["/opt/homebrew/bin/python3", script, "--check"])


if __name__ == "__main__":
    unittest.main()
