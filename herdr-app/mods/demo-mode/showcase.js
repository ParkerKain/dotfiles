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
// Mods that show nothing private, kept as they are. Files and Changes show the picked space's own
// folder, as Present does. Every mod in neither list (the call sheet, Jobs, anything added to the
// layout later) is dropped, so a new panel can't bring real data into Showcase.
export const SAFE = ["workspace-chrome", "usage-limits", "pane", "pane-header", "my-files", "my-changes"];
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
      node[key] = node[key].filter((child) => !modOf(child) || FAKE_DATA.includes(modOf(child)) || SAFE.includes(modOf(child)));
      node[key].forEach(visit);
    }
    if (node.type === "stack" && node.active && !node.children?.some((c) => c.id === node.active)) node.active = node.children?.[0]?.id;
  };
  visit(copy);
  copy.toast = "demo-quiet";
  return copy;
}

// The picks to use on entering Showcase, without ids of spaces and tabs that are gone. With no
// open space picked, the space you're in shows, so the first Showcase never shows every space.
export function seedPicks(picks, allSpaces) {
  const ids = new Set(allSpaces.map((s) => s.id));
  const tabIds = new Set(allSpaces.flatMap((s) => (s.tabs ?? []).map((t) => t.id)));
  const spaces = (Array.isArray(picks?.spaces) ? picks.spaces : []).filter((id) => ids.has(id));
  const hidden = (Array.isArray(picks?.hidden_tabs) ? picks.hidden_tabs : []).filter((id) => tabIds.has(id));
  const active = allSpaces.find((s) => s.active)?.id;
  if (spaces.length || !active) return { spaces, hidden_tabs: hidden };
  return { spaces: [active], hidden_tabs: hidden };
}

// Where the screen must be so it never shows a hidden space or tab: the active tab if it's
// shown, else the first shown tab of the first picked space that has one. Null: nothing can show.
// `move` says whether that differs from what shows now.
export function landing(allSpaces, picks) {
  const shown = new Set(picks.spaces), hidden = new Set(picks.hidden_tabs);
  const visibleTabs = (s) => (shown.has(s.id) ? (s.tabs ?? []).filter((t) => !hidden.has(t.id)) : []);
  const active = allSpaces.find((s) => s.active);
  const space = active && visibleTabs(active).length ? active : allSpaces.find((s) => visibleTabs(s).length);
  if (!space) return null;
  const tabs = visibleTabs(space);
  const tab = tabs.find((t) => t.active) ?? tabs[0];
  return { space: space.id, tab: tab.id, move: space !== active || !tab.active };
}
