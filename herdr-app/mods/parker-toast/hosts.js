// Toast hosts: floating blocks in the layout that show notifications in place of the
// bottom-right toast. Herdr lists every open toast as an overlay, and the docked browser
// hides its live page while any overlay is open, so a toast over the browser blocks
// clicks and Pick. A host is a floating block, which Herdr doesn't count as an overlay.
//
// A layout opts in with a floating block of this mod and a `host` prop:
//   "floating": [{ "id": "toast-dock", "content": { "mod": "parker-toast", "props": { "host": "dock" } }, ... }]
// The toast overlay then hands its notification to the hosts through shared state and
// closes at once. A layout with no host keeps the classic toast.

export const ITEMS = "toast.items";
export const MAX_ITEMS = 6;

// The host kinds ("dock", "pill") the layout shows, skipping blocks under a hidden node.
export function hostsIn(node, hidden = false) {
  if (!node) return [];
  const gone = hidden || Boolean(node.hidden);
  const own = gone ? [] : (node.floating ?? [])
    .filter(f => f?.content?.mod === "parker-toast" && f.content.props?.host)
    .map(f => f.content.props.host);
  return [...own, ...(node.children ?? []).flatMap(c => hostsIn(c, gone))];
}

// The shared list, always an array.
export const itemsOf = value => (Array.isArray(value) ? value : []);

// A notification's props as a host item: the overlay id dropped, an id and arrival time added.
export function toItem(p, now = Date.now()) {
  const { overlay: _overlay, ...rest } = p;
  return { ...rest, id: `${now}-${Math.random().toString(36).slice(2, 8)}`, at: now };
}

// Items still showing: one with a timeout leaves when it runs out, one without stays until clicked.
export function live(items, now = Date.now()) {
  return items.filter(n => !(Number(n.timeout) > 0) || now - n.at < Number(n.timeout));
}
