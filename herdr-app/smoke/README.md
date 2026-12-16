# Herdr mod smoke run

`smoke/run` opens every panel and window from this repo's mods and the kit's in a second Herdr window. After each step it checks who has the keyboard, that `herdr-app status` reports no new errors and that no mod raised one. It also checks where new terminals and launched sessions start, that the focus returns to the pane it left, and, for panels with a `reads` CLI, that Cmd+R runs that CLI again. It saves a shot of each panel.

```sh
herdr-app/smoke/run                    # everything, about 6 minutes (3 with --no-kit)
herdr-app/smoke/run --only tasks-panel,revive
herdr-app/smoke/run --list             # every check and what it covers
herdr-app/smoke/run --no-kit           # this repo's mods only
herdr-app/smoke/run --kit <checkout>   # test another kit checkout's mods (a worktree)
herdr-app/smoke/run --keep -v          # print each step and leave the test window up to poke at
herdr-app/smoke/run --front            # exact text field focus (takes your keyboard until it ends)
herdr-app/smoke/run --out <folder>     # where shots and report.json go (default: a temp folder that later runs delete after two days)
```

`agent-wt merge` runs it when the diff touches a path in the repo's `smoke.when` list in the kit's `tools/worktrees/repos.json` (for dotfiles: `mods/`, `lib/`, `layouts/`, `machines/`, `smoke/`, `themes/`, `looks/`, `link.py`, `look.py`, `machine.py` and `settings.base.json` under `herdr-app/`). When every such path is inside one mod folder under `herdr-app/mods/` (or the kit's `herdr-mods/`), it runs only those mods' checks (`--only <mod,...>`), and none when no check covers them. A change to anything shared runs every check. A failed check blocks the merge. It exits 3 and merges with a note when Herdr can't run: no app, Herdr isn't running, or the screen is locked.

## What it runs in

- A second Herdr window started with `open -g`, so it stays behind your windows. When AeroSpace runs, the run moves the window to a workspace named `smoke` as soon as it appears, so it doesn't tile into the workspace you're in (`--front` leaves it where it opened). Herdr opens it at half the screen's width, so panels are narrower in the shots than in your window. It has its own home (`HERDR_APP_HOME`), its own herdr-core (`HC_SESSION=smoke`) and a made-up `$HOME`, all under `~/.local/state/herdr-smoke/r<pid>/`. The path is short because the core's socket path is capped near 100 bytes.
- The window and every `hc` and `herdr-app` call the run makes get an environment built from a short list, with `HC_SOCKET` set to the test core. No `HC_*` or `HERDR_*` variable comes from the shell that started the run. `hc` and `herdr-app` run by absolute path. `PATH` is the made-up home's bin folder and the system and Homebrew folders, and `JOB_SCHEDULER=none` keeps the Jobs panel out of the real launchd.
- The made-up home has the kit's fake Showcase data (`tools/demo-data`) under every CLI a panel reads, and the job engine, each behind a shim that logs every call to `calls/<tool>.log`. `open`, `ssh`, `claude`, `codex` and `frost` are stubs that do nothing and log to `stub.log` (the agents log the folder they started in). No check can reach your tasks, calendar, Ops, browser or Omarchy.
- `link.py` sets up layouts, keys, settings and themes as it does for the Mac, and the run then replaces each of its links with a copy. `look.py`, `looks/`, `settings.base.json`, `machine.py` and `machines/` are copied in too, because Look presets, Look tryout and New session look for them two folders above their own. Mods are copied in with a wrapper. The build fails if anything in the test folder links out of it other than the installed programs it runs (`herdr-core`, `hc`, `herdr-app`, the job engine and the fake-data script), so nothing the test window writes reaches a checkout.
- The run only signals a process it can prove is its own: a Herdr whose environment names this run's `HERDR_APP_HOME`, or a herdr-core whose command line names this run's folder. It quits the window and stops its core when it ends, also on Ctrl+C, SIGTERM (agent-wt's timeout) or SIGHUP. A SIGKILL can still leave them behind, so each run first stops and removes what a run whose pid is gone left in `~/.local/state/herdr-smoke/`.

## How it sees the keyboard

Herdr doesn't report which mod has the keyboard, so `instrument.py` copies each mod into the test home and puts `wrapper.js` in front of its `main.js`. The wrapper subclasses the mod's view. Every 100 ms each copy of a mod writes `this.handle.is_focused()`, its text fields and when it last asked to focus one to its own file under the test home's `data/smoke/`. It writes files rather than shared state, because setting shared state redraws the whole window, and a probe that redraws the window would hide bugs that only show in a quiet one. The mods in the repos are not changed, and nothing here ships in them.

Each copy also writes a heartbeat every 400 ms and a final report when Herdr closes it. A copy that held the keyboard and stops reporting without closing is unknown: the run waits for it, and fails the step if it stays quiet.

A text field's focus and blur events only fire while a window is the active macOS window. In the default background run a field counts as holding the keyboard when its mod asked to focus it and no handle has it. A `"terminal"` expectation fails when a mod asked to focus a field after the last action started, which catches a panel taking the keyboard on open or refresh. It misses a terminal taking the keyboard from a field. `--front` brings the test window forward so fields report exactly. It takes your keyboard for the whole run, so `agent-wt merge` never uses it.

## Checks

Checks for this repo's mods are in `panels.json`. The kit's are in its `herdr-mods/smoke.json`. Each check starts in a fresh tab with one terminal in `{work}` and is a list of steps:

| Step | What it does |
|---|---|
| `{"do": "<command>", "args": {...}}` | runs a Herdr command (`herdr-app commands`) or a mod's own (`my-tabs.panel-jobs`). `"settle"` is the pause after it, `"may_fail": true` allows it to fail, and `"last_terminal": true` sets `args.terminal` to the newest terminal. |
| `{"keyboard": "<who>"}` | waits until that mod has the keyboard: `"jobs"`, `"revive:input"`, `"terminal"` for no mod, or a list for any of them. `"within"` is how long to wait (4 s). `"for": 1.2` also requires it to stay there that long, which catches a mod that takes it back on redraw. |
| `{"overlay": "<name>"}` | waits for that window or dialog to be open, or `null` for none (toasts aside). |
| `{"pane": "{home_pane}"}` | the focused pane is that one. |
| `{"state": "<mod>", "is": {"<path>": value}}` | the mod's watched values (listed in the check's `"watch": {"<mod>": ["<path>"]}`) match. A value can be `{"min": n}` or `{"not": x}`. |
| `{"remember": "x"}`, `{"cwd": "<folder>", "since": "x"}` | the terminal made since `x` started in that folder. |
| `{"focus_unchanged": "x"}` | the selected space, tab and pane are the same as at `x`. |
| `{"look_unchanged": "x"}` | settings.json and the theme and layout the window shows are the same as at `x`. |
| `{"mark_calls": "x"}`, `{"called": "<cli>", "since": "x"}` | the panel ran that CLI again since `x`. `"with"` is text the call must contain, `"times"` how many calls. |
| `{"send": "<text>", "to": "<terminal>"}` | types a line into a terminal with `hc send` (the check's terminal by default). After a `cd` it waits until the shell has run it. Herdr learns a terminal's folder a moment later, so give the step a `settle` of a few seconds before a step that depends on it. |
| `{"launcher": "<folder>", "agent": "claude"}` | starts a session the way New session does once it has a route, with `projects.py start` and that folder as the fixed route. No model is asked. |
| `{"stub": "claude", "started_in": "<folder>"}` | the stubbed program last started in that folder. |
| `{"write": "<path>", "text": ...}` | writes a fixture file inside the test folder. |
| `{"shot": "<name>"}`, `{"wait": 1}` | saves a shot, pauses. |

`{work}`, `{home}`, `{home_pane}`, `{home_terminal}` and `{new_pane}` (the pane the last command made) are filled in. After every step the check fails if `herdr-app status` lists an error, or a mod raised one, that wasn't there when the check started. When the steps end, any window or dialog still open fails the check. If the run can't close it before the next check, it stops there and says so.

Two templates cover the common shapes:

- `"template": "side-panel"`, with `panel` (the `my-tabs.panel-<panel>` command) and `mod`. Opening leaves the keyboard in the terminal, Cmd+R keeps it there, Ctrl+Right moves onto the panel, Cmd+R keeps it on the panel, Ctrl+Left and closing hand it back to the pane it left. With `reads` (the CLI the panel loads from), Cmd+R must run that CLI again each time.
- `"template": "overlay"`, with `mod`. The window opens with the keyboard, keeps it while a pane opens and closes behind it, and closing it hands the keyboard back to the pane it left. `overlay` names the overlay when it isn't the mod, `keyboard` names who should hold the keyboard (`"revive:input"` for its filter box), `"churn": false` skips the pane that opens and closes, `while_open` adds steps before closing, and `close` replaces the close step.

Any check can also have `before` and `after` steps around a template, a `watch` list, and `"known_failure": "<reason>"` for a bug outside the mods (in Herdr itself). A known failure prints `KNOWN` and doesn't fail the run. When it passes it prints `FIXED`, and the check can lose its `known_failure`.

## Adding a panel

Add a check to `panels.json` (or the kit's `smoke.json`) and run it with `--only <name> --keep -v`. `test/smoke_test.py` fails when a mod in `mods/` has no check, and when a step names a mod that doesn't exist, refers to a `remember` that no earlier step sets, or reads a CLI that has no shim. When a run leaves the window up (`--keep`), the next smoke run stops it and removes its folder.

## What it doesn't cover

- Keys typed by hand. It fires the commands your keys are bound to, and never sends keystrokes.
- A terminal taking the keyboard from a text field, without `--front`.
- The New session router's choice of folder, which a model makes (`test/session_projects_test.py` covers it with a stubbed planner). The `launcher-folder` check covers what happens once the route is chosen.
- Clicks, and how panels look. The shots are saved for a person to look at.
