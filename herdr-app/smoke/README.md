# Herdr mod smoke run

`smoke/run` opens every panel and window from this repo's mods and the kit's in a second Herdr window, and checks who has the keyboard after each step, that `herdr-app status` reports no errors, where new terminals start, and that Cmd+R reads a panel's data again. It saves a shot of each panel.

```sh
herdr-app/smoke/run                    # everything, about 6 minutes
herdr-app/smoke/run --only tasks-panel,revive
herdr-app/smoke/run --list             # every check and what it covers
herdr-app/smoke/run --keep             # leave the test window up to poke at
herdr-app/smoke/run --front            # exact text field focus (takes your keyboard until it ends)
herdr-app/smoke/run --kit <checkout>   # test another kit checkout's mods (a worktree)
```

`agent-wt merge` runs it for dotfiles and the kit when the diff touches a mod, layout or keys file, and refuses the merge when a check fails. It exits 3 when Herdr can't run (no app or no screen), which merges with a note.

## What it runs in

- A second Herdr window started with `open -g`, so it stays behind your windows. Herdr opens it at half the screen's width, so panels are narrower in the shots than in your window. It has its own home (`HERDR_APP_HOME`), its own herdr-core (`HC_SESSION=smoke`) and a made-up `$HOME`, all under `~/.local/state/herdr-smoke/r<pid>/` and removed afterwards. The path is short because the core's socket path is capped near 100 bytes.
- The made-up home has the kit's fake Showcase data (`tools/demo-data`) under every CLI a panel reads, behind a shim that logs each call to `calls/<tool>.log`. `open`, `ssh`, `claude` and `codex` are stubs that do nothing. No check can reach your tasks, calendar, Ops, browser or Omarchy.
- `link.py` links layouts, keys, settings and themes into the test home as it does for the Mac. Mods are copied in with a wrapper instead of linked.

## How it sees the keyboard

Herdr doesn't report which mod has the keyboard, so `instrument.py` copies each mod into the test home and puts `wrapper.js` in front of its `main.js`. The wrapper subclasses the mod's view and reports `this.handle.is_focused()` and the mod's text fields to shared state every 100 ms. The mods in the repos are not changed, and nothing here ships in them.

A text field's focus and blur events only fire while a window is the active macOS window. In the default background run a field counts as holding the keyboard when its mod last asked to focus it and no handle has it. That catches a mod taking the keyboard away (the common bug) and misses a terminal taking it from a field. `--front` brings the test window forward so fields report exactly. It takes your keyboard for the whole run, so `agent-wt merge` never uses it.

## Checks

Checks for this repo's mods are in `panels.json`. The kit's are in its `herdr-mods/smoke.json`. Each check starts in a fresh tab with one terminal and is a list of steps:

| Step | What it does |
|---|---|
| `{"do": "<command>", "args": {...}}` | runs a Herdr command (`herdr-app commands`) or a mod's own (`my-tabs.panel-jobs`). `"settle"` is the pause after it. |
| `{"keyboard": "<who>"}` | waits until that mod has the keyboard: `"jobs"`, `"revive:input"`, or `"terminal"` for no mod. `"for": 1.2` also requires it to stay there that long, which catches a mod that takes it back on redraw. |
| `{"overlay": "<name>"}` | waits for that window or dialog to be open, or `null` for none. |
| `{"remember": "x"}`, `{"cwd": "<folder>", "since": "x"}` | the terminal made since `x` started in that folder. |
| `{"focus_unchanged": "x"}` | the selected space, tab and pane are the same as at `x`. |
| `{"mark_calls": "x"}`, `{"called": "<cli>", "since": "x"}` | the panel ran that CLI again since `x`. |
| `{"write": "<path>", "text": ...}` | writes a fixture file. |
| `{"shot": "<name>"}`, `{"wait": 1}` | saves a shot, pauses. |

`{work}`, `{home}`, `{home_pane}`, `{home_terminal}` and `{new_pane}` (the pane the last command made) are filled in. After every step the run fails the check if `herdr-app status` lists an error or a mod raised one.

Two templates cover the common shapes. `"template": "side-panel"` (with `panel` and `mod`, and `reads` for the CLI it loads) checks that opening leaves the keyboard in the terminal, Ctrl+Right moves onto the panel, Cmd+R reads again and keeps it there, and closing hands it back. `"template": "overlay"` checks that a window opens with the keyboard, keeps it while a pane opens and closes behind it, and hands it back on close.

## Adding a panel

Add a check to `panels.json` (or the kit's `smoke.json`) and run it with `--only <name> --keep -v`. `test/smoke_test.py` fails when a mod in `mods/` has no check.

## What it doesn't cover

- Keys typed by hand. It fires the commands your keys are bound to, and never sends keystrokes.
- A terminal taking the keyboard from a text field, without `--front`.
- The New session router's choice of folder, which a model makes (`test/session_projects_test.py` covers it with a stubbed planner).
- Clicks, and how panels look. The shots are saved for a person to look at.
