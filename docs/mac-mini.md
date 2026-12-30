# Mac Mini

The Mac Mini is Parker's personal Pi Roam server. It runs its own Pi for personal work, and the work Mac keeps the work Pi. Neither Pi has the other computer as a machine, so their files stay apart.

## What it uses from this repo

- The shell, git, Neovim, Ghostty, tmux and AeroSpace config, linked into `~` the way the work Mac links them (see "How linking works" in [CLAUDE.md](../CLAUDE.md)).
- `Library/LaunchAgents/com.parker.pi-roam.plist`, which opens Pi Roam at login and every five minutes.
- Nothing from `herdr-app/`. Herdr is not installed there.

`.zshrc` skips starship, direnv, rbenv and cargo when they are missing, so the same file loads on the Mini. Mini-only shell lines go in `zsh/mac-mini.zshrc`, which git ignores.

`.claude/CLAUDE.md` is not linked on the Mini, because it imports the DevClarity kit's work context. Pi's own agent there reads `~/.config/pi/AGENTS.md`, which parker-plugins builds from Parker Core.

## Pi Roam

- The Pi Roam app from Earendil's download page is in `/Applications`, and it keeps itself up to date. Its server listens on `127.0.0.1:8799`.
- `~/.local/bin/pi-roam` runs the `pi-roam` command of the newest runtime the app unpacked (`pi-roam status`, `apply`, `plugin list`, `login`).
- Tailscale serves it at `https://parkers-mac-mini.tailf01b89.ts.net` (`tailscale serve --bg 8799`). That name is listed under Global, Settings, Public address in the Pi, because Pi refuses host names it doesn't know.
- The Pi is signed in to Radius under the Personal organization with remote access on, so it also opens from any browser through Radius.
- The Mini has 8 GB of memory. Each open session is a process of its own, so close sessions that are done.

## Kept in step with the work Mac

`roam-sync` in parker-plugins keeps the plugins, shortcuts and plugin settings of both Pis as its `roam/` folder says. What they share is in `roam/shared.toml`, and what differs is in one file per machine. A change merged to `main` in a plugin's repo is live on both Macs within about five minutes. `~/.config/parker/machine` holds this Mac's name, `mac-mini`. `roam-sync status` says what is wrong, and `roam-sync check` compares and changes nothing. The setup steps are in that folder's README.

This repo is not part of the sync. Pull it by hand.

## The keep-open agent on a new Mac

```sh
ln -s ../../dotfiles/Library/LaunchAgents/com.parker.pi-roam.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.parker.pi-roam.plist
```

Pi runs as the logged-in user, so the Mini needs automatic login for the Pi to come back after a reboot with no one there. macOS only allows automatic login with FileVault off.

## Isolation

- "Add this device to Radius" stays off on both Macs. Turning it on would make that Mac a machine every other Pi on the Radius account can work on.
- No SSH host or Radius machine for the other computer is added to either Pi.
- No DevClarity repo, token or sign-in goes on the Mini.
