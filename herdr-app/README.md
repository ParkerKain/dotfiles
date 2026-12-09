# herdr-app

Config for the Herdr desktop app on both of Parker's machines: the work Mac and Omarchy (personal, Linux). `link.py` links each machine's share into `~/.config/herdr-app/`.

Mods here change how Herdr looks or behaves for Parker. A mod that a skill or a parker-agent-kit CLI drives (Tasks, Calendar, Draft review, Report review, Artifacts, Meeting mode, Factory, the day strip and the status-bar glances) lives in parker-agent-kit beside that code, and its `scripts/link.sh` links it on the work Mac. See "What goes here versus dotfiles" in the kit README. The Jobs panel and its engine live here because both machines run them.

## How the two machines split

| Layer | Where | Example |
|-------|-------|---------|
| Shared by both | `settings.base.json`, `themes/`, `layouts/`, most of `mods/`, `jobs/` | theme, fonts, sounds, tab bar, session launcher, job engine |
| Per machine | `machines/<machine>/` | `keys.json` (Cmd on the Mac, Alt and Ctrl+Shift on Omarchy), font size |
| What each machine installs | `machines/<machine>.toml` | which mods and layouts it links, its job sources, its launcher repos |

`machine.py` decides which machine this is: `$PARKER_MACHINE`, else `~/.config/parker/machine` (written by `link.py`), else macOS is `mac` and Linux is `omarchy`.

### Rules for a new piece

- Same on both machines: put it in the shared files and list the mod in both manifests.
- Same idea but different OS plumbing: one shared mod or CLI that branches on the platform (`window().platform` in a mod, `sys.platform` in Python), like the job engine (launchd or systemd) and the session launcher (osascript or notify-send).
- Only makes sense on one machine: list it in that machine's manifest only. `music`, `demo-mode`, `demo-quiet` and `run-once` are Mac-only.
- Driven by DevClarity work data: put it in parker-agent-kit and add it to `external_mods` in `machines/mac.toml`, so the Mac's layouts keep its panel.

## Linking

```sh
python3 ~/dotfiles/herdr-app/link.py --check   # what differs, changes nothing
python3 ~/dotfiles/herdr-app/link.py           # link this machine
```

On Omarchy, `./install-omarchy.sh herdr` runs the same thing. Run it from `~/dotfiles` (it refuses to run from a worktree, since links point at the checkout that runs it). It moves files it replaces to `~/.local/state/herdr-link/backups/`.

