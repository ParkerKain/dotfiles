"""Sessions in Pi Roam for the job engine, for definitions with surface = "roam".

Parker's Panels plugin (pi-roam-panels, jobs/) opens each session, holds the limits and keeps which event it was
for. This asks it over the Unix socket in Pi's data folder, which only this Mac user can reach: one JSON line each way.
"""
import json
import os
import socket
from pathlib import Path

DATA = Path(os.environ.get("JOB_ROAM_DATA", Path.home() / "Library/Application Support/Pi/pis/default"))
# A definition's own limits when its file sets none. In December 2026 the busiest hour had 6 new mails and the
# busiest day 16, so a normal day never waits and a flood stops early.
PER_HOUR, PER_DAY = 10, 24
# What Panels calls a session's state, in the words Herdr's states have here.
STATES = {"working": "working", "needs-you": "blocked", "failed": "error", "none": "done", "closed": "gone"}


class RoamError(Exception):
    """Pi Roam answered that it can't do this."""


class Waiting(Exception):
    """Not now: a limit is reached, or Pi Roam isn't open. The same request works later."""


def ask(command, args, timeout=60):
    """What Panels' server command answers."""
    path = str(DATA / "server.sock")
    line = json.dumps({"kind": "command", "name": f"panels-{command}", "args": args}) + "\n"
    said = b""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(timeout)
            sock.connect(path)
            sock.sendall(line.encode())
            while chunk := sock.recv(65536):
                said += chunk
    except (FileNotFoundError, ConnectionError):
        raise Waiting("Pi Roam isn't open") from None
    except TimeoutError:
        raise Waiting(f"Pi Roam didn't answer within {timeout}s") from None
    except OSError as exc:
        raise RoamError(f"can't reach Pi Roam at {path}: {exc}") from None
    try:
        reply = json.loads(said)
    except ValueError:
        # It closed before it answered, as at a restart.
        raise Waiting("Pi Roam went away before it answered") from None
    kind = reply.get("kind")
    if kind == "answer":
        return reply["value"]
    if kind == "unknown":
        raise RoamError("Pi Roam's Panels plugin is off, or too old for jobs")
    if kind == "failed":
        raise RoamError(reply.get("error") or "Pi Roam failed")
    raise Waiting("Pi Roam is still starting")


def open_session(item, key, name, task, folder, ops_project=None):
    """Open the session of one event of `item`; the first one's again for a key that came before.

    `ops_project`: the Ops project it is for, so that it opens under that client. Panels decides if it knows it."""
    args = {"definition": item["name"], "key": key, "name": name[:200], "task": task,
            "agent": item.get("agent", "claude"), "folder": str(folder),
            "perHour": item.get("max_per_hour", PER_HOUR), "perDay": item.get("max_per_day", PER_DAY)}
    args |= {k: item[k] for k in ("model", "thinking") if k in item}
    if ops_project:
        args["opsProject"] = ops_project
    opened = ask("job-open", args)
    if opened["kind"] == "waiting":
        raise Waiting(opened["why"])
    return opened["session"]


def state(session):
    """(state in Herdr's words, epoch seconds of the last answer or 0)."""
    row = ask("job-states", {"sessions": [session]})[0]
    return STATES[row["state"]], row["answeredAt"] / 1000


def close(session):
    """Archive a finished session; the reason when it stays."""
    return ask("job-close", {"session": session})["why"]
