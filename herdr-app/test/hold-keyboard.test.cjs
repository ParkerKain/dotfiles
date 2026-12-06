// Window overlays take the keyboard back when Herdr hands it to a pane that opened or closed.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'lib/hold-keyboard.js'), 'utf8');

// A mod can't import outside its folder, so each user keeps a copy.
test('vendored mod helpers match the source named in their header', () => {
  const prefix = '// vendored from dotfiles:herdr-app/lib/';
  const mods = path.join(root, 'mods');
  function files(folder) {
    return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
      const file = path.join(folder, entry.name);
      return entry.isDirectory() ? files(file) : file.endsWith('.js') ? [file] : [];
    });
  }
  for (const file of files(mods)) {
    const text = fs.readFileSync(file, 'utf8');
    if (path.basename(file) === 'main.js' && text.includes('from "./hold-keyboard.js"')) {
      assert.ok(fs.existsSync(path.join(path.dirname(file), 'hold-keyboard.js')), file);
    }
    const first = text.split('\n', 1)[0];
    if (path.basename(file) === 'hold-keyboard.js') {
      assert.equal(first, prefix + 'hold-keyboard.js', file);
    }
    if (first.startsWith(prefix)) {
      const original = fs.readFileSync(path.join(root, 'lib', first.slice(prefix.length)), 'utf8');
      assert.equal(text, first + '\n' + original, `${file} is stale: run lib/sync`);
    }
  }
});

function setup({overlay = 'o1', checking = false, keyboard = true} = {}) {
  const world = {panes: ['p1'], focused: 'p1', keyboard, takes: 0, now: 0};
  const ctx = {
    checking: () => checking, props: () => (overlay ? {overlay} : {}),
    panes: () => world.panes.map(pane => ({pane})), focused: () => ({pane: world.focused}),
    Date: {now: () => world.now}, out: {},
  };
  vm.runInNewContext(source.replace(/^import .*;$/m, '').replace(/^export /gm, '') + '\nout.holdKeyboard = holdKeyboard;', ctx);
  let tick = null;
  const cx = {timer: {every(_ms, fn) { tick = fn; }}};
  const hold = ctx.out.holdKeyboard(cx, () => world.keyboard, () => { world.takes++; world.keyboard = true; });
  const step = (ms = 100) => { world.now += ms; tick?.(); };
  return {world, hold, step, ticking: () => tick !== null};
}

test('a new pane that takes the keyboard gives it back to the overlay', () => {
  const {world, step} = setup();
  step();
  world.panes.push('p2'); world.focused = 'p2'; world.keyboard = false;
  step();
  assert.equal(world.takes, 1);
  assert.equal(world.keyboard, true);
});

test('a pane closing a moment after the change is covered too', () => {
  const {world, step} = setup();
  step();
  world.panes.push('p2');
  step();
  world.keyboard = false; // Herdr moves focus a tick later
  step();
  assert.equal(world.takes, 1);
});

test('after the grace period, focus moving away is left alone', () => {
  const {world, step} = setup();
  world.panes.push('p2');
  step();
  step(2000);
  world.keyboard = false;
  step();
  assert.equal(world.takes, 0);
});

test('the keyboard moving away just after the overlay opens, with no pane change, comes back', () => {
  const {world, step} = setup();
  step();
  world.keyboard = false; // the overlay that opened this one closed, and Herdr focused the pane under it
  step();
  assert.equal(world.takes, 1);
  assert.equal(world.keyboard, true);
});

test('after the startup grace, the keyboard moving away with no pane change is left alone', () => {
  const {world, step} = setup();
  step(2000);
  world.keyboard = false;
  step();
  assert.equal(world.takes, 0);
});

test('an overlay that opened without the keyboard gets no startup grace', () => {
  const {world, step} = setup({keyboard: false});
  step();
  assert.equal(world.takes, 0);
});

test('a window clicked away from before the change stays without the keyboard', () => {
  const {world, step} = setup();
  step(2000);
  world.keyboard = false;
  step();
  world.panes.push('p2'); world.focused = 'p2';
  step();
  assert.equal(world.takes, 0);
});

test('stop() ends it, and panels and checks never start it', () => {
  const s = setup();
  s.hold.stop();
  s.world.panes.push('p2'); s.world.keyboard = false;
  s.step();
  assert.equal(s.world.takes, 0);
  assert.equal(setup({overlay: null}).ticking(), false);
  assert.equal(setup({checking: true}).ticking(), false);
});
