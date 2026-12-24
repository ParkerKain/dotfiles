#!/usr/bin/env python3
"""Helper for the revive mod: finished herdr-core terminals, and how to bring one back.

  revive.py list          JSON list of recently finished terminals, newest first
  revive.py resume <t>    JSON {argv, how} that restores terminal <t>
"""
import glob
import json
import os
import re
import subprocess
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

HOME = os.path.expanduser("~")
MAX_AGE_MS = 7 * 24 * 3600 * 1000
LIMIT = 60
NOISE = re.compile(r"^[\s─━-]*$|-- INSERT --|jobs SIGHUPed|^\s*⏵⏵|shift\+tab to cycle|· /effort")


def hc(*args):
    return subprocess.run(["hc", *args], capture_output=True, text=True).stdout


def surface_flags(agent):
    """Flags that turn on the kit's Herdr plugin for a resumed session, or none without the kit's agent-surface."""
    try:
        out = subprocess.run(["agent-surface", "flags", agent, "--surface", "herdr", "--json"],
                             capture_output=True, text=True, timeout=10)
        return json.loads(out.stdout) if out.returncode == 0 else []
    except (OSError, ValueError, subprocess.SubprocessError):
        return []


def read_screen(t):
    lines = [l.rstrip() for l in hc("read", t).splitlines()]
    return [l for l in lines if l.strip() and not NOISE.search(l)]


def launch_argv(info):
    """Unwrap Herdr's login shell without treating prompt text as a command."""
    argv = info.get("argv") or []
    if len(argv) >= 5 and argv[2] == '\"$@\"; exec \"$0\" -li':
        argv = argv[4:]
    if argv[:1] == ["env"]:
        argv = argv[1:]
        while argv and re.match(r"[A-Za-z_]\w*=", argv[0]):
            argv = argv[1:]
    # The launchers' plugin flags sit before the prompt. Without them a session with no prompt still reads as one.
    for i in range(len(argv) - 1):
        if (argv[i] == "--settings" and argv[i + 1].startswith('{"env":{"AGENT_SURFACE"')) or \
                (argv[i] == "-c" and argv[i + 1].startswith("plugins.parker-")):
            return argv[:i] + argv[i + 2:]
    return argv


def kind_of(term, info, screen):
    agent = (term.get("agent") or "").lower()
    if agent.startswith("claude"):
        return "claude"
    if agent == "codex":
        return "codex"
    argv = launch_argv(info)
    program = os.path.basename(argv[0]) if argv else ""
    if program in ("claude", "codex"):
        return program
    title = info.get("title") or ""
    codex_title = title.endswith(" | " + os.path.basename(info.get("cwd") or "/"))
    if codex_title:
        return "codex"
    text = "\n".join(screen)
    if "⏵⏵" in text or "✻ " in text:
        return "claude"
    if agent in ("zsh", "bash", "fish", "sh"):
        return "shell"
    return None


def describe(term):
    t = term["address"]
    info = json.loads(hc("get", t, "--json") or "{}")
    labels = info.get("labels") or {}
    if labels.get("revive.restored") or labels.get("revive.hidden"):
        return None
    screen = read_screen(t)
    kind = kind_of(term, info, screen)
    if not kind:
        return None
    preview, source = screen[-60:], "screen"
    if kind in ("claude", "codex") and len(screen) < MIN_SCREEN:
        lines = transcript_preview(kind, labeled_session(info, kind) or argv_session(info) or screen_session(screen))
        if lines:
            preview, source = lines, "transcript"
    where = term.get("where") or labels.get("where") or ""
    return {
        "address": t,
        "kind": kind,
        "title": info.get("title") or term.get("name") or "",
        "name": term.get("name") or "",
        "where": where,
        "tab": where.split(" / ", 1)[-1] if " / " in where else "",
        "space": labels.get("herdr.space"),
        "cwd": info.get("cwd") or term.get("cwd") or HOME,
        "parent": term.get("parent"),
        "reason": term.get("reason") or "",
        "finished_ms": info.get("finished_ms") or 0,
        "preview": preview,
        "preview_source": source,
    }


# Claude Code and Codex often leave an empty screen (or only the "Resume this session with"
# stub) when they exit, so below this many lines the preview comes from the transcript.
MIN_SCREEN = 5
TAIL_BYTES = 2_000_000
PREVIEW_LINES = 60
LINES_PER_MESSAGE = 10
SKIP_PROMPT = re.compile(r"^\s*<|^# AGENTS\.md|^You are a Herdr child session")
REMINDER = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)


def argv_session(info):
    """The conversation id a revived terminal was launched with (`--resume <id>` or `resume <id>`)."""
    argv = launch_argv(info)
    for i, arg in enumerate(argv[:-1]):
        if arg in ("--resume", "-r", "resume") and re.fullmatch(r"[0-9a-fA-F-]{36}", argv[i + 1]):
            return argv[i + 1]
    return None


