// Smoke run only. instrument.py writes this as main.js in a copy of a mod inside the test window's
// home, with the mod's own main.js beside it as main.orig.js. It reports what the smoke run can't
// see from outside: whether this copy of the mod has the keyboard, and a few named values.
//
//   shared "smoke.kb.<mod>@<place>"     { handle, fields: [names], asked, overlay, place, beat }
//   shared "smoke.state.<mod>@<place>"  { "<path>": value } for each path in shared "smoke.watch"[<mod>]
//   shared "smoke.err.<mod>"    the last error init or a report raised
import Mod from "./main.orig.js";
import { asked, fields } from "./smoke-fields.js";
import { props, setShared, shared } from "herdr";

const NAME = "__NAME__";
const EVERY_MS = 100;
const BEAT_MS = 400;

function dig(root, path) {
  let v = root;
  for (const part of path.split(".")) {
    if (v == null) return null;
    v = part === "length" && (typeof v === "string" || Array.isArray(v)) ? v.length : v[part];
  }
  if (typeof v === "function") return "[function]";
  if (v instanceof Set || v instanceof Map) return v.size;
  try { const text = JSON.stringify(v); return text === undefined ? null : JSON.parse(text.slice(0, 2000)); } catch { return "[unserializable]"; }
}

export default class extends Mod {
  init(...args) {
    let out;
    try { out = super.init?.(...args); }
    catch (e) { setShared(`smoke.err.${NAME}`, `init: ${e?.stack ?? e}`); throw e; }
    const cx = args[args.length - 1];
    // A mod can be on screen twice (a panel and an overlay): each copy reports under its own key.
    const place = props()?.overlay ? "overlay" : "block";
    const key = `${NAME}@${place}`;
    let lastKb = "", lastState = "", beat = 0;
    const report = () => {
      try {
        let handle = false;
        try { handle = Boolean(this.handle?.is_focused?.()); } catch {}
        const names = new Map(Object.entries(this).filter(([, v]) => v && typeof v === "object").map(([k, v]) => [v, k]));
        const focused = fields.filter(f => f.focused).map(f => names.get(f.field) ?? f.kind);
        if (handle) asked.entry = null;
        const ask = asked.entry ? (names.get(asked.entry.field) ?? asked.entry.kind) : null;
        const kb = JSON.stringify({ handle, fields: focused, asked: ask, overlay: props()?.overlay ?? null, place });
        // A copy whose script ended can't take its claim back, so a claim carries a heartbeat.
        const claims = handle || focused.length > 0 || ask !== null, now = Date.now();
        if (kb !== lastKb || (claims && now - beat > BEAT_MS)) {
          lastKb = kb; beat = now;
          setShared(`smoke.kb.${key}`, { ...JSON.parse(kb), beat: now });
        }
        const paths = shared("smoke.watch")?.[NAME];
        if (Array.isArray(paths)) {
          const state = JSON.stringify(Object.fromEntries(paths.map(p => [p, dig(this, p)])));
          if (state !== lastState) { lastState = state; setShared(`smoke.state.${key}`, JSON.parse(state)); }
        }
      } catch (e) { setShared(`smoke.err.${NAME}`, `report: ${e?.stack ?? e}`); }
    };
    try { report(); cx.timer.every(EVERY_MS, report); }
    catch (e) { setShared(`smoke.err.${NAME}`, `timer: ${e?.stack ?? e}`); }
    return out;
  }
}
