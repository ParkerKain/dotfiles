// Render smoke tests for the pane header and the toast. A throw in either breaks every pane
// header or every notification, so each renders through its main states with stubbed Herdr APIs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {IMPORT, element, loadMod} = require('./_load.cjs');
const root = join(__dirname, '..');

const theme = new Proxy({}, {get: () => '#191724'});
const layout = name => JSON.parse(readFileSync(join(root, 'layouts', `${name}.json`)));
const never = () => new Promise(() => {});
const cx = () => ({notify() {}, spawn() {}, timer: {after() {}, every() {}}, stop_propagation() {}, write_to_clipboard() {}});

test('the loader strips multi-line imports and import-only lines', () => {
  const code = 'import {\n  a,\n  b as c,\n} from "herdr";\nimport "./side.js";\nimport x from "./x.js";\nconst keep = 1;\n';
  assert.equal(code.replace(IMPORT, ''), 'const keep = 1;\n');
});

function header({pane = {}, layoutName = 'Parker', checking = false, setup} = {}) {
  const ids = [], tips = [];
  const el = () => element(tips, ids);
  const p = {pane: 'p1', tab: 't1', name: 'claude', cwd: '/h/repo', status: 'idle', focused: true,
    program: {agent: true, name: 'claude'}, ...pane};
  const context = loadMod(root, 'pane-header', {View: class {}, div: el, svg: el, image: el, h_flex: el, v_flex: el,
    Popup: {new: el}, InputState: {new: el}, Input: {new: el},
    checking: () => checking, exec: async () => ({code: 0, stdout: '', stderr: ''}), focused: () => ({pane: 'p1'}),
    hc: async () => null, home: () => '/h', layout: () => layout(layoutName), nextCommand: never,
    panes: () => [p], props: () => ({pane: 'p1', terminal: 'term1'}), run: () => {},
    settings: () => ({zoom: 1}), setShared: () => {}, shared: () => null, theme: () => theme});
  const mod = new context.Mod();
  const c = cx();
  mod.init({}, c);
  setup?.(mod);
  mod.render(c);
  return {ids, tips};
}

for (const status of ['idle', 'working', 'blocked', 'done']) {
  test(`pane header renders a ${status} pane in Parker`, () => {
    assert.ok(header({pane: {status}}).ids.includes('pane-head-p1'));
  });
}

test('pane header renders its hover buttons, a zoomed pane and a shell with no name', () => {
  const {ids} = header({pane: {zoomed: true, name: '', program: {shell: true, name: 'zsh'}}, setup: m => { m.hovered = true; }});
  assert.ok(['ph-r-p1', 'ph-d-p1', 'ph-z-p1', 'ph-x-p1'].every(id => ids.includes(id)));
});

test('pane header renders the Diagnose panel open, with and without a quote', () => {
  for (const quote of ['⏺ Done. Tests pass.', null]) {
    const {ids} = header({setup: m => Object.assign(m, {open: true, grown: true, canDiagnose: true, quote, size: {width: 800, height: 28}})});
    assert.ok(ids.includes('pane-diag-panel-p1'), String(quote));
  }
});

test('pane header renders during a Herdr check and for a pane it cannot find', () => {
  header({checking: true});
  header({setup: m => { m.me = () => undefined; }});
});

// Parker's layout as the toast draws in it: the sidebar hidden, which is when a toast shows.
function noSidebar() {
  const hide = node => { if (node.id === 'sidebar') node.hidden = true; (node.children ?? []).forEach(hide); return node; };
  return hide(layout('Parker'));
}

