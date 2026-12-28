# CLAUDE.md

Guidance for agents working inside this repo.

This repo has two CLAUDE.md files. This one describes the repo and stays out of `~` (`.stow-local-ignore` skips it, so it never becomes a home-level instruction file). `.claude/CLAUDE.md` is linked to `~/.claude/CLAUDE.md` and is global in Claude Code. It only imports Parker Core's preferences and the DevClarity kit's context, so edit those sources instead.

## What this repo is

Machine config for Parker's work Mac, his personal Omarchy machine and the Mac Mini that runs his personal Pi Roam server ([docs/mac-mini.md](docs/mac-mini.md)). Most work happens in `herdr-app/`, the config for the Herdr desktop app on both machines. Agent-facing pieces (context, skills, the CLIs skills call, and the Herdr mods those skills drive) live in parker-agent-kit. The kit README's "What goes here versus dotfiles" section has the rule.

## herdr-app

`herdr-app/` holds Herdr's shared settings, themes, layouts, UI mods, each machine's keys and manifest, the job engine (`jobs/job`) with the Jobs panel, and `kit-doctor`. [herdr-app/README.md](herdr-app/README.md) explains how the two machines split, how `link.py` links them, jobs and hooks, kit-doctor and every mod. Read it before changing anything there.

## Tests

```sh
herdr-app/test/run
```

It runs the Python test discoveries, `node --test`, a syntax check of every mod module and ruff (rules in `ruff.toml`). `agent-wt merge` runs it before it fast-forwards main.

`herdr-app/smoke/run` is the live check of every mod in a second Herdr window. Run the changed mod's live check before you merge, with `herdr-app/smoke/run --only <check>` (`--list` shows the names, and each takes about 15 seconds). When you add a key, a panel state or a mod, add steps or a check for it in the same change, because a check only catches what its steps look at. Checks for these mods are in `herdr-app/smoke/panels.json`, and its README lists every step.

## How linking works

- **Mac shell and app config.** The files in `~` are relative symlinks into this checkout, in the layout stow makes (`~/.zshrc`, `~/zsh`, `~/Brewfile`, `~/.config/nvim`, `~/.claude/CLAUDE.md` and the others below). `.stow-local-ignore` lists what stow skips. `herdr-app/`, `herdr/`, `docs/` and `tests/` are not linked into `~` today and `stow .` would link them, so add a new link by hand, relative to the link's folder (`~/.zshrc -> dotfiles/.zshrc`, `~/.config/nvim -> ../dotfiles/.config/nvim`).
- **Herdr app.** `python3 ~/dotfiles/herdr-app/link.py` links this machine's share of `herdr-app/` into `~/.config/herdr-app/` and `~/.local/bin/` (`--check` shows what differs). Run it from `~/dotfiles`, not a worktree.
- **Omarchy.** `./install-omarchy.sh git|neovim|herdr` links only those three, and never replaces Omarchy's own config. See [docs/omarchy.md](docs/omarchy.md).

## Shell

- `.zshrc` sets the core environment and sources every file in `zsh/` (`CONFIG_ROOT` is `~`), so a new file in `zsh/` is active in the next shell.
- `zsh/main.zshrc` has aliases and small functions. `zsh/fzf.zshrc` sets up fzf. `zsh/herdr-codex.zshrc` starts `claude` and `codex` with the skills of the app the shell runs in (the kit's `agent-surface`), and runs Codex with `--no-daemon` inside Herdr. `zsh/training.zshrc` has `new-training` and `train` for DevClarity training sessions, which use `gum` for prompts. `zsh/pi-profiles.zshrc` defines `pi-work` and `pi-personal` for the Pi coding agent (an npm global under nvm), and `.zshrc` wraps `pi` so a resumed session keeps its profile.
- `work_mac.zshrc`, `devclarity-mac.zshrc` and the other machine-only files are gitignored. Put machine-specific config in a gitignored file.

## Other config

| Path | What it is |
|------|------------|
| `.config/nvim/` | Neovim. lazy.nvim loads each file in `lua/plugins/` (`{ import = "plugins" }` in `lua/config/lazy.lua`). LSPs use native `vim.lsp.enable` in `init.lua`. Leader is Space, local leader is `\`. |
| `.config/ghostty/` | Ghostty terminal. |
| `.config/alacritty/` | Alacritty terminal, with theme files imported by `alacritty.toml`. |
| `.config/aerospace/` | AeroSpace tiling window manager. |
| `.config/starship.toml` | Starship prompt. |
| `.config/bat/` | bat themes (Catppuccin). |
| `.config/git/` | Shared git ignore rules, also used on Omarchy. |
| `.tmux.conf`, `.tmux/`, `.config/tmuxinator/` | tmux and tmuxinator. tmux is still installed. |
| `.pi/` | Pi extensions, linked into `~/.pi/shared/extensions/`. |
| `herdr/` | The retired Herdr terminal app's config and scripts. `train` still reaches the old `herdr` CLI through training-ops, and the Herdr app plays `herdr/sounds/wood-knock.mp3` (made by `make-wood-knock.py` beside it). |
| `tests/` | Old tmux and Pi shell tests. No runner calls them. |
| `Brewfile` | Homebrew packages and casks (`brew bundle`). |
| `ruff.toml` | Lint rules for the Python here. |

## Keep-awake agent

`Library/LaunchAgents/com.parker.caffeinate.plist` runs `caffeinate -di` at login and keeps it running, so the Mac doesn't idle-sleep and Herdr stays reachable remotely. `-d` also keeps the display on. `~/Library/LaunchAgents/com.parker.caffeinate.plist` links to it, and no install script makes that link. `com.parker.pi-roam.plist` beside it keeps Pi Roam open on the Mac Mini and is linked the same way there. On a new Mac:

```sh
ln -s ../../dotfiles/Library/LaunchAgents/com.parker.caffeinate.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.parker.caffeinate.plist
```

`launchctl list | grep caffeinate` shows it running.

## Applying changes

- Shell: open a new terminal, or `source ~/.zshrc`.
- Neovim: changes load on the next launch. Run `:Lazy sync` after plugin changes.
- Herdr mods: see "Linking" in the herdr-app README for refreshing a mod behind an existing link.
