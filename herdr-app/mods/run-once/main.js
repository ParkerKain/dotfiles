// run-once: runs one command in an interactive zsh (so .zshrc functions like demo-on and
// demo-off exist), then closes. It is the command line strip with the command as its sentence.
// Up and Down cycle recent commands, and on failure the output stays visible.
import { holdKeyboard, trackFocus } from "./hold-keyboard.js";
import { View, div } from "gpui-kit";
import { h_flex, InputState, Input } from "gpui-base";
import { checking, closeOverlay, exec, home, props, settings, theme } from "herdr";
import { frame, hints, line, link, screen, section, tag, SLIDE_MS } from "./strip.js";

const recent = ["demo-on", "demo-off"];

export default class RunOnce extends View {
  init(_props, cx) {
    this.busy = false;
    this.error = "";
    this.cursor = -1;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "demo-on, demo-off, ..." });
    this.input.on("change", (_e, cx) => { this.error = ""; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.run(this.input.value(), cx));
    const field = trackFocus(this.input);
    this.input.focus();
    holdKeyboard(cx, () => this.closing || this.handle.is_focused() || field.focused, () => this.input.focus());
    // The strip mounts above the window's edge and slides down a frame later.
    this.shown = checking();
    this.closing = false;
    if (!checking()) cx.timer.after(30, cx => { this.shown = true; cx.notify(); });
  }

  // Esc and a click outside: the strip slides back up, then the overlay closes.
  dismiss(cx) {
    if (this.busy || this.closing) return;
    this.closing = true;
    cx.notify();
    cx.timer.after(SLIDE_MS + 30, () => closeOverlay(props().overlay));
  }

  recall(step, cx) {
    this.cursor = (this.cursor + step + recent.length) % recent.length;
    this.input.set_value(recent[this.cursor]);
    cx.notify();
  }

  run(text, cx) {
    const cmd = text.trim();
    if (this.busy || !cmd) return;
    this.busy = true;
    this.error = "";
    const i = recent.indexOf(cmd);
    if (i >= 0) recent.splice(i, 1);
    recent.unshift(cmd);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec("zsh", ["-ic", cmd], { cwd: home(), timeout: 120000 });
        this.busy = false;
        if (r.code === 0) { closeOverlay(props().overlay); return; }
        const out = (r.stderr.trim() || r.stdout.trim()).split("\n").slice(-3).join("\n");
        this.error = `exit ${r.code}${out ? `: ${out}` : ""}`;
      } catch (error) {
        this.error = String(error?.message ?? error);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const up = !this.shown || this.closing;
    const sentence = line(t, false, settings().font_family)
      .child(tag(t, "run"))
      .child(div().flex_none().text_size(18).text_color(this.busy ? t.working : t.accent).child(this.busy ? "…" : "❯"))
      .child(div().flex_1().min_w(0).text_size(18).child(Input.new(this.input)));
    return screen("run-once", this.handle, up, {
      onOutside: cx => this.dismiss(cx),
      onKey: (e, cx) => {
        if (e.key === "escape") { this.dismiss(cx); cx.stop_propagation(); }
        if (e.key === "up") { this.recall(1, cx); cx.stop_propagation(); }
        if (e.key === "down") { this.recall(-1, cx); cx.stop_propagation(); }
      } })
      .child(frame(t, up, 620).child(sentence)
        .child(section(t, "recent")
          .when(Boolean(this.error), el => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
          .child(h_flex().items_center().justify_between().gap(8)
            .child(h_flex().items_center().gap(6).children(["demo-on", "demo-off"].map(name =>
              link(t, `recent-${name}`, name, cx => { this.input.set_value(name); this.run(name, cx); }))))
            .child(this.busy ? div().text_size(11).text_color(t.working).child("Running…")
              : hints(t, ["↑↓", "recent"], ["↵", "run"], ["esc", "close"])))));
  }
}
