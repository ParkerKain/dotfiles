// Shared loader for mod tests: runs a mod's main.js in a vm context with no Herdr. Its own modules
// (import ... from "./x.js") are inlined first, every import is stripped (multi-line ones too),
// exports are dropped, and the default class ends up on context.Mod.
const {readFileSync} = require('node:fs');
const {dirname, join, resolve} = require('node:path');
const vm = require('node:vm');

const IMPORT = /^import\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["'];?[^\S\n]*\n?/gm;

function bundle(file, seen = new Set()) {
  if (seen.has(file)) return '';
  seen.add(file);
  let local = '';
  const body = readFileSync(file, 'utf8').replace(IMPORT, (_m, spec) => {
    if (spec.startsWith('.')) local += bundle(resolve(dirname(file), spec), seen) + '\n';
    return '';
  });
  return local + body;
}

function source(root, name) {
  return bundle(join(root, 'mods', name, 'main.js'))
    .replace('export default class ', 'globalThis.Mod = class ')
    .replace(/^export (default )?/gm, '');
}

// Loads a mod into context and returns the context, with the view class at context.Mod.
function loadMod(root, name, context) {
  vm.runInNewContext(source(root, name), context);
  return context;
}

// A stand-in for every gpui element and builder: each method returns the element, `when` runs its
// callback when the condition holds, and tooltips and ids are recorded.
function element(log = [], ids = []) {
  const self = new Proxy(function () {}, {get(_t, key) {
    return (...args) => {
      if (key === 'tooltip') log.push(args[0]);
      if (key === 'id') ids.push(args[0]);
      if (key === 'when' && args[0]) return args[1](self);
      return self;
    };
  }});
  return self;
}

module.exports = {IMPORT, bundle, element, loadMod, source};
