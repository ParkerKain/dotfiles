// Notifications without popups. Herdr lists every open toast as an overlay, and the docked
// browser hides its live page while any overlay is open, so a toast over the browser
// blocks clicks and Pick. When the layout opts in, the toast closes its overlay at once
// and the notification shows in places that are part of the layout:
//
// - An agent's own notification (Herdr posts one when an agent needs you or finished while
//   you weren't looking, with an agent.focus action) lights up that agent's row in the
//   Spaces sidebar. space-sessions reads shared AGENTS and clears an entry once you look.
// - Everything else shows as one line in the status row, in a block of this mod:
//   { "id": "toast-line", "type": "block", "content": { "mod": "parker-toast", "props": { "host": "line" } } }
//
// A layout with no line block keeps the classic toast.

export const ITEMS = "toast.items";
export const AGENTS = "toast.agents";
export const MAX_ITEMS = 6;

// The host kinds ("line") this layout shows, skipping anything under a hidden node.
export function hostsIn(node, hidden = false) {
  if (!node) return [];
  const gone = hidden || Boolean(node.hidden);
  const blocks = [node.content, ...(node.floating ?? []).map(f => f?.content)];
  const own = gone ? [] : blocks.filter(c => c?.mod === "parker-toast" && c.props?.host).map(c => c.props.host);
  return [...own, ...(node.children ?? []).flatMap(c => hostsIn(c, gone))];
}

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

// The shared list, always an array.
export const itemsOf = value => (Array.isArray(value) ? value : []);

// A notification's props as an item: the overlay id dropped, an id and arrival time added.
export function toItem(p, now = Date.now()) {
  const { overlay: _overlay, ...rest } = p;
  return { ...rest, id: `${now}-${Math.random().toString(36).slice(2, 8)}`, at: now };
}

// Items still showing: one with a timeout leaves when it runs out. Errors and items with no
// timeout stay until clicked.
export function live(items, now = Date.now()) {
  return items.filter(n => n.level === "error" || !(Number(n.timeout) > 0) || now - n.at < Number(n.timeout));
}
