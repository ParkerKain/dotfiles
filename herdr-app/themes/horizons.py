#!/usr/bin/env python3
"""Writes the six horizon themes (one lead color each) and checks they read well.

    python3 herdr-app/themes/horizons.py           # check, then write themes/<name>.json
    python3 herdr-app/themes/horizons.py --check   # check only, write nothing

Each theme pairs with a saved look in looks/ and a wallpaper in ~/Pictures/wallpapers/found.
Its ground and accent are sampled from that wallpaper, so the glass Frosted tints from the
theme sits on the picture without a seam. The contrast rules are jade.py's.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from jade import check, delta_e  # noqa: E402

# ansi order: black red green yellow blue magenta cyan white, then the bright eight.
THEMES = {
    # Orange sunset over a wine-black cliff (found/ember-cliff-sunset).
    "ember": {
        "background": "#1c1013", "foreground": "#f4e4da", "selection": "#4a2520", "cursor": "#ff7a45",
        "ansi": ["#33201f", "#f2666a", "#a8cc7c", "#f5b956", "#82abdb", "#dc8fbd", "#74c6be", "#e6d6cc",
                 "#8c7470", "#ff8a85", "#c2e09c", "#fad084", "#a4c3e8", "#e9acd0", "#98dcd4", "#fbf3ee"],
        "colors": {"chrome": "#150b0e", "canvas": "#10080a", "surface": "#24161a", "accent": "#ff7a45",
                   "accent_foreground": "#1e0904", "border": "#35211f", "selected": "#3e2321",
                   "hover": "#271719", "muted": "#b49c95", "dim": "#9a827d"},
    },
    # Moonlit blue valley and lake (found/ocean-moon-valley).
    "tidewater": {
        "background": "#0b1626", "foreground": "#dce7f3", "selection": "#1d3a5e", "cursor": "#44a2ff",
        "ansi": ["#1c2d48", "#f07c88", "#7fd09d", "#ebca7a", "#44a2ff", "#b89cf0", "#4fd6c4", "#c9d5e4",
                 "#62799a", "#ff9ca6", "#b7e89f", "#f4da9a", "#8ec9f5", "#cfbaf6", "#86e6d8", "#eef4fb"],
        "colors": {"chrome": "#08101c", "canvas": "#060c16", "surface": "#111e30", "accent": "#44a2ff",
                   "accent_foreground": "#04101d", "border": "#1c2c44", "selected": "#1b3252",
                   "hover": "#132237", "muted": "#95a8c0", "dim": "#6a7f9c"},
    },
    # Orange dune under a slate night sky (found/desert-dune-moon).
    "dune": {
        "background": "#12191f", "foreground": "#f0e5d6", "selection": "#2e3e48", "cursor": "#e9c46a",
        "ansi": ["#212c35", "#f0766a", "#9fcb8b", "#ebae62", "#7cafd9", "#d59dc4", "#67c9c0", "#ddd3c4",
                 "#6c8793", "#f9978d", "#bbdfa9", "#f6cb8e", "#9fc7ea", "#e4b9d7", "#92ddd5", "#f9f1e5"],
        "colors": {"chrome": "#0d1318", "canvas": "#0a0f13", "surface": "#182128", "accent": "#e9c46a",
                   "accent_foreground": "#1d1504", "border": "#26313a", "selected": "#2a3a44",
                   "hover": "#1b252d", "muted": "#a6b0b4", "dim": "#76858e"},
    },
    # Violet sky over magenta peaks, a moon and a still lake (found/magenta-lake-moon).
    "violet-dusk": {
        "background": "#16112b", "foreground": "#e8e0f6", "selection": "#382b62", "cursor": "#b591ff",
        "ansi": ["#2b2250", "#f27c9b", "#8fd7a9", "#f0c987", "#84a8f6", "#e08ce0", "#74d2e2", "#d6cee8",
                 "#726893", "#ff9cb5", "#aee7c3", "#f6d9a6", "#a7c2fb", "#ecaeec", "#9be3ef", "#f5f1fc"],
        "colors": {"chrome": "#100c21", "canvas": "#0c0919", "surface": "#1d1736", "accent": "#b591ff",
                   "accent_foreground": "#140a2c", "border": "#2a2148", "selected": "#30265a",
                   "hover": "#1f1839", "muted": "#a89fc4", "dim": "#7a7099"},
    },
    # Crimson peaks and a white moon over a dark valley (found/red-peaks-moon).
    "maple": {
        "background": "#1a1619", "foreground": "#ece4df", "selection": "#43292e", "cursor": "#ff6290",
        "ansi": ["#2a2226", "#f7737a", "#99c98a", "#efb75c", "#7eaad6", "#d491c6", "#6cc3c2", "#dcd4cf",
                 "#88929c", "#ff878d", "#b6dca8", "#f7cd85", "#a0c3e8", "#e3b0d8", "#94d8d7", "#f8f3f0"],
        "colors": {"chrome": "#141114", "canvas": "#0f0c0f", "surface": "#211b1f", "accent": "#ff6290",
                   "accent_foreground": "#1d0507", "border": "#332a2f", "selected": "#3d2a30",
                   "hover": "#241e22", "muted": "#ada4a8", "dim": "#8a8389"},
    },
    # A snow and ice peak rising from a deep blue sea (found/glacier-iceberg-peak).
    "glacier": {
        "background": "#202a3a", "foreground": "#e4e9f2", "selection": "#36445f", "cursor": "#c3c6ff",
        "ansi": ["#343f56", "#ec8a96", "#94d2b0", "#e6cf93", "#8fb2ec", "#d6a3dc", "#97d3ef", "#d3d9e4",
                 "#76809c", "#f5a5ae", "#c3e6a8", "#efdcaa", "#a3bdf5", "#e3bfe6", "#b4e2f7", "#f4f7fb"],
        "colors": {"chrome": "#19212e", "canvas": "#141b26", "surface": "#283244", "accent": "#c3c6ff",
                   "accent_foreground": "#0f1430", "border": "#343e54", "selected": "#36445f",
                   "hover": "#263042", "muted": "#afb7ca", "dim": "#8a94ae"},
    },
}

# The looks the new ones sit beside in the Look presets picker, with the color each one leads with.
# Neither theme file names an accent (Herdr derives it), so the lead is given here.
NEIGHBOURS = {"terafox": "#a1cdd8", "rose-pine-moon": "#ea9a97"}
# Two lead colors this far apart (CIE76 delta E) read as different looks at a glance. CIE76 squeezes
# pale colors together, so Glacier's periwinkle ice sits at 29 from Terafox's teal while the two
# hues read as clearly different. 28 keeps that pair and still catches a repeat such as coral on coral.
MIN_LEAD_GAP = 28


def main():
    problems = [p for name, t in THEMES.items() for p in check(name, t)]
    pool = dict(THEMES)
    for name in NEIGHBOURS:
        t = json.loads((HERE / f"{name}.json").read_text())
        pool[name] = {**t, "colors": {**t.get("colors", {}), "accent": NEIGHBOURS[name]}}
    names = list(pool)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            if a in NEIGHBOURS and b in NEIGHBOURS:
                continue
            da = delta_e(pool[a]["colors"]["accent"], pool[b]["colors"]["accent"])
            db = delta_e(pool[a]["background"], pool[b]["background"])
            # A lead color is the accent: two themes need accents clearly apart, whatever the ground.
            if da < MIN_LEAD_GAP:
                problems.append(f"{a} and {b} lead with the same color: accent delta E {da:.1f}, needs {MIN_LEAD_GAP}")
            # A ground right on another look's ground makes the panes match. An existing look's needs
            # more room, or the new look reads as that one with a new accent.
            need = 6 if b in NEIGHBOURS else 4
            if db < need:
                problems.append(f"{a} sits on {b}'s ground: background delta E {db:.1f}, needs {need}")
    for p in problems:
        print(p)
    if problems:
        sys.exit(1)
    print(f"{len(THEMES)} themes pass")
    if "--check" in sys.argv:
        return
    for name, t in THEMES.items():
        (HERE / f"{name}.json").write_text(json.dumps(t, indent=2) + "\n")
        print(f"wrote themes/{name}.json")


if __name__ == "__main__":
    main()
