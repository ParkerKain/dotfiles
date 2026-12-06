// vendored from dotfiles:herdr-app/lib/color.js
// Scale a theme color's alpha, keeping any alpha it already has.
export const alpha = (hex, a) => {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex ?? "");
  return m ? "#" + m[1] + Math.round(a * (m[2] ? parseInt(m[2], 16) / 255 : 1) * 255).toString(16).padStart(2, "0") : hex;
};

// Calendar only adds alpha to colors that are already opaque.
export function opaqueAlpha(color, a) {
  return /^#[0-9a-f]{6}$/i.test(color ?? "") ? color + Math.round(a * 255).toString(16).padStart(2, "0") : color;
}