- `keys.json` links to `machines/<machine>/keys.json`.
- `settings.json` gets `settings.base.json` and `machines/<machine>/settings.json` merged in. Herdr writes zoom and other settings there itself, and the merge keeps those. On the Mac the file is an untracked `herdr-app/settings.json` that `~/.config/herdr-app/settings.json` links to.
- Each listed layout links to `layouts/`. When a layout has blocks whose mod the machine lacks (on Omarchy the kit's side panels, the day strip and the glances), `link.py` writes a copy without them instead, and the tab bar shows only the panels the layout has. A missing pane header mod falls back to Herdr's `pane`, and a missing toast mod to Herdr's own toast.
- Each listed mod links to `mods/<mod>`. Links to dotfiles mods a machine no longer lists are removed.
- `~/.local/bin/job` links to the job engine, and every job or hook that's turned on gets its schedule rewritten to run it.
- `~/.local/bin/kit-doctor` links to `kit-doctor`.

Herdr picks up a relinked mod right away, because `link.py` replaces links by rename. After editing a mod's files behind an existing link, re-create its link the same way: `cd ~/.config/herdr-app/mods && ln -s "$(readlink <mod>)" .<mod>.tmp && mv -h .<mod>.tmp <mod>` (`mv -T` on Linux).

Each mod imports helpers from its own folder. Shared sources live in `herdr-app/lib/`, and
kit-only sources live in the kit's `herdr-mods/_lib/`. The first line of each copy names
its source. After editing a source, run `herdr-app/lib/sync` from the dotfiles checkout.
Pass `--kit-root /path/to/kit-worktree` to refresh kit copies in the same run.
`kit-doctor --only vendored` checks both configured checkouts.

## Jobs and hooks

`jobs/job` runs scheduled agent jobs and hooks as Herdr sessions, and the Jobs panel (`mods/jobs`) shows them. Each machine reads only the sources in its manifest's `[jobs]`, so work jobs and hooks (parker-agent-kit `jobs/defs/`) stay on the Mac and personal jobs (`machines/omarchy/jobs/`) stay on Omarchy.

- A job file has `repo`, `agent` (`claude` or `codex`), `prompt` or `prompt_file`, and an optional `[schedule]` (`times = ["07:00"]`, optional `weekdays` with 1 = Monday). Its session opens in the Herdr space named by `space` (default `Jobs`, created when missing), so any first-run question it asks is visible.
- Jobs marked `require_visible = true` start only in an existing local Herdr space. On Linux the runner opens Herdr if needed when a Wayland desktop session is available. If it can't verify the tab in that space, it withholds the prompt.
- A hook file has `check = "<script>"` and `interval = <seconds>`. The script answers `check` and `status` (JSON `{ok, hooks: [{last_check, last_trigger}]}`), and the engine schedules the check.
- `job install <name>` writes a launchd plist on macOS (`com.parker.job.<name>`, `com.parker.hook.<name>`) or a systemd user timer on Linux (`parker-job-<name>`, `parker-hook-<name>`). The panel's Turn on and Turn off do the same.
- `job pause` and `job resume` (the panel's Pause button, and demo mode) make scheduled runs and checks skip. `job pause --until 2h` (or `HH:MM`, or `YYYY-MM-DD HH:MM`) lifts itself at that time. Each skipped run is recorded, and `job resume` (and the panel after Resume) lists the slots the pause skipped. It starts none of them; `job run <name> --force` runs one by hand.
- `close_when_done = true` asks the agent to write one outcome line to `~/.local/state/parker-jobs/<job>.outcome`, records it and exits the session after `ok`. `outcome = "keep"` asks for the same line, waits for the turn to end (through a permission or input prompt for up to 12 hours), records it and leaves the session open for review. The weekly reviews use it.
- Every run records lines in `~/.local/state/parker-jobs/runs.jsonl`: a start line (session, address, ts, and `expect` when a completion line is due), a completion line for `close_when_done`, `keep` and errored runs (status, turn, duration, outcome, closed), and a skip line with no session when a pause stopped a run (`skipped: "paused"`, `by`). Lines launchd or systemd started carry `via: "schedule"`. When the agent wrote no outcome, the runner writes one such as `error: session ended with status error after 24s, 1 turn, no outcome reported`. `job status` and the Jobs panel show each job's last outcome after its pane is gone.
- `job missed [--days 7] [--json]` expands each installed job's schedule (from when its schedule file was last written) and lists slots with no start within 90 minutes, starts more than 20 minutes late, recorded skips, and runs whose completion line is due but missing. It only reads, and exits 0.
- Each `job check` appends a line to `~/.local/state/parker-jobs/hooks.jsonl` (hook, ts, duration_ms, ok, result or error, exit, via), mode 0600 and kept 30 days. URLs in it are cut to their host, so a Graph delta token never lands there. Paused checks are recorded as skips.
- launchd reads the time zone once, at boot. If the Mac's zone changes later (Location Services when traveling), scheduled jobs fire on the old zone's clock until a restart, and reinstalling the plists doesn't help. `job status`, `job list`, `job install` and the Jobs panel warn when that has happened. `job status` and `job missed` then measure the offset (the median of fire time minus slot time over the last 7 days, rounded to 15 minutes), `job status` adds it to `next`, the panel says jobs fire late until a restart, and `job missed` judges slots against it. The warning and the offset go away without a restart once two launchd fires since the change start within a minute of their slots (runs started by hand don't count), because macOS can rewrite the zone file right after a restart with launchd already on the right clock. There is no catch-up of missed runs.

Run `job --help` for every command.

## kit-doctor

`kit-doctor` is one read-only check of the agent setup on this machine. It runs each repo's test entry point (`scripts/test` in the kit, `herdr-app/test/run` here), then checks for drift: installed plugin copies against their source, the kit's links (`scripts/links.txt`), the programs hooks run, skill frontmatter and the paths skills and job prompts name, vendored copies of `lib/` files, `link.py --check`, the prep and voice store modes, unclassified voice edits, the checkouts `agent-wt prune` marks safe to remove or needing a look (its verdicts, so kit-doctor never suggests a removal prune would refuse), and each checkout against origin. It also reads the job records: missed, late and skipped slots and lost completion lines (`job missed`), launchd's clock offset, job sessions left done for more than 3 days, and each hook's failure rate, gaps and last check in `hooks.jsonl`. Once `weekly-maintenance-review` is installed, it warns when that job's newest note in the vault is more than 8 days old. The list of checks, with which fail and which only warn, is at the top of the script.

```sh
kit-doctor             # one line per check that isn't ok, with its fix, then "n ok, n warn, n fail"
kit-doctor --json      # one object for the weekly maintenance job
kit-doctor --offline   # no git ls-remote, prune --dry-run or origin fetches (agent-wt prune --offline)
kit-doctor --no-tests  # drift checks only, about 25 seconds (10 with --offline), most of it agent-wt prune
```

`[doctor]` in each machine manifest names the checkouts and the checks that apply, so Omarchy checks dotfiles and Parker Core while the Mac adds the kit. It exits 1 on any fail, and it never writes into a repo or changes the setup. Every fix is printed for you or an agent to run.

## Files

- `layouts/Parker.json` - my layout (a clone of Herdr's `main`). Under the tab bar is the kit's day strip (`day-strip`, today's calendar with a countdown ring at its start and ‹ Today › to step days; clicking an event opens Meeting mode on that session). The status row has the kit's glances (`glances`) for Tasks, Calendar, Factory and Artifacts before the usage limits, and a glance click opens or closes that panel, so the tab bar drops those buttons. Panes wear `pane-header`, and toasts are `parker-toast`. The side panels are Files, Changes, Tasks, Jobs, Calendar, Artifacts, Factory and Claude usage.
- **Meeting mode** (Mac) - Cmd+Shift+K or "Meeting mode" in the palette opens or selects the kit's Call Sheet tab. The tab holds the agenda, points of performance and notes. Switch tabs to work elsewhere during a call. Use Done or Leave in the Call Sheet to close the meeting.
- `layouts/Demo.json` - the Present demo tier's screen (Mac only). It's Parker without the sidebar, with the tab bar showing only Files and Changes and notifications dropped.
- `layouts/Showcase.json` (generated, not in git) - the Showcase demo tier's screen. `demo-mode` writes it from the layout showing (Parker or Frosted) each time Showcase starts, so it keeps the current look.
- `themes/` - 72 color themes for Herdr's theme picker (Settings > Look, or `Use a theme` in the command palette). `rose-pine-moon.json` is hand-tuned. The five jade and emerald themes (`jade-temple`, `emerald-night`, `celadon`, `malachite`, `jade-brass`) come from `themes/jade.py`, which checks every color's contrast before it writes them (edit a palette there and rerun). The rest are converted from Ghostty's bundled themes by `themes/import-ghostty.py` (edit its list and rerun).
- `frost` and `frost.py` - frosted-glass look. `--theme <name>` tints the glass and the blurred image from that theme's colors, and later runs (including the Wallpaper picker) keep it. `--theme none` goes back to the original Rose Pine glass. `./frost <wallpaper>` saves a blurred copy of the image, sized for the machine's display (`screen` in its manifest), to `backgrounds/` (`--blur 0` keeps it sharp) and rebuilds the generated Frosted layout from this machine's Parker layout. `./frost --relayout` rebuilds Frosted from Parker with the background it already has, for after Parker's blocks change. `--list` shows wallpapers in `~/Pictures/wallpapers` (Mac) or `~/Wallpapers` (Omarchy), and `--desktop` also sets the macOS wallpaper. `frost` finds a Python with Pillow (Homebrew's, or uv's on Omarchy).
- `mods/wallpaper` - wallpaper picker with thumbnails. Enter applies one behind the Frosted layout and switches to it, and `b` toggles blur. After adding wallpapers, run `./frost --thumbs`.
- `~/Pictures/wallpapers/found` (not in the repo) - 17 minimal nature wallpapers found on Wallhaven, listed with their links in its `SOURCES.txt`. They show first in the picker as Found online and in Try wallpapers.
- `wallpapers/flat.py` - draws nine flat, simple nature wallpapers in the style of the green mountains one (layered peaks, pine valley, lake reflection, dunes, night forest, island sunset, waves, misty hills) in Terafox's teal, peach, rose and blue, into `~/Pictures/wallpapers/flat`. They show first in the picker as Flat landscapes.
- `wallpapers/jade.py` - draws seven jade and emerald wallpapers into `~/Pictures/wallpapers/jade` (or `~/Wallpapers/jade`). Run `./frost --thumbs` afterwards so the picker lists them.
- `mods/look-tryout` - Look tryout, from the command palette. It steps through the jade themes, terminal fonts, UI fonts and (in Frosted) green wallpapers, applying each live. `y` and `n` record a verdict in `~/.config/herdr-app/data/look-tryout/verdicts.json` and move on, arrows browse, Tab switches round, `b` toggles blur, Enter keeps what's showing (and writes theme and fonts to `settings.base.json`), and Esc puts the original look back. Closing it any other way also restores, through `helper.py restore`. It offers the font families listed in `main.js` (installed by the font casks in the root `Brewfile`), and it skips any that aren't installed.
- `mods/wallpaper-tryout` - "Try wallpapers" in the command palette. It opens Look tryout on its Wallpaper round (flat landscapes first, then the jade set and your green ones) without touching the theme or fonts. Arrows preview each one live behind Frosted, `y` and `n` record verdicts, Enter keeps the one showing, and Esc puts your wallpaper back. Look tryout itself now applies nothing until you browse or vote.
- `look.py`, `looks/` and `mods/look-presets` - saved looks: a theme, terminal and UI fonts, and the Frosted wallpaper with its glass tint. "Look presets" in the command palette shows them as one spinning slot in the command line strip (Up and Down turn it, a number picks) and Enter switches to one (it sets the theme in Parker, Frosted, Meeting and Demo, writes the fonts to settings.json and settings.base.json, and re-renders the wallpaper). `python3 look.py save <slug> --name "<name>"` saves the look showing now, and `look.py apply <slug>` switches from a shell. `rose-pine-original` and `terafox-green` are the first two.
- `mods/session-launcher` - prompt-driven session launcher shared with Tasks Play (Cmd+Shift+N). It routes to the repos in the manifest's `[launcher]` (work repos on the Mac, `~/Projects` on Omarchy). It is the command line strip: agent, model, effort and repo are slots in one sentence, and the request is its own multi-line section underneath. The repo slot holds the repos the request could go to, with the router's pick chosen, and says "routing…" until the router answers. Tab and Shift+Tab move between slots (Shift+Tab from the request reaches the repo in one press), Up and Down spin the focused slot, and a number picks an option. Cmd+Shift+A switches agent and Cmd+Shift+M jumps to the model slot, where two numbers pick the model and then the effort. Enter is a new line in the request, so Cmd+Enter or Cmd+Shift+S starts, from a slot too. Enter on a slot keeps the choice and goes back to the request. Esc on a slot goes back to the request, and Esc there or a click outside closes. The kit's Tasks Play opens it with a `task` prop, and the strip then says "task" and names it. Start closes the window at once while `projects.py` routes and launches in a detached process, because closing the overlay ends the mod's script. Herdr gives the keyboard to a pane that opens or closes while a window overlay is up (dialogs keep it), so the launcher and Look tryout take it back for 1.5 seconds after the panes change, through `lib/hold-keyboard.js`. A mod can only import from its own folder, so each one keeps a copy, and `test/hold-keyboard.test.cjs` fails when a copy differs.
- `lib/strip.js` - the command line strip that New session, New Omarchy session, Look presets and Run once share: a bar that drops from the top edge of the window, 860 wide or 96% of a narrower window, with slots that spin like a drum, key hints, and the slide in and out. Each of those mods keeps a copy (`lib/sync`).
- `mods/keybind-help` - shows Parker's shortcuts from `keys.json`, in Mac or Linux notation. Escape closes it.
- `mods/my-tabs` - a clone of the shipped tab bar with buttons for the side panels the layout has, plus Music where the music mod is installed (with `props.demo`, Files and Changes only, and with `props.showcase`, no tabs hidden for Showcase). In a layout with a `glances` block it drops the Tasks, Calendar, Artifacts and Factory buttons, while every `my-tabs.panel-<id>` command still works. Opening and closing a panel posts the shared `panel.motion` handshake, so Tasks and Artifacts cascade in and out. A new tab fades and rises into the bar.
- `mods/remote-session` - New Omarchy session (Cmd+Shift+H on the Mac, or the palette). Omarchy's Tailscale SSH runs in check mode, so after each check period (12 hours by default) ssh waits on a browser sign-in and Herdr shows Omarchy as unreachable. It is a command line that drops from the top edge of the window. It probes ssh, opens the sign-in link in the browser and holds one connection until it goes through (up to 5 minutes), waits for Herdr to reach the machine again (running `hc machine login` if it doesn't), then shows one sentence of slots (agent, model, effort and folder, from that machine's manifest `[launcher]` and the agents installed there) with the first message in its own multi-line section underneath. Tab and Shift+Tab move between slots, Up and Down spin the focused slot with its neighbors ghosted above and below, and a number picks an option directly. Enter is a new line in the message, so Cmd+Enter starts, from a slot too. Enter on a slot keeps the choice and goes back to the message. The strip is 860 wide, or 96% of a narrower window, where the folder is the slot that shortens (a long path keeps its last folders behind an ellipsis) and the key hints sit under the message. It opens a new space on that machine. Codex starts with `--no-daemon`. The machine is `[remote] machine` in the Mac's manifest, matched to `hc machine ls` by host. `remote.py` does the ssh work, and the strip stays open while it waits because closing an overlay ends a mod's script.
- `mods/my-files` - a clone of the shipped Files panel. A file opens as highlighted source with long lines wrapped, and a markdown file opens as rendered text. `cmd-e` opens Files and `cmd-shift-g` opens Changes on the Mac (`alt-e` and `alt-shift-g` on Omarchy), in Demo too. The header's Wrap button (`cmd-shift-z` on the Mac, `alt-z` on Omarchy) switches to sideways scrolling, and Rendered and Source (`cmd-shift-v` on the Mac, `ctrl-shift-v` on Omarchy) switch a markdown file's view. Both choices are remembered, by each layout's copy of the panel. The keys work while the panel has the keyboard. Herdr's editor colors a fixed set of languages, so `EXTENSION` and `FILENAME` in `main.js` send other file types (TypeScript, C#, TOML, Dockerfile, dot files) to the closest one.
- `mods/space-sessions` - collapsible space groups with inset dividers between session rows, expanded by default. A session working a task gets a second line with the task's title (from the `ops-tasks` CLI, so none on Omarchy), and clicking it opens Tasks scrolled to that task (shared `ops-tasks.reveal`). In Showcase (`props.showcase`) it lists only the spaces picked for it, minus hidden tabs, `Cmd+]` and `Cmd+[` skip the rest, and task lines stay off. "Showcase: choose what shows" in the palette turns on pick mode, where clicking a space or tab shows or hides it (shared `demo.showcase`). When spaces live on more than one machine, they sit under a collapsible header per machine (this machine first, others by their `hc machine ls` host name), and a collapsed machine's tabs drop out of the jump hints.
- `mods/pane-header` - the pane header: icon, name, folder, status and hover buttons, as Herdr's `pane`. Cmd+Shift+I and "Diagnose" in the palette open the `diagnose-shortcut` mod, which dispatches `pane-header.diagnose`. The focused pane's header asks "What went wrong in <session>?" and quotes the agent's last line. Enter forks a diagnostic agent with `herdr-delegate fork`. Without `~/.local/bin/herdr-delegate` (Omarchy) Diagnose stays off.
- `mods/parker-toast` - notifications that know their source (Calendar, Factory, Artifacts, Tasks, Jobs): the source's glyph and color, a bar that drains over the timeout, and a click that runs the action, opens the link or opens the source's panel. "Toast demo" in the palette posts three samples.
- `mods/revive` - recently killed terminals with their last screen. Enter resumes the Claude or Codex session (or reopens the shell) in a new tab.
- `mods/usage-limits` - from github.com/nozikov/herdr-usage-limits (commit 19fda91). It fills the whole status row, with the machine and branch on the left and the limits on the right.
- `mods/jobs` - the Jobs and Hooks panel (see above).
- `mods/music` (Mac) - Apple Music controls and Lofi Girl playlist shortcuts. Start with [Music setup](mods/music/README.md) when signed out.
- `mods/demo-mode` (Mac) - `Cmd+Shift+M` opens a chooser for the two demo tiers. Present (`p`) shows the Demo layout. Showcase (`s`) shows a copy of your layout where every work panel reads fake data from the kit's `tools/demo-data`, mods with no fake data (the call sheet, Jobs, any panel added later) are left out, the sidebar and tab bar show only the spaces and tabs picked for Showcase (the first time, the space you're in), and notifications are dropped. If the screen ever lands on a hidden space or tab (a closed tab, a pick), the sidebar moves to a shown tab (in the same space when it has one), or opens a new tab when none is left. Both pause jobs, and `Cmd+Shift+M` again goes back to the previous layout and, for Showcase, deletes `layouts/Showcase.json` so it stays out of the layout rotation. While Present shows, the keys that jump to other spaces, layouts or the picker go to the terminal. Showcase sends the same keys to the terminal except the panels it shows and `Cmd+]`/`Cmd+[` (which step through shown agents), and adds tab switching by number and order, `Cmd+W`, `Cmd+N`, `Cmd+B`, the palette, the session launcher, the wallpaper picker and run-once. Right-click menus are off in its sidebar and tab bar.
- `mods/demo-quiet` (Mac) - the notification mod for both demo tiers, which drops every notification so no session name shows mid-demo.
- `mods/run-once` (Mac) - the command line strip with one zsh command as its sentence (demo-on, demo-off). It runs the command and closes.

To enable **Codex Personal** on the Mac's usage limits, put Omarchy's machine name from `hc machine ls` in `~/.config/herdr-app/data/usage-limits/personal-machine`. The mod uses Herdr's existing connection and Omarchy's signed-in Codex via mise. Codex Personal shows only in the hover panel, not on the bar.

## Tests

`test/run` runs every herdr-app check and prints one PASS or FAIL line per step: both Python test discoveries (`test/*_test.py` and `mods/revive`), `node --test` (which finds `test/*.test.cjs` and the usage-limits tests), a syntax check of every mod module, and ruff over the whole repo with the rules in `../ruff.toml`. It finds a Python with `tomllib` (3.11 or newer) itself, and writes nothing into the repo. `agent-wt merge` runs it before it fast-forwards main, and `kit-doctor` runs it too.

```sh
herdr-app/test/run
```

`smoke/run` is the live check. It opens every panel from these mods and the kit's in a second Herdr window with fake data, and checks who has the keyboard, that nothing errors, where new terminals and sessions start and that Cmd+R reads again where a check names the CLI a panel reads. `agent-wt merge` runs it when a change touches a mod, the mod helpers in `lib/`, a layout, a machine's keys or manifest, the smoke run or `link.py`. [smoke/README.md](smoke/README.md) explains how it works and how to add a panel.

```sh
herdr-app/smoke/run
```

Run the changed mod's live check before you merge, with `herdr-app/smoke/run --only <check>` (`--list` shows the names, and each takes about 15 seconds). When you add a key, a panel state or a mod, add steps or a check for it in the same change, because a check only catches what its steps look at.

