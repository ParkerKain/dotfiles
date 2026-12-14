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

// Parker's layout with its toast hosts (floating parker-toast blocks) taken out.
function withoutHosts() {
  const strip = node => { delete node.floating; (node.children ?? []).forEach(strip); return node; };
  return strip(layout('Parker'));
}

function toast(props, {setup, platform = 'macos', tree = withoutHosts(), store = {}} = {}) {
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

test('toast renders a plain notification at each level', () => {
  for (const level of ['info', 'success', 'warning', 'error', undefined]) {
    assert.ok(toast({title: 'Saved', body: 'Two lines\nof body', level, overlay: 'o1'}).ids.includes('toast'), String(level));
  }
});

test('toast renders each source with its chip and tooltip', () => {
  assert.deepEqual(toast({title: 'Calendar: Discovery starts in 5 min', body: 'https://zoom.us/j/1', overlay: 'o1'}).tips, ['Join call']);
  assert.deepEqual(toast({title: 'Artifacts: page published', body: 'https://claude.ai/code/artifacts', overlay: 'o1'}).tips, ['Open page']);
  for (const title of ['Factory: question on OPS-412', 'Tasks: 3 due', 'Jobs: session-prep done']) {
    assert.equal(toast({title, overlay: 'o1', source: title.split(':')[0]}).tips.length, 1, title);
  }
});

test('toast renders a login prompt, an icon, a fitted height and a running timeout bar', () => {
  assert.ok(toast({body: 'omarchy needs login; run hc machine login omarchy', overlay: 'o1'}).ids.includes('toast-login-copy'));
  toast({title: 'With icon', icon: '/h/icon.png', fitHeight: true, overlay: 'o1'});
  const {ids} = toast({title: 'Timed', timeout: 5000, overlay: 'o1'}, {setup: m => Object.assign(m, {width: 360, arrived: true}), platform: 'linux'});
  assert.ok(ids.includes('toast-bar'));
});

test('toast opened with no notification posts the demo and closes itself', () => {
  const {notes, closed} = toast({overlay: 'o1'});
  assert.equal(notes.length, 3);
  assert.deepEqual(closed, ['o1']);
});

test('Parker\'s layout has a dock and a pill toast host', () => {
  const {hostsIn} = loadMod(root, 'parker-toast', {View: class {}});
  assert.deepEqual([...hostsIn(layout('Parker'))], ['dock', 'pill']);
});

test('with a host in the layout, a toast hands its notification over and closes at once', () => {
  const store = {};
  const {closed, ids} = toast({title: 'Saved', body: 'b', timeout: 5000, overlay: 'o1'}, {tree: layout('Parker'), store});
  assert.deepEqual(closed, ['o1']);
  assert.equal(store['toast.items'].length, 1);
  assert.equal(store['toast.items'][0].title, 'Saved');
  assert.equal(store['toast.items'][0].overlay, undefined);
  assert.ok(!ids.includes('toast'));
});

test('a host under a hidden node does not count, so the classic toast shows', () => {
  const tree = layout('Parker');
  const hide = node => { if (node.id === 'sidebar' || node.id === 'tabs') node.hidden = true; (node.children ?? []).forEach(hide); };
  hide(tree);
  const {closed, ids} = toast({title: 'Saved', overlay: 'o1'}, {tree});
  assert.deepEqual(closed, []);
  assert.ok(ids.includes('toast'));
});

const sample = now => [
  {id: 'a', at: now, title: 'Calendar: Discovery 1 starts in 5 min', body: 'MLT https://zoom.us/j/1', timeout: 12000},
  {id: 'b', at: now, title: 'Factory: question on OPS-412', body: 'Audit trail?', level: 'warning'},
  {id: 'c', at: now, body: 'omarchy needs login; run hc machine login omarchy'},
];

test('the dock and the pill render their items, and nothing when empty', () => {
  const store = {'toast.items': sample(Date.now())};
  const dock = toast({host: 'dock'}, {tree: layout('Parker'), store});
  assert.ok(['toast-dock', 'toast-dock-a', 'toast-dock-b', 'toast-dock-c'].every(id => dock.ids.includes(id)));
  const pill = toast({host: 'pill'}, {tree: layout('Parker'), store});
  assert.ok(pill.ids.includes('toast-pill') && pill.ids.includes('toast-pill-more'));
  assert.deepEqual(toast({host: 'dock'}, {tree: layout('Parker')}).ids, []);
});

test('the dock draws glyph badges when the sidebar is folded', () => {
  const tree = layout('Parker');
  const fold = node => { if (node.id === 'sidebar') node.size = {px: 76}; (node.children ?? []).forEach(fold); };
  fold(tree);
  const {ids} = toast({host: 'dock'}, {tree, store: {'toast.items': sample(Date.now())}});
  assert.ok(ids.includes('toast-dock-a'));
});

test('a host drops items whose timeout ran out and keeps ones with no timeout', () => {
  const now = Date.now();
  const store = {'toast.items': [{id: 'old', at: now - 20000, timeout: 5000}, {id: 'keep', at: now - 20000}]};
  const {timers} = toast({host: 'pill'}, {tree: layout('Parker'), store});
  timers.forEach(fn => fn());
  assert.deepEqual([...store['toast.items'].map(n => n.id)], ['keep']);
});
