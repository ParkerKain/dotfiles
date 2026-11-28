// The Showcase layout: a copy of the layout you were in, with every panel that shows work data
// reading fake data instead (props.showcase), the sidebar limited to the spaces picked for it,
// and notifications dropped. Pure functions, tested in test/demo-mode.test.cjs.

export const PRESENT = "Demo";
export const SHOWCASE = "Showcase";
// Showcase's sidebar picks: { spaces: [ids shown], hidden_tabs: [ids hidden in them] }.
export const PICKS = "demo.showcase";

// Mods that read Parker's work data or name his spaces. Each one honors props.showcase: the
// kit's panels read tools/demo-data, space-sessions and my-tabs show only the picked spaces and tabs.
export const FAKE_DATA = ["ops-tasks", "day-view", "day-strip", "glances", "artifacts", "factory", "lock-in",
  "claude-usage", "space-sessions", "my-tabs"];
// Mods with no fake data, dropped from Showcase.
export const DROPPED = ["call-sheet"];
// Layouts Showcase never copies: the demo tiers themselves, and Meeting (its call sheet is the point).
const NOT_A_BASE = [PRESENT, SHOWCASE, "Meeting"];

// The layout to copy: the one showing, unless it's a demo tier or Meeting, then Parker.
export function baseFor(current, available) {
  if (current && !NOT_A_BASE.includes(current) && available.includes(current)) return current;
  return "Parker";
}

const modOf = (node) => node?.content?.mod;

// Returns a new layout tree; `tree` is left as it was.
export function showcaseLayout(tree) {
  const copy = JSON.parse(JSON.stringify(tree));
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (FAKE_DATA.includes(modOf(node))) node.content.props = { ...(node.content.props ?? {}), showcase: true };
    for (const key of ["children", "floating"]) {
      if (!Array.isArray(node[key])) continue;
      node[key] = node[key].filter((child) => !DROPPED.includes(modOf(child)));
      node[key].forEach(visit);
    }
    if (node.type === "stack" && node.active && !node.children?.some((c) => c.id === node.active)) node.active = node.children?.[0]?.id;
  };
  visit(copy);
  copy.toast = "demo-quiet";
  return copy;
}

// The picks to use on entering Showcase. With nothing picked yet, the space you're in shows, so
// the first Showcase never lands on a screen of every space.
export function seedPicks(picks, activeSpace) {
  const spaces = Array.isArray(picks?.spaces) ? picks.spaces : [];
  const hidden = Array.isArray(picks?.hidden_tabs) ? picks.hidden_tabs : [];
  if (spaces.length || !activeSpace) return { spaces, hidden_tabs: hidden };
  return { spaces: [activeSpace], hidden_tabs: hidden };
}

// Where to land on entering Showcase so the screen never shows a hidden space or tab: the active
// space and tab if they're shown, else the first shown space's first shown tab. Null: stay.
export function landing(allSpaces, picks) {
  const shown = new Set(picks.spaces), hidden = new Set(picks.hidden_tabs);
  const visible = (s) => shown.has(s.id);
  const active = allSpaces.find((s) => s.active);
  const space = active && visible(active) ? active : allSpaces.find(visible);
  if (!space) return null;
  const tabs = (space.tabs ?? []).filter((t) => !hidden.has(t.id));
  const tab = tabs.find((t) => t.active) ?? tabs[0] ?? null;
  return { space: space.id, tab: tab?.id ?? null, move: space !== active || !tab?.active };
}
