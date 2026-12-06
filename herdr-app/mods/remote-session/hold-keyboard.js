// vendored from dotfiles:herdr-app/lib/hold-keyboard.js
// Herdr hands the keyboard to a pane that opens or closes while a window overlay (openOverlay
// kind "window") is up, so typing lands in a terminal behind it. Dialogs keep it. holdKeyboard puts it back on the overlay for a moment after
// the panes or the focused pane change, and for a moment after the overlay opens: an overlay opened
// by another overlay that then closes (a key's stub, a launcher opened as a window) loses the keyboard
// to the pane underneath without any pane change. It only runs while the mod is an overlay, so a copy
// of the mod in a side panel never pulls the keyboard off a terminal.
//
// Each overlay mod keeps a copy of this file in its folder (mods/<mod>/hold-keyboard.js), since a mod can only
// import from its own folder. Call stop() before the mod opens a tab or pane itself.
import { checking, focused, panes, props } from "herdr";

const GRACE_MS = 1500;
const EVERY_MS = 100;

function signature() {
  try { return panes().map(p => p.pane).join(",") + "|" + (focused()?.pane ?? ""); } catch { return ""; }
}

// hasKeyboard(): whether the overlay (its own handle or one of its fields) has the keyboard.
// takeKeyboard(): focus whatever should have it now (the prompt field, the list handle).
export function holdKeyboard(cx, hasKeyboard, takeKeyboard) {
  const hold = { stopped: false, stop() { this.stopped = true; } };
  if (checking() || !props()?.overlay) return hold;
  // held: the overlay had the keyboard at the last quiet tick. A window you clicked away from
  // before the panes changed stays without it.
  let last = signature(), held = hasKeyboard();
  // The startup grace: an overlay that opened with the keyboard keeps it while whatever opened it settles.
  let until = held ? Date.now() + GRACE_MS : 0;
  cx.timer.every(EVERY_MS, () => {
    if (hold.stopped) return;
    const now = signature();
    if (now !== last) {
      last = now;
      if (held) until = Date.now() + GRACE_MS;
    }
    if (Date.now() < until) { if (!hasKeyboard()) takeKeyboard(); }
    else held = hasKeyboard();
  });
  return hold;
}

// Tracks whether a text field (InputState, TextareaState) has the keyboard, from its focus and blur events.
export function trackFocus(field) {
  const state = { focused: false };
  field.on("focus", () => { state.focused = true; });
  field.on("blur", () => { state.focused = false; });
  return state;
}
