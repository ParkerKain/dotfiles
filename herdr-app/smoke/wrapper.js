// Smoke run only. instrument.py writes this as main.js in a copy of a mod inside the test window's
// home, with the mod's own main.js beside it as main.orig.js. It reports what the smoke run can't
// see from outside: whether this copy of the mod has the keyboard, and a few named values.
//
// Each copy writes its own files under <app home>/data/smoke/, named by a key unique to the copy
// (<mod>@<block|overlay>.<id>):
//   kb.<key>.json     { mod, place, overlay, handle, fields: [names], asked, askedAt, beat, closed }
//   state.<key>.json  { "<path>": value } for each path in shared "smoke.watch"[<mod>]
//   err.<key>.json    [errors init, close or a report raised]
// It writes files rather than shared state, because setting shared state re-renders the whole
// window, and a probe that redraws the window would hide the bugs that only show in a quiet one.
// Every copy beats every 400 ms, so the run can tell a copy that went quiet from one that closed.
import Mod from "./main.orig.js";
import { creatingFor, fields } from "./smoke-fields.js";
import { appHome, checking, props, readTextFile, shared, writeTextFile } from "herdr";

const NAME = "__NAME__";
const EVERY_MS = 100;
const BEAT_MS = 400;
const DIR = `${appHome()}/data/smoke`;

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

// writeTextFile replaces a file only when it still holds the text it expects, so each file keeps
// the text it last wrote and writes in order. After a rejected write it reads the file again.
function writer(path) {
  let last = null, queue = Promise.resolve();
  return text => {
    queue = queue.then(() => writeTextFile(path, text, last))
      .then(() => { last = text; }, async () => { try { last = await readTextFile(path); } catch { last = null; } });
    return queue;
  };
}

function copyKey() {
  let p = {};
  try { p = props() ?? {}; } catch {}
  const place = p.overlay ? "overlay" : "block";
  const id = String(p.overlay ?? p.pane ?? p.target?.pane ?? "") + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return { place, key: `${NAME}@${place}.${id}`.replace(/[^\w@.-]/g, "_") };
}

export default class extends Mod {
  init(...args) {
    const { place, key } = copyKey();
    const errors = [], writeErr = writer(`${DIR}/err.${key}.json`);
    const fail = (where, e) => { errors.push(`${where}: ${e?.stack ?? e}`); writeErr(JSON.stringify(errors)).catch(() => {}); };
    let out;
    creatingFor(this);
    try { out = super.init?.(...args); }
    catch (e) { fail("init", e); throw e; }
    finally { creatingFor(null); }
    if (checking()) return out;
    const cx = args[args.length - 1];
    const writeKb = writer(`${DIR}/kb.${key}.json`), writeState = writer(`${DIR}/state.${key}.json`);
    let lastKb = "", lastState = "", beat = 0;
    const read = () => {
      let handle = false;
      try { handle = Boolean(this.handle?.is_focused?.()); } catch {}
      const names = new Map(Object.entries(this).filter(([, v]) => v && typeof v === "object").map(([k, v]) => [v, k]));
      // This copy's fields: the ones its init made, and any it holds that no copy has claimed yet.
      const own = fields.filter(f => f.owner === this || (f.owner == null && names.has(f.field) && (f.owner = this)));
      const name = f => names.get(f.field) ?? f.kind;
      // The handle having the keyboard means no field does, whatever was asked before.
      if (handle) for (const f of own) f.askedAt = 0;
      const ask = own.filter(f => f.askedAt).sort((a, b) => b.askedAt - a.askedAt)[0] ?? null;
      let overlay = null;
      try { overlay = props()?.overlay ?? null; } catch {}
      return { mod: NAME, place, overlay, handle, fields: own.filter(f => f.focused).map(name), asked: ask && name(ask), askedAt: ask?.askedAt ?? 0 };
    };
    this.__smokeFinal = () => writeKb(JSON.stringify({ ...read(), beat: Date.now(), closed: true }));
    const report = () => {
      try {
        const kb = JSON.stringify(read()), now = Date.now();
        if (kb !== lastKb || now - beat > BEAT_MS) {
          lastKb = kb; beat = now;
          writeKb(JSON.stringify({ ...JSON.parse(kb), beat: now, closed: false })).catch(() => {});
        }
        const paths = shared("smoke.watch")?.[NAME];
        if (Array.isArray(paths)) {
          const state = JSON.stringify(Object.fromEntries(paths.map(p => [p, dig(this, p)])));
          if (state !== lastState) { lastState = state; writeState(state).catch(() => {}); }
        }
      } catch (e) { fail("report", e); }
    };
    try { report(); cx.timer.every(EVERY_MS, report); }
    catch (e) { fail("timer", e); }
    return out;
  }

  // Herdr calls close once when the copy's pane, slot or overlay goes. The final report marks the copy
  // closed, so its last claim isn't read as a copy that went quiet while holding the keyboard.
  async close(...args) {
    const final = this.__smokeFinal?.();
    try { await super.close?.(...args); }
    finally { try { await final; } catch {} }
  }
}
