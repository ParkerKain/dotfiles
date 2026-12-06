"""Reach another machine over Tailscale SSH and list the folders a session there can start in.

The New Omarchy session dialog (main.js) calls this. Omarchy's Tailscale SSH runs in check
mode, so after each check period an ssh connection waits on a browser login instead of
connecting, and Herdr shows the machine as unreachable. `probe` reports that login link so
the dialog can open it and wait, and `folders` lists the remote repos once ssh works.

`codex-models` reads the remote's Codex model cache, because Omarchy's Codex account can
offer different models than this machine's.

Usage: remote.py target | probe | wait | reconnect | folders | codex-models
Each prints one JSON object.
"""
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import machine  # noqa: E402

LOGIN = re.compile(r"https://login\.tailscale\.com/\S+")
# How long a probe waits for ssh to connect or print a login link.
PROBE_SECONDS = 12


def settings(local=None, remote=None):
    """This machine's [remote] block plus the remote machine's [launcher] folders."""
    local = local if local is not None else machine.manifest()
    name = local.get("remote", {}).get("machine")
    if not name:
        raise SystemExit("This machine's manifest has no [remote] machine.")
    remote = remote if remote is not None else machine.manifest(name)
    launcher = remote.get("launcher", {})
    return {"machine": name,
            "repo_roots": list(launcher.get("repo_roots", [])),
            "extra_folders": list(launcher.get("extra_folders", [])),
            "default_folder": launcher.get("default_folder", "~")}


def hc_machine(name, listing=None):
    """The `hc machine ls` entry whose host or name is the manifest's machine name."""
    if listing is None:
        result = subprocess.run(["hc", "machine", "ls", "--json"], capture_output=True, text=True, timeout=30)
        listing = json.loads(result.stdout or "{}") if result.returncode == 0 else {}
    for entry in listing.get("machines", []):
        if name in (entry.get("host"), entry.get("name")):
            return entry
    raise SystemExit(f"Herdr has no machine called {name}. Add it with: hc machine add {name}")


def target():
    s = settings()
    entry = hc_machine(s["machine"])
    return {"label": s["machine"].capitalize(), "machine": entry["name"], "ssh": entry["target"],
            "state": entry.get("state"), "default_folder": s["default_folder"]}


def probe(ssh, run=subprocess.Popen, clock=time.monotonic):
    """Try one ssh connection. Returns {ok}, {login: url} or {error}."""
    argv = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ssh, "true"]
    proc = run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    lines = []
    # Tailscale prints the login link and then waits, so stderr is read on a thread.
    reader = threading.Thread(target=lambda: lines.extend(proc.stderr), daemon=True)
    reader.start()
    deadline = clock() + PROBE_SECONDS
    try:
        while clock() < deadline:
            found = LOGIN.search("".join(lines))
            if found:
                return {"login": found.group(0)}
            code = proc.poll()
            if code is not None:
                reader.join(timeout=1)
                if code == 0:
                    return {"ok": True}
                errors = [line.strip() for line in lines if line.strip() and not line.startswith("#")]
                return {"error": errors[-1] if errors else f"ssh exited {code}"}
            time.sleep(0.1)
        return {"error": f"no answer from {ssh} within {PROBE_SECONDS}s"}
    finally:
        if proc.poll() is None:
            proc.kill()


def wait(ssh, seconds=300, run=subprocess.run):
    """Hold one ssh connection open until Tailscale's sign-in lets it through."""
    try:
        result = run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ssh, "true"],
                     capture_output=True, text=True, timeout=seconds, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"error": f"No Tailscale sign-in within {seconds // 60} minutes."}
    if result.returncode == 0:
        return {"ok": True}
    errors = [line for line in result.stderr.strip().splitlines() if not line.startswith("#")]
    return {"error": errors[-1] if errors else f"ssh exited {result.returncode}"}


