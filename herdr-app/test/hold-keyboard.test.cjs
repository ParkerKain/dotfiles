// Window overlays take the keyboard back when Herdr hands it to a pane that opened or closed.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'lib/hold-keyboard.js'), 'utf8');

// A mod can't import outside its folder, so each user keeps a copy.
test('every copy of hold-keyboard.js matches lib/', () => {
  const mods = path.join(root, 'mods');
  const users = fs.readdirSync(mods).filter(m => /from "\.\/hold-keyboard\.js"/.test(
    fs.existsSync(path.join(mods, m, 'main.js')) ? fs.readFileSync(path.join(mods, m, 'main.js'), 'utf8') : ''));
  assert.deepEqual(users.sort(), ['look-tryout', 'session-launcher']);
  for (const m of users) assert.equal(fs.readFileSync(path.join(mods, m, 'hold-keyboard.js'), 'utf8'), source, `mods/${m}/hold-keyboard.js is stale: cp lib/hold-keyboard.js mods/${m}/`);
});

function setup({overlay = 'o1', checking = false} = {}) {
  const world = {panes: ['p1'], focused: 'p1', keyboard: true, takes: 0, now: 0};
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

test('a window clicked away from before the change stays without the keyboard', () => {
  const {world, step} = setup();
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
