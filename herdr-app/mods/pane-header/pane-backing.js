// vendored from dotfiles:herdr-app/lib/pane-backing.js
// Matches the terminal panes' backing over a wallpaper. A terminal paints its
// background at terminal_opacity twice (surface, then cells) over the pane
// frame's tint, so it shows 1 - (1 - frame)(1 - o)^2. Frosted keeps terminals
// at 0 and tints the frame. Without terminal_opacity the layout's own color stands.
export function paneBacking(t, layout, fallback) {
  const o = Number(layout?.terminal_opacity);
  if (!(o >= 0 && o < 1)) return fallback;
  const hex = c => /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c ?? "") ? c : null;
  const frameColor = framePane(layout);
  const frame = hex(frameColor) ?? hex(t[frameColor]);
  const color = frame ?? hex(t.background);
  if (!color) return fallback;
  const a = frame ? (frame.length === 9 ? parseInt(frame.slice(7), 16) / 255 : 1) : 0;
  return color.slice(0, 7) + Math.round((1 - (1 - a) * (1 - o) ** 2) * 255).toString(16).padStart(2, "0");
}

// The pane frame's own background (the main block's pane.background), which
// Frosted sets to a translucent tint now that terminals stay clear.
function framePane(node) {
  if (!node || typeof node !== "object") return null;
  if (typeof node.content?.pane?.background === "string") return node.content.pane.background;
  for (const v of Object.values(node)) {
    const found = Array.isArray(v) ? v.map(framePane).find(Boolean) : (v && typeof v === "object" ? framePane(v) : null);
    if (found) return found;
  }
  return null;
}

// Used by the pane cover and the review surfaces.
export function unframedPaneBacking(t, layout, fallback) {
  const o = Number(layout?.terminal_opacity);
  if (!(o >= 0 && o < 1) || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(t.background ?? "")) return fallback;
  return t.background.slice(0, 7) + Math.round((1 - (1 - o) ** 2) * 255).toString(16).padStart(2, "0");
}
