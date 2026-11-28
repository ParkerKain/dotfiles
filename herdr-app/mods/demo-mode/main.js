// demo-mode: two demo tiers behind Cmd+Shift+M.
//
// - Present (p): the Demo layout. No sidebar, the tab bar shows Files and Changes only, and
//   notifications are dropped. For a plain screen share of one space.
// - Showcase (s): the layout you were in (Parker or Frosted), copied to layouts/Showcase.json with
//   every work panel on fake data from the kit's tools/demo-data (props.showcase), the sidebar
//   limited to the spaces picked for it, and notifications dropped. For showing the whole setup and
//   several agents at once. "Showcase: choose what shows" in the palette picks the spaces and tabs.
//   The first Showcase shows only the space you're in.
//
// Cmd+Shift+M opens a small chooser; Enter takes the tier used last. Pressed while either tier
// shows, it goes straight back to the layout from before. Both tiers pause scheduled jobs and hooks
// (`job pause --by demo`, shown in the Jobs panel); leaving resumes them unless the pause was made
// by hand. While a tier shows, the keys that jump to other spaces, layouts or the picker go to the
// terminal instead (keys.json).
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, home, layouts, openOverlay, props, readTextFile, run, setShared, shared, spaces, theme, writeTextFile } from "herdr";
import { PICKS, PRESENT, SHOWCASE, baseFor, landing, seedPicks, showcaseLayout } from "./showcase.js";

const showcasePath = () => `${appHome()}/layouts/${SHOWCASE}.json`;

// The job engine (herdr-app/jobs/job), linked here by link.py.
const BEFORE = "demo-mode.before", TIER = "demo-mode.tier";
const JOB = () => `${home()}/.local/bin/job`;
const TIERS = [
  { key: "p", name: "Present", layout: PRESENT, about: "No sidebar. Files and Changes only. One space on screen." },
  { key: "s", name: "Showcase", layout: SHOWCASE, about: "Every panel and the sidebar, on fake data." },
];

// Pause or resume jobs, then tell the Jobs panel to reload. A failure must not block the switch.
function jobs(command) {
  exec(JOB(), [command, "--by", "demo"], { timeout: 20000 })
    .then(() => setShared("jobs.refresh", Date.now()))
    .catch(() => {});
}

// Writes layouts/Showcase.json from the layout showing now.
async function writeShowcase() {
  const base = baseFor(shared("layout"), layouts());
  const dir = `${appHome()}/layouts`;
  const source = await readTextFile(`${dir}/${base}.json`);
  if (!source) throw new Error(`layouts/${base}.json is missing`);
  const text = JSON.stringify(showcaseLayout(JSON.parse(source)), null, 2) + "\n";
  const path = showcasePath();
  const old = await readTextFile(path);
  if (old !== text) await writeTextFile(path, text, old);
}

export default class DemoMode extends View {
  init(_props, cx) {
    this.error = "";
    this.busy = false;
    if (checking()) return;
    this.handle = cx.focus_handle();
    this.choosing = Boolean(props()?.choose);
    if (this.choosing) {
      this.handle.focus();
      const last = shared(TIER);
      this.sel = Math.max(0, TIERS.findIndex(x => x.key === last));
      return;
    }
    // The key's own overlay: close it first, since an open dialog would cover the demo screen.
    const id = props()?.overlay;
    if (id) closeOverlay(id);
    if ([PRESENT, SHOWCASE].includes(shared("layout"))) this.leave();
    else openOverlay({ mod: "demo-mode", kind: "dialog", width: 460, height: 236, props: { choose: true } });
  }

  // The layout before the demo lives in shared state: the chooser and the key's own overlay are
  // separate instances, and their browser storage isn't shared.
  leave() {
    const before = shared(BEFORE);
    run("layout.switch", { name: layouts().includes(before) && ![PRESENT, SHOWCASE].includes(before) ? before : "Parker" });
    jobs("resume");
    // Showcase.json is written fresh on every start. Removing it keeps Showcase out of the layout
    // rotation (Cmd+Shift+L, the layout menu), which would skip the landing check and the job pause.
    exec("rm", ["-f", showcasePath()]).catch(() => {});
  }

  enter(i, cx) {
    const tier = TIERS[i];
    if (!tier || this.busy) return;
    this.busy = true; this.error = ""; cx.notify();
    cx.spawn(async cx => {
      try {
        if (tier.layout === SHOWCASE) {
          const picks = seedPicks(shared(PICKS), spaces());
          const land = landing(spaces(), picks);
          if (!land) throw new Error("every picked space is empty or hidden. Pick a space and tab with \"Showcase: choose what shows\".");
          await writeShowcase();
          setShared(PICKS, picks);
          if (land.move) {
            run("space.select", { id: land.space });
            run("tab.select", { id: land.tab });
          }
        }
        setShared(TIER, tier.key);
        setShared(BEFORE, shared("layout"));
        jobs("pause");
        run("layout.switch", { name: tier.layout });
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = `Could not start ${tier.name}: ${e?.message ?? e}`;
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    if (!this.choosing) return div();
    const t = theme();
    const picks = shared(PICKS);
    const count = Array.isArray(picks?.spaces) ? picks.spaces.filter(id => spaces().some(s => s.id === id)).length : 0;
    const key = s => div().px(5).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.muted).child(s);
    const row = (x, i) => {
      const on = i === this.sel;
      const note = x.layout === SHOWCASE ? (count ? ` Sidebar: ${count} picked space${count === 1 ? "" : "s"}.` : " Sidebar: the space you're in.") : "";
      return h_flex().id(`tier-${x.key}`).gap(10).items_center().px(10).py(8).rounded(8).cursor_pointer()
        .border_1().border_color(on ? t.accent : "#00000000").bg(on ? t.selected : "#00000000")
        .hover(s => s.bg(t.hover))
        .on_click((_e, cx) => this.enter(i, cx))
        .child(key(x.key.toUpperCase()))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(13.5).font_semibold().child(x.name))
          .child(div().text_size(11).text_color(t.muted).child(x.about + note)));
    };
    return v_flex().id("demo-mode").track_focus(this.handle).size_full().bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        const k = e.key, at = TIERS.findIndex(x => x.key === k);
        if (k === "escape") closeOverlay(props().overlay);
        else if (at >= 0) this.enter(at, cx);
        else if (k === "down" || k === "j" || k === "up" || k === "k") { this.sel = (this.sel + 1) % TIERS.length; cx.notify(); }
        else if (k === "enter") this.enter(this.sel, cx);
        else return;
        cx.stop_propagation();
      })
      .child(div().px(14).py(10).border_b(1).border_color(t.border).text_size(13).font_semibold().child(this.busy ? "Starting…" : "Demo mode"))
      .child(v_flex().p(8).gap(4).children(TIERS.map(row))
        .when(!!this.error, el => el.child(div().px(8).text_size(11.5).text_color(t.blocked ?? t.muted).child(this.error))))
      .child(h_flex().items_center().gap(5).px(14).py(7).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
        .child(key("↵")).child("start").child(key("esc")).child("close")
        .child(div().flex_1())
        .child("Palette: Showcase: choose what shows"));
  }
}