function toast(props, {setup, platform = 'macos', tree = layout('Parker'), store = {}} = {}) {
  const ids = [], tips = [], notes = [], closed = [], timers = [];
  const el = () => element(tips, ids);
  const context = loadMod(root, 'parker-toast', {View: class {}, div: el, image: el, v_flex: el, h_flex: el,
    checking: () => false, closeOverlay: id => closed.push(id), exec: async () => ({code: 0}), home: () => '/h',
    layout: () => tree, nextCommand: never, notify: n => notes.push(n), props: () => props,
    run: () => {}, settings: () => ({zoom: 1}), shared: k => store[k] ?? null, setShared: (k, v) => { store[k] = v; },
    theme: () => theme, appWindow: () => ({platform})});
  const mod = new context.Mod();
  const c = {...cx(), timer: {after() {}, every: (_ms, fn) => timers.push(fn)}};
  mod.init({}, c);
  setup?.(mod);
  const view = mod.render(c);
  return {ids, tips, notes, closed, store, timers, view};
}

// The toast only draws for an agent's notification while the sidebar is hidden.
const drawn = (props, opts = {}) => toast({action: {name: 'agent.focus', args: {terminal: 't1'}}, ...props}, {tree: noSidebar(), ...opts});

test('toast renders a plain notification at each level', () => {
  for (const level of ['info', 'success', 'warning', 'error', undefined]) {
    assert.ok(drawn({title: 'Saved', body: 'Two lines\nof body', level, overlay: 'o1'}).ids.includes('toast'), String(level));
  }
});

test('toast renders each source with its chip and tooltip', () => {
  assert.deepEqual(drawn({title: 'Calendar: Discovery starts in 5 min', body: 'https://zoom.us/j/1', overlay: 'o1'}).tips, ['Join call']);
  assert.deepEqual(drawn({title: 'Artifacts: page published', body: 'https://claude.ai/code/artifacts', overlay: 'o1'}).tips, ['Open page']);
  for (const title of ['Factory: question on OPS-412', 'Tasks: 3 due', 'Jobs: session-prep done']) {
    assert.equal(drawn({title, overlay: 'o1', source: title.split(':')[0]}).tips.length, 1, title);
  }
});

test('toast renders a login prompt, an icon, a fitted height and a running timeout bar', () => {
  assert.ok(drawn({body: 'omarchy needs login; run hc machine login omarchy', overlay: 'o1'}).ids.includes('toast-login-copy'));
  drawn({title: 'With icon', icon: '/h/icon.png', fitHeight: true, overlay: 'o1'});
  const {ids} = drawn({title: 'Timed', timeout: 5000, overlay: 'o1'}, {setup: m => Object.assign(m, {width: 360, arrived: true}), platform: 'linux'});
  assert.ok(ids.includes('toast-bar'));
});

test('toast opened with no notification posts the demo and closes itself', () => {
  const {notes, closed} = toast({overlay: 'o1'});
  assert.equal(notes.length, 1);
  assert.deepEqual(closed, ['o1']);
});

test('a notification that is not about an agent closes at once and shows nothing', () => {
  const store = {};
  const {closed, ids} = toast({title: 'Saved', body: 'b', timeout: 5000, overlay: 'o1'}, {store});
  assert.deepEqual(closed, ['o1']);
  assert.ok(!ids.includes('toast'));
  assert.equal(store['toast.agents'], undefined);
});

test('an agent notification lights up its row and closes at once', () => {
  const store = {};
  const {closed, ids} = toast({title: 'claude needs you', level: 'warning', action: {name: 'agent.focus', args: {terminal: 't7'}}, overlay: 'o1'}, {store});
  assert.deepEqual(closed, ['o1']);
  assert.ok(!ids.includes('toast'));
  assert.equal(store['toast.agents'].t7.title, 'claude needs you');
});

test('with the sidebar hidden, an agent notification shows as the toast', () => {
  const tree = layout('Parker');
  const hide = node => { if (node.id === 'sidebar') node.hidden = true; (node.children ?? []).forEach(hide); };
  hide(tree);
  const store = {};
  const {closed, ids} = toast({title: 'claude finished', action: {name: 'agent.focus', args: {terminal: 't7'}}, overlay: 'o1'}, {tree, store});
  assert.deepEqual(closed, []);
  assert.ok(ids.includes('toast'));
  assert.equal(store['toast.agents'], undefined);
});
