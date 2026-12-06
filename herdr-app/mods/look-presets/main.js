// look-presets: the saved looks in herdr-app/looks/ (theme, fonts, Frosted wallpaper), as one
// spinning slot in the command line strip. Up and Down turn it and Enter switches to the look. herdr-app/look.py does the work: `look.py save <slug>` adds a preset from the
// look showing now, and `look.py apply <slug>` is what Enter runs.
import { holdKeyboard } from "./hold-keyboard.js";
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, props, settings, theme, themes } from "herdr";
import { frame, hints, line, screen, section, slot, tag, turn, SLIDE_MS } from "./strip.js";

export default class LookPresets extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    holdKeyboard(cx, () => this.closing || this.handle.is_focused(), () => this.handle.focus());
    this.items = [];
    this.current = null;
    this.sel = 0;
    this.error = "";
    // The strip mounts above the window's edge and slides down a frame later.
    this.shown = checking();
    this.closing = false;
    if (checking()) return;
    cx.timer.after(30, cx => { this.shown = true; cx.notify(); });
    cx.spawn(async cx => {
      try {
        // look.py sits two folders above this mod's real folder (herdr-app/mods/look-presets).
        const dir = (await exec("readlink", ["-f", `${appHome()}/mods/look-presets`])).stdout.trim();
        this.lookPy = dir.replace(/\/mods\/look-presets$/, "/look.py");
        const list = await exec("python3", [this.lookPy, "list", "--json"]);
        const now = await exec("python3", [this.lookPy, "current"]);
        this.items = JSON.parse(list.stdout || "[]");
        this.current = JSON.parse(now.stdout || "null");
        const at = this.items.findIndex(x => this.matches(x));
        if (at >= 0) this.sel = at;
        if (!this.items.length) this.error = "No presets yet. Save one with: python3 ~/dotfiles/herdr-app/look.py save <name>";
      } catch (e) {
        this.error = `Could not read presets: ${e?.message ?? e}`;
      }
      cx.notify();
    });
  }

  matches(x) {
    const c = this.current;
    return !!c && x.theme === c.theme && x.font === c.font && x.ui_font === c.ui_font
      && (x.wallpaper?.path ?? null) === (c.wallpaper?.path ?? null);
  }

  apply(i) {
    const x = this.items[i];
    if (!x || !this.lookPy) return;
    // Applying visits each layout to set its theme, which would close this popup anyway. The
    // process keeps running after the popup goes.
    exec("python3", [this.lookPy, "apply", x.slug], { timeout: 600000 });
    closeOverlay(props().overlay);
  }

  // Esc and a click outside: the strip slides back up, then the overlay closes.
  dismiss(cx) {
    if (this.closing) return;
    this.closing = true;
    cx.notify();
    cx.timer.after(SLIDE_MS + 30, () => closeOverlay(props().overlay));
  }

  onKey(e, cx) {
    const k = e.key;
    if (k === "escape") this.dismiss(cx);
    else if ((k === "down" || k === "j") && this.items.length) { this.sel = this.items.indexOf(turn(this.items, this.sel, 1)); cx.notify(); }
    else if ((k === "up" || k === "k") && this.items.length) { this.sel = this.items.indexOf(turn(this.items, this.sel, -1)); cx.notify(); }
    else if (/^[1-9]$/.test(k) && this.items[Number(k) - 1]) { this.sel = Number(k) - 1; cx.notify(); }
    else if (k === "enter") this.apply(this.sel);
    else return;
    cx.stop_propagation();
  }

  render() {
    const t = theme();
    const up = !this.shown || this.closing;
    const palette = Object.fromEntries(themes().map(th => [th.name, th.colors]));
    const x = this.items[this.sel];
    const c = palette[x?.theme] ?? {};
    const swatch = col => div().w(14).h(14).rounded(3).bg(col ?? t.border).border_1().border_color(t.border);
    let sentence = line(t, true, settings().font_family).child(tag(t, "look"));
    if (x) {
      sentence = sentence
        .child(slot(t, { name: "look", color: t.ansi2, list: this.items, at: this.sel, label: i => i.name ?? i.slug, open: true, focus: true,
          shrink: true, onFocus: () => {}, onPick: (item, cx) => { this.sel = this.items.indexOf(item); cx.notify(); } }))
        // The look the slot is on: its colors, and what it sets.
        .child(v_flex().flex_none().w(300).gap(5)
          .child(h_flex().gap(3).items_center()
            .child(swatch(c.background)).child(swatch(c.accent)).child(swatch(c.ansi2)).child(swatch(c.ansi4)).child(swatch(c.ansi5))
            .when(this.matches(x), el => el.child(div().pl(6).text_size(11).text_color(t.ansi3).child("showing now"))))
          .child(div().truncate().text_size(11).text_color(t.muted).child(x.theme))
          .child(div().truncate().text_size(11).text_color(t.dim).child(`${x.font ?? "default font"} · ${x.ui_font ?? "default UI font"}`)));
    } else {
      sentence = sentence.child(div().flex_1().min_w(0).text_size(13).text_color(t.muted).child(this.error || "Loading…"));
    }
    return screen("look-presets", this.handle, up, { onKey: (e, cx) => this.onKey(e, cx), onOutside: cx => this.dismiss(cx) })
      .child(frame(t, up, 700).child(sentence)
        .child(section(t, "keys").child(h_flex().items_center().justify_between()
          .child(div().text_size(10.5).text_color(t.dim).child("Save the current look with look.py save <name>"))
          .child(hints(t, ["↑↓", "spin"], ["1-9", "pick"], ["↵", "switch"], ["esc", "close"])))));
  }
}
