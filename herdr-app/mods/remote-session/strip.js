// vendored from dotfiles:herdr-app/lib/strip.js
// The command line strip that New session, New Omarchy session, Look presets and Run once share:
// a bar that drops from the top edge of the window, with settings as slots in one sentence.
// Tab moves between slots, and Up and Down spin the focused slot like a drum, with its
// neighbors ghosted above and below. Each mod keeps a copy of this file (lib/sync).
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { alpha } from "./color.js";

// 860 wide, or 96% of a narrower window. The sentence row is 52px at rest and five 26px rows
// while a slot spins.
export const STRIP_W = 860;
export const REST_H = 52, OPEN_H = 146, ROW_H = 26;
export const SLIDE_MS = 180;

// "Sol 6.2" as the sentence writes it: sol-6.2.
export const slug = name => String(name ?? "").toLowerCase().replace(/\s+/g, "-");
// How many neighbors a drum of n options shows above and below the choice without repeating one.
export const ghosts = n => ({ above: Math.min(2, Math.floor((n - 1) / 2)), below: Math.min(2, Math.ceil((n - 1) / 2)) });
// The option `step` places from the choice, wrapping at the ends.
export const turn = (list, at, step) => list[(Math.max(0, at) + step + list.length * 2) % list.length];

const keycap = (t, k) => div().px(4).rounded(3).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(k);
// Key hints: hints(t, ["⇥", "slot"], ["↵", "start"]).
export const hints = (t, ...pairs) => h_flex().flex_none().items_center().gap(5).text_size(10.5).text_color(t.dim)
  .children(pairs.flatMap(([k, label]) => [keycap(t, k), div().child(label)]));
// The outlined word that opens the sentence and says what the strip is for.
export const tag = (t, text) => div().flex_none().px(7).py(1).rounded(4).border_1().border_color(alpha(t.ansi3, 0.7))
  .text_size(11).text_color(t.ansi3).child(text);
// A dim connecting word between slots ("in").
export const word = (t, text) => div().flex_none().text_size(18).text_color(alpha(t.dim, 0.6)).child(text);
// A small bordered text button.
export const link = (t, id, label, onClick) => div().id(id).flex_none().cursor_pointer().px(8).py(2).rounded(5).border_1()
  .border_color(t.border).text_color(t.foreground).hover(s => s.bg(t.hover))
  .child(div().text_size(11).child(label)).on_click((_e, cx) => onClick(cx));

// One slot of the sentence. At rest it is the choice in its color. While any slot spins (open),
// every slot is five rows tall so the choices stay on one line, and the focused one shows its
// neighbors. s: { name, color, list, at, label(item), open, focus, onFocus(cx), onPick(item, cx),
// shrink (gives way in a narrow window), bar (a stepped bar before the label, for effort),
// empty (what to show when nothing is chosen yet), pulse (the empty text breathes) }.
export function slot(t, s) {
  const n = s.list.length;
  const chosen = s.at >= 0 && n > 0;
  const focus = s.open && s.focus;
  const ink = focus ? t.accent_foreground : s.color;
  const label = chosen ? s.label(s.list[s.at]) : (s.empty ?? "");
  const text = div().min_w(0).truncate().child(label);
  const body = s.bar && chosen
    ? h_flex().items_center().gap(7)
      .child(h_flex().flex_none().items_center().gap(2).children(s.list.map((_, i) => div().w(8).h(12).rounded(1.5)
        .bg(i <= s.at ? ink : alpha(ink, 0.25)).opacity(i < s.at ? 0.6 : 1))))
      .child(text)
    : text;
  const now = h_flex().id(`slot-${s.name}`).h(ROW_H).items_center().cursor_pointer().rounded(5).text_size(18)
    .when(Boolean(s.shrink), el => el.min_w(0).max_w("100%")).when(!s.shrink, el => el.flex_none())
    .when(focus, el => el.px(9).bg(s.color).font_semibold().text_color(t.accent_foreground))
    .when(!focus, el => el.text_color(chosen ? s.color : alpha(s.color, 0.6)).hover(h => h.bg(t.hover)))
    .when(!chosen && Boolean(s.pulse), el => el.loop("opacity", { from: 0.35, to: 1, period: 1100 }))
    .child(body)
    .on_click((_e, cx) => s.onFocus(cx));
  if (!s.open) return now;
  const show = chosen ? ghosts(n) : { above: 0, below: Math.min(2, n) };
  const ghost = k => {
    const shown = focus && (k < 0 ? -k <= show.above : k <= show.below);
    if (!shown) return div().h(ROW_H);
    const item = chosen ? turn(s.list, s.at, k) : s.list[k - 1];
    return h_flex().id(`ghost-${s.name}-${k}`).h(ROW_H).items_center().px(9).cursor_pointer().rounded(5)
      .when(Boolean(s.shrink), el => el.min_w(0).max_w("100%"))
      .text_size(15).text_color(alpha(s.color, Math.abs(k) === 1 ? 0.62 : 0.3)).hover(h => h.text_color(s.color))
      .child(div().min_w(0).truncate().child(s.label(item)))
      .on_click((_e, cx) => s.onPick(item, cx));
  };
  return v_flex().items_start().when(Boolean(s.shrink), el => el.flex_1().min_w(0)).when(!s.shrink, el => el.flex_none())
    .child(ghost(-2)).child(ghost(-1)).child(now).child(ghost(1)).child(ghost(2));
}

