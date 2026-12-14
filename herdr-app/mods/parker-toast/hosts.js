// Notifications without popups. Herdr lists every open toast as an overlay, and the docked
// browser hides its live page while any overlay is open, so a toast over the browser blocks
// clicks and Pick. So the toast closes its overlay at once:
//
// - An agent's own notification (Herdr posts one when an agent needs you or finished while
//   you weren't looking, with an agent.focus action) lights up that agent's row in the
//   Spaces sidebar. space-sessions reads shared AGENTS and clears an entry once you look.
//   With the sidebar hidden, it shows as the classic toast instead.
// - Every other notification is dropped.

export const AGENTS = "toast.agents";

// Whether a block of this mod shows (it and every node above it not hidden).
export function shows(node, mod, hidden = false) {
  if (!node) return false;
  const gone = hidden || Boolean(node.hidden);
  if (!gone && node.content?.mod === mod) return true;
  return (node.children ?? []).some(c => shows(c, mod, gone));
}

// The terminal an agent notification is about: its click goes to that agent.
export function agentOf(p) {
  const a = p?.action;
  if (!a || !["agent.focus", "pane.focus"].includes(a.name)) return null;
  const t = a.args?.terminal;
  return typeof t === "string" && t ? t : null;
}
