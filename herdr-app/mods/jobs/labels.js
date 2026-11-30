// vendored from dotfiles:herdr-app/lib/labels.js
// Jump labels, easiest keys first; past single letters, two-letter labels behind reserved prefixes.
const KEYS = "asdfghjklqwertyuiopzxcvbnm";
export function labels(n) {
  let p = 0;
  while (KEYS.length - p + p * KEYS.length < n && p < KEYS.length) p++;
  const out = KEYS.slice(0, KEYS.length - p).split("").slice(0, n);
  for (const prefix of KEYS.slice(KEYS.length - p)) for (const k of KEYS) if (out.length < n) out.push(prefix + k);
  return out;
}
