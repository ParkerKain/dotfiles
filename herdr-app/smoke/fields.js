// Smoke run only. Records which text fields a mod created and whether each has the keyboard.
// instrument.py copies this beside a mod's main.js in the test window's home. Your mods never import it.
export const fields = [];
// The field a mod most recently asked to focus and hasn't blurred. Focus and blur events only fire
// while the window is the active one, so a background run goes by what the mod asked for.
export const asked = { entry: null };

// Wraps a state factory (InputState, TextareaState, EditorState) so each field it makes is tracked
// from creation, before the mod can focus it. A mod's own focus and blur handlers keep working.
export function tracked(kind, factory) {
  return {
    ...factory,
    new: (...args) => {
      const field = factory.new(...args);
      const entry = { kind, field, focused: false };
      fields.push(entry);
      const mark = on => () => { entry.focused = on; };
      try {
        const on = field.on.bind(field);
        on("focus", mark(true));
        on("blur", mark(false));
        // If a later handler replaces ours, wrap it so the record stays right.
        field.on = (event, handler) => on(event, event === "focus" || event === "blur"
          ? (e, cx) => { entry.focused = event === "focus"; return handler(e, cx); }
          : handler);
        const focus = field.focus.bind(field), blur = field.blur.bind(field);
        field.focus = (...a) => { asked.entry = entry; return focus(...a); };
        field.blur = (...a) => { if (asked.entry === entry) asked.entry = null; return blur(...a); };
      } catch (e) { entry.error = String(e); }
      return field;
    },
  };
}