def screen_session(screen):
    """The id in the exit stub Claude prints ("Resume this session with: claude --resume <id>")."""
    for line in reversed(screen):
        if m := re.search(r"(?:--resume|codex resume) ([0-9a-fA-F-]{36})\b", line):
            return m.group(1)
    return None


def transcript_file(kind, sid):
    if not sid:
        return None
    if kind == "claude":
        pattern = os.path.join(HOME, ".claude", "projects", "*", sid + ".jsonl")
    else:
        pattern = os.path.join(HOME, ".codex", "sessions", "*", "*", "*", f"rollout-*-{sid}.jsonl")
    found = glob.glob(pattern)
    return max(found, key=os.path.getmtime) if found else None


def tail_records(path):
    with open(path, "rb") as f:
        f.seek(0, os.SEEK_END)
        size = f.tell()
        f.seek(max(0, size - TAIL_BYTES))
        data = f.read().decode("utf-8", errors="replace")
    lines = data.splitlines()
    if size > TAIL_BYTES:
        lines = lines[1:]  # the first line is cut mid-record
    for line in lines:
        try:
            yield json.loads(line)
        except ValueError:
            continue


def transcript_messages(kind, path):
    """(role, text) pairs for typed prompts, replies and tool calls, oldest first."""
    for d in tail_records(path):
        if kind == "claude":
            role = d.get("type")
            if role not in ("user", "assistant") or d.get("isMeta") or d.get("isSidechain"):
                continue
            content = (d.get("message") or {}).get("content")
            parts = [{"type": "text", "text": content}] if isinstance(content, str) else content or []
            for part in parts:
                if not isinstance(part, dict):
                    continue
                if part.get("type") == "text":
                    yield role, part.get("text", "")
                elif part.get("type") == "tool_use" and role == "assistant":
                    yield "tool", part.get("name", "")
        else:
            p = d.get("payload") or {}
            if p.get("type") == "message" and p.get("role") in ("user", "assistant"):
                for part in p.get("content") or []:
                    if isinstance(part, dict) and part.get("type") in ("input_text", "output_text"):
                        yield p["role"], part.get("text", "")
            elif p.get("type") in ("function_call", "custom_tool_call"):
                yield "tool", p.get("name", "")


def transcript_preview(kind, sid):
    """The last part of a conversation, laid out like the agent's screen."""
    path = transcript_file(kind, sid)
    if not path:
        return []
    try:
        messages = list(transcript_messages(kind, path))
    except OSError:
        return []
    out = []
    for role, text in messages:
        text = REMINDER.sub("", text).strip()
        if not text or (role == "user" and SKIP_PROMPT.search(text)):
            continue
        if role == "tool":
            out.append(f"  ⎿ {text}")
            continue
        lines = [l.rstrip() for l in text.splitlines() if l.strip()]
        if len(lines) > LINES_PER_MESSAGE:
            lines = lines[:LINES_PER_MESSAGE] + ["  …"]
        mark = "❯ " if role == "user" else "⏺ "
        out.append("")
        out.extend([mark + lines[0]] + ["  " + l for l in lines[1:]])
    return out[-PREVIEW_LINES:] if any(out) else []


def cmd_list():
    now = int(datetime.now().timestamp() * 1000)
    terms = [x for x in json.loads(hc("ls", "--all", "--json"))["terminals"] if x.get("state") == "finished"]
    with ThreadPoolExecutor(12) as pool:
        rows = [r for r in pool.map(describe, terms) if r and now - r["finished_ms"] < MAX_AGE_MS]
    rows.sort(key=lambda r: r["finished_ms"], reverse=True)
    print(json.dumps(rows[:LIMIT]))


def norm(s):
    return re.sub(r"\s+", " ", s).strip()


def user_texts(path):
    """Typed user prompts in a Claude transcript (not tool results or meta lines)."""
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            if '"type":"user"' not in line:
                continue
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if d.get("type") != "user" or d.get("isMeta"):
                continue
            c = (d.get("message") or {}).get("content")
            if isinstance(c, str):
                yield norm(c)
            elif isinstance(c, list):
                for part in c:
                    if isinstance(part, dict) and part.get("type") == "text":
                        yield norm(part.get("text", ""))