// The sentence row, in the terminal font.
export const line = (t, open, font) => h_flex().id("line").flex_none().w_full().h(open ? OPEN_H : REST_H)
  .items_center().gap(16).px(18).font_family(font || "monospace");

// A section under the sentence (the message, a list), with a divider above it.
export const section = (t, id) => v_flex().id(id).flex_none().w_full().gap(6).px(18).pt(12).pb(8)
  .border_t(1).border_color(alpha(t.border, 0.7)).bg(alpha(t.background, 0.5));

// The strip itself. `up` hides it above the window's edge (before it slides in, and as it leaves).
export const frame = (t, up, width = STRIP_W) => {
  const slide = { duration: SLIDE_MS, easing: up ? "ease-in" : "ease-out" };
  return v_flex().id("strip").relative().flex_none().w(width).max_w("96%").overflow_hidden()
    .bg(t.popover).border_1().border_color(t.border).rounded(10).shadow_xl()
    .top(up ? -40 : 10).opacity(up ? 0 : 1).transition("top", slide).transition("opacity", slide)
    // A press on the strip is not a click outside.
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => cx.stop_propagation());
};

// The whole window behind the strip: a light dim, and the space around the strip is a click
// outside. The overlay is a frameless window, so Esc reaches the mod and the strip can slide away.
export const screen = (id, handle, up, { onKey, onOutside }) => v_flex().id(id).track_focus(handle).size_full().items_center()
  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
  .on_click((_e, cx) => onOutside(cx))
  .on_key_down((e, cx) => onKey(e, cx))
  .child(div().id("backdrop").absolute().inset_0().bg("#0b0a1466").opacity(up ? 0 : 1)
    .transition("opacity", { duration: SLIDE_MS, easing: up ? "ease-in" : "ease-out" }));

// What changed between two strings: the inserted text and how many characters were removed.
export function diff(prev, next) {
  let a = 0;
  while (a < prev.length && a < next.length && prev[a] === next[a]) a++;
  let b = 0;
  const limit = Math.min(prev.length, next.length) - a;
  while (b < limit && prev[prev.length - 1 - b] === next[next.length - 1 - b]) b++;
  return { at: a, inserted: next.slice(a, next.length - b), removed: prev.length - a - b };
}
// True when an edit looks like a textarea's own Tab indent (a tab or a run of spaces in one go).
// Tab moves between slots in the strip, so that edit is undone.
export const isIndent = (prev, next) => {
  const d = diff(prev, next);
  return d.removed === 0 && /^(\t| {2,8})$/.test(d.inserted);
};
// Undo that indent and put the caret back where it was before the Tab.
export function undoIndent(input, prev, content) {
  const d = diff(prev, input.value());
  const sel = input.selected_range();
  const back = n => (n > d.at ? Math.max(d.at, n - d.inserted.length) : n);
  input.set_value(content);
  if (sel) input.set_selected_range({ start: back(sel.start), end: back(sel.end) });
}
// A textarea takes Cmd+Enter as its own Enter: it adds a new line and reports "submit" with
// secondary set, and the key never reaches the view. Take that new line (and its indent) out again.
export function undoNewline(input) {
  const { end } = input.selected_range();
  const m = /\n[ \t]*$/.exec(input.value().slice(0, end));
  if (!m) return;
  input.set_selected_range({ start: m.index, end });
  input.replace("");
}