def reconnect(name, seconds=40, listing=None, login=None, clock=time.monotonic, pause=time.sleep):
    """Wait for hc to reach the machine again, and ask it to reconnect if it stays unreachable."""
    login = login or (lambda: subprocess.run(["hc", "machine", "login", name], capture_output=True,
                                             timeout=25, stdin=subprocess.DEVNULL))
    deadline, asked = clock() + seconds, False
    while True:
        state = hc_machine(name, listing() if listing else None).get("state")
        if state != "unreachable":
            return {"ok": True, "state": state}
        if clock() >= deadline:
            return {"error": f"Herdr still can't reach {name}. Try Settings > Machines."}
        if not asked and clock() >= deadline - seconds / 2:
            asked = True
            try:
                login()
            except subprocess.TimeoutExpired:
                pass
        pause(1)


def folder_script(s):
    """A POSIX sh script that prints the remote's repo checkouts, extra folders and default folder."""
    def word(path):  # keep ~/ expandable on the remote, quote the rest
        path = str(path)
        return f'"$HOME"/{shlex.quote(path[2:])}' if path.startswith("~/") else shlex.quote(path)
    lines = [f'for d in {word(root)}/*/; do [ -d "$d.git" ] && echo "${{d%/}}"; done' for root in s["repo_roots"]]
    lines += [f'p={word(p)}; [ -d "$p" ] && echo "$p"' for p in [*s["extra_folders"], s["default_folder"]]]
    lines.append("exit 0")
    return "\n".join(lines)


def folders(ssh, s, run=subprocess.run):
    result = run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ssh, folder_script(s)],
                 capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
    if result.returncode != 0:
        raise SystemExit(result.stderr.strip().splitlines()[-1] if result.stderr.strip() else "Listing folders failed.")
    paths = list(dict.fromkeys(line.strip() for line in result.stdout.splitlines() if line.strip()))
    return [{"name": Path(p).name, "folder": p} for p in paths]


# Codex families from weakest to strongest. A family not listed here sorts after them.
CODEX_FAMILIES = ["luna", "terra", "sol", "astra"]


def family_rank(slug):
    family = slug.split("-")[-1]
    return CODEX_FAMILIES.index(family) if family in CODEX_FAMILIES else len(CODEX_FAMILIES)


def codex_models(text):
    """The newest model in each Codex family, weakest to strongest, as the dialog's model chips.

    The first model in Codex's menu order is marked as the default.
    Mirrors codexModels() in the session launcher. Returns [] when the cache is missing or unreadable.
    """
    try:
        models = json.loads(text or "").get("models")
    except (ValueError, AttributeError):
        return []
    if not isinstance(models, list):
        return []
    listed = sorted((m for m in models if isinstance(m, dict) and m.get("slug") and m.get("visibility") == "list"),
                    key=lambda m: m.get("priority", 999))
    families, out = set(), []
    for m in listed:
        family = m["slug"].split("-")[-1]
        if family in families:
            continue
        families.add(family)
        named = re.fullmatch(r"gpt-([\d.]+)-([a-z]+)", m["slug"], re.IGNORECASE)
        efforts = [lvl.get("effort") for lvl in m.get("supported_reasoning_levels") or [] if isinstance(lvl, dict) and lvl.get("effort")]
        out.append({"id": m["slug"], "name": f"{named[2].capitalize()} {named[1]}" if named else m.get("display_name", m["slug"]),
                    **({"efforts": efforts} if efforts else {})})
    out = out[:9]
    if out:
        out[0]["default"] = True
    return sorted(out, key=lambda m: family_rank(m["id"]))


def remote_codex_models(ssh, run=subprocess.run):
    result = run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", ssh, 'cat "$HOME/.codex/models_cache.json"'],
                 capture_output=True, text=True, timeout=30, stdin=subprocess.DEVNULL)
    return codex_models(result.stdout if result.returncode == 0 else "")


if __name__ == "__main__":
    try:
        action = sys.argv[1]
        if action == "target":
            print(json.dumps(target()))
        elif action == "probe":
            print(json.dumps(probe(target()["ssh"])))
        elif action == "wait":
            print(json.dumps(wait(target()["ssh"])))
        elif action == "reconnect":
            print(json.dumps(reconnect(target()["machine"])))
        elif action == "folders":
            print(json.dumps(folders(target()["ssh"], settings())))
        elif action == "codex-models":
            print(json.dumps(remote_codex_models(target()["ssh"])))
        else:
            raise SystemExit("Unknown action")
    except SystemExit as error:
        if error.code not in (None, 0):
            print(json.dumps({"error": str(error.code)}))
            raise SystemExit(1) from None