def claude_session(info, screen):
    argv = launch_argv(info)
    prompts = [norm(m.group(1)) for l in screen if (m := re.match(r"^\s*❯ (.+)", l))]
    prompts = [p for p in reversed(prompts) if len(p) > 3 and "SIGHUPed" not in p]
    if "claude" in argv and argv[-1] != "claude":
        prompts.append(norm(argv[-1]))
    probes = [p[:50] for p in prompts]
    if not probes:
        return None
    folder = os.path.join(HOME, ".claude", "projects", re.sub(r"[^A-Za-z0-9]", "-", info.get("cwd") or ""))
    since = (info.get("created_ms") or 0) / 1000 - 60
    files = [f for f in glob.glob(os.path.join(folder, "*.jsonl")) if os.path.getmtime(f) >= since]
    files.sort(key=os.path.getmtime, reverse=True)
    for probe in probes:
        for f in files:
            if any(probe in text for text in user_texts(f)):
                return os.path.basename(f)[:-6]
    return None


def codex_session(info):
    argv = launch_argv(info)
    # A revived terminal already carries the exact conversation id.
    for i, arg in enumerate(argv[:-1]):
        if arg == "resume" and re.fullmatch(r"[0-9a-fA-F-]{36}", argv[i + 1]):
            return argv[i + 1]
    task = argv[-1] if len(argv) > 1 and not argv[-1].startswith("-") else ""
    probe = json.dumps(norm(task)[:50])[1:-1] if task else ""
    start = datetime.fromtimestamp((info.get("created_ms") or 0) / 1000, timezone.utc) - timedelta(days=1)
    end = datetime.fromtimestamp((info.get("finished_ms") or info.get("created_ms") or 0) / 1000, timezone.utc)
    best = None
    day = start
    while day.date() <= end.date() + timedelta(days=1):
        for f in glob.glob(os.path.join(HOME, ".codex", "sessions", day.strftime("%Y/%m/%d"), "rollout-*.jsonl")):
            try:
                with open(f, encoding="utf-8", errors="replace") as fh:
                    meta = json.loads(fh.readline()).get("payload", {})
                    if meta.get("parent_thread_id") or meta.get("cwd") != info.get("cwd"):
                        continue
                    if probe and probe not in fh.read():
                        continue
            except (OSError, ValueError):
                continue
            ts = os.path.getmtime(f)
            if best is None or ts > best[0]:
                best = (ts, meta.get("id"))
        day += timedelta(days=1)
    return best and best[1]


# The kit's SessionStart hook (herdr-delegate record-session) writes the conversation id on the
# terminal. agent.session outlives SessionEnd. diagnose-session survives only a hard kill.
SESSION_LABELS = ("agent.session", "diagnose-session")


def session_file_exists(kind, sid):
    if kind == "claude":
        pattern = os.path.join(HOME, ".claude", "projects", "*", sid + ".jsonl")
    else:
        pattern = os.path.join(HOME, ".codex", "sessions", "*", "*", "*", f"rollout-*-{sid}.jsonl")
    return bool(glob.glob(pattern))


def labeled_session(info, kind):
    """The session id the agent's hook recorded on this terminal, or None.

    A label from the other agent, or one with no transcript on disk, is skipped. If both
    labels verify and disagree (a hard kill during a nested run), neither is trusted, and
    prompt matching decides as it did before the labels existed.
    """
    labels = info.get("labels") or {}
    found = set()
    for key in SESSION_LABELS:
        try:
            data = json.loads(labels.get(key) or "")
            sid = str(uuid.UUID(data["id"]))
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
        if data.get("agent") == kind and session_file_exists(kind, sid):
            found.add(sid)
    return found.pop() if len(found) == 1 else None


def cmd_resume(t):
    info = json.loads(hc("get", t, "--json"))
    term = next((x for x in json.loads(hc("ls", "--all", "--json"))["terminals"] if x["address"] == t), {"address": t})
    screen = read_screen(t)
    kind = kind_of(term, info, screen)
    sid = labeled_session(info, kind) if kind in ("claude", "codex") else None
    if kind == "claude":
        sid = sid or claude_session(info, screen)
        out = {"argv": ["claude", *surface_flags("claude"), "--resume", sid], "how": f"claude --resume {sid}"} if sid else \
              {"argv": ["claude", *surface_flags("claude"), "--resume"], "how": "session not found: Claude's resume picker"}
    elif kind == "codex":
        sid = sid or codex_session(info)
        out = {"argv": ["codex", "--no-daemon", *surface_flags("codex"), "resume", sid], "how": f"codex resume {sid}"} if sid else \
              {"argv": ["codex", "--no-daemon", *surface_flags("codex"), "resume"], "how": "session not found: Codex's resume picker"}
    else:
        out = {"argv": None, "how": "a new shell"}
    print(json.dumps(out))


if __name__ == "__main__":
    if sys.argv[1:2] == ["list"]:
        cmd_list()
    elif sys.argv[1:2] == ["resume"] and len(sys.argv) > 2:
        cmd_resume(sys.argv[2])
    else:
        sys.exit(__doc__)
