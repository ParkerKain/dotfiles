// Smoke run only. Records which text fields a mod created, which copy of the mod owns each, whether
// each has the keyboard, and when the mod last asked to focus it. instrument.py copies this beside a
// mod's main.js in the test window's home. Your mods never import it.
//
// Each entry: { kind, field, owner, focused, askedAt }. owner is the copy whose init made the field
// (wrapper.js sets it), or null until a copy finds the field among its own properties. Focus and blur
// events only fire while the window is the active one, so a background run goes by askedAt: the time
// the mod last called focus() on the field, cleared by blur().
export const fields = [];
let creating = null;

// wrapper.js names the copy whose init is running, so fields made there belong to it.
export function creatingFor(owner) {
  creating = owner;
}

// Wraps a state factory (InputState, TextareaState, EditorState) so each field it makes is tracked
// from creation, before the mod can focus it. A mod's own focus and blur handlers keep working.
// A Proxy keeps every other property of the factory, enumerable or not.
export function tracked(kind, factory) {
  const make = (...args) => {
    const field = factory.new(...args);
    const entry = { kind, field, owner: creating, focused: false, askedAt: 0 };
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
      field.focus = (...a) => { entry.askedAt = Date.now(); return focus(...a); };
      field.blur = (...a) => { entry.askedAt = 0; return blur(...a); };
    } catch (e) { entry.error = String(e); }
    return field;
  };
  // A Proxy may not change a property the factory froze, so a frozen `new` falls back to a plain copy.
  const own = Object.getOwnPropertyDescriptor(factory, "new");
  if (own && !own.configurable && !own.writable) return { ...factory, new: make };
  return new Proxy(factory, {
    get(target, key) {
      if (key === "new") return make;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
