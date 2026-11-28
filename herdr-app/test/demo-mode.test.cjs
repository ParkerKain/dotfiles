// Showcase demo tier: the generated layout, the sidebar's picks, and where Showcase lands.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
// Values from the vm context have its prototypes; compare them as plain JSON.
const eq = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

const lib = {};
vm.runInNewContext(fs.readFileSync(path.join(root, 'mods/demo-mode/showcase.js'), 'utf8').replace(/^export /gm, '')
  + '\nObject.assign(out, {PRESENT, SHOWCASE, PICKS, FAKE_DATA, SAFE, baseFor, showcaseLayout, seedPicks, landing});', {out: lib});

function blocks(node, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (node.content?.mod) found.push(node);
  for (const key of ['children', 'floating']) for (const child of node[key] ?? []) blocks(child, found);
  return found;
}
const parker = JSON.parse(fs.readFileSync(path.join(root, 'layouts/Parker.json'), 'utf8'));
const meeting = JSON.parse(fs.readFileSync(path.join(root, 'layouts/Meeting.json'), 'utf8'));

test('Showcase copies the layout with every work-data mod on fake data', () => {
  const out = lib.showcaseLayout(parker);
  const mods = blocks(out);
  for (const b of mods) {
    if (lib.FAKE_DATA.includes(b.content.mod)) assert.equal(b.content.props?.showcase, true, b.content.mod);
    else assert.notEqual(b.content.props?.showcase, true, b.content.mod);
  }
  // Every data panel in Parker, including the floating Lock-in, is covered.
  const seen = new Set(mods.map(b => b.content.mod));
  for (const mod of ['ops-tasks', 'day-view', 'day-strip', 'glances', 'artifacts', 'factory', 'lock-in', 'claude-usage', 'space-sessions', 'my-tabs'])
    assert.ok(seen.has(mod), mod);
  assert.equal(out.toast, 'demo-quiet');
});

test('Showcase keeps props the layout already sets (Frosted glass)', () => {
  const tree = {id: 'root', type: 'row', children: [{id: 'ops-tasks', type: 'block', content: {mod: 'ops-tasks', props: {glass: true}}}]};
  eq(lib.showcaseLayout(tree).children[0].content.props, {glass: true, showcase: true});
});

test('Showcase leaves the source tree alone', () => {
  const before = JSON.stringify(parker);
  lib.showcaseLayout(parker);
  assert.equal(JSON.stringify(parker), before);
});

test('mods in neither list are dropped, and a stack keeps a real active child', () => {
  const tree = {id: 'root', type: 'stack', active: 'sheet', children: [
    {id: 'sheet', type: 'block', content: {mod: 'call-sheet'}}, {id: 'new', type: 'block', content: {mod: 'some-new-panel'}},
    {id: 'files', type: 'block', content: {mod: 'my-files'}}]};
  const out = lib.showcaseLayout(tree);
  eq(out.children.map(c => c.id), ['files']);
  assert.equal(out.active, 'files');
});

test('every layout in the repo, and the generated Frosted, keeps only listed mods in Showcase', () => {
  const dir = path.join(root, 'layouts');
  const trees = fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => [f, JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))]);
  const frosted = path.join(require('node:os').homedir(), '.config/herdr-app/layouts/Frosted.json');
  if (fs.existsSync(frosted)) trees.push(['Frosted.json', JSON.parse(fs.readFileSync(frosted, 'utf8'))]);
  for (const [name, tree] of trees) {
    const kept = blocks(lib.showcaseLayout(tree)).map(b => b.content.mod);
    for (const mod of kept) assert.ok(lib.FAKE_DATA.includes(mod) || lib.SAFE.includes(mod), `${name}: ${mod}`);
    assert.ok(!kept.includes('jobs') && !kept.includes('call-sheet'), name);
  }
});

test('the base is Parker or Frosted, whichever shows, else Parker', () => {
  const all = ['main', 'Parker', 'Frosted', 'Meeting', 'Demo', 'Showcase', 'win98'];
  assert.equal(lib.baseFor('Frosted', all), 'Frosted');
  assert.equal(lib.baseFor('Parker', all), 'Parker');
  for (const name of ['Demo', 'Showcase', 'Meeting', 'main', 'win98', 'Gone', null]) assert.equal(lib.baseFor(name, all), 'Parker', String(name));
});

test('the first Showcase shows only the space you are in, and stale picks are dropped', () => {
  const open = [{id: 'sp1', active: true, tabs: [{id: 't1'}]}, {id: 'a', tabs: [{id: 't'}]}];
  eq(lib.seedPicks(null, open), {spaces: ['sp1'], hidden_tabs: []});
  eq(lib.seedPicks({spaces: ['a'], hidden_tabs: ['t']}, open), {spaces: ['a'], hidden_tabs: ['t']});
  // Every picked space was closed: seed with the active one, not a list of ghosts.
  eq(lib.seedPicks({spaces: ['gone'], hidden_tabs: ['gone-tab']}, open), {spaces: ['sp1'], hidden_tabs: []});
  eq(lib.seedPicks({spaces: 'junk'}, []), {spaces: [], hidden_tabs: []});
});

test('Showcase lands on a shown space and tab', () => {
  const spaces = [
    {id: 'private', active: true, tabs: [{id: 'p1', active: true}]},
    {id: 'demo', tabs: [{id: 'd1'}, {id: 'd2', active: true}]},
  ];
  eq(lib.landing(spaces, {spaces: ['demo'], hidden_tabs: []}), {space: 'demo', tab: 'd2', move: true});
  eq(lib.landing(spaces, {spaces: ['demo'], hidden_tabs: ['d2']}), {space: 'demo', tab: 'd1', move: true});
  eq(lib.landing(spaces, {spaces: ['private', 'demo'], hidden_tabs: []}), {space: 'private', tab: 'p1', move: false});
  // The active space is picked but its only tab is hidden: go to a space with a shown tab.
  eq(lib.landing(spaces, {spaces: ['private', 'demo'], hidden_tabs: ['p1']}), {space: 'demo', tab: 'd2', move: true});
  assert.equal(lib.landing(spaces, {spaces: ['private'], hidden_tabs: ['p1']}), null);
  assert.equal(lib.landing(spaces, {spaces: [], hidden_tabs: []}), null);
});

// The sidebar under props.showcase.
function sidebar({showcase, picks, extraTab}) {
  const folder = path.join(root, 'mods/space-sessions');
  let shared = {'demo.showcase': picks};
  const spaces = [
    {id: 'private', name: 'Client work', active: true, tabs: [{id: 'p1', name: 'Acme prep', active: true}]},
    {id: 'demo', name: 'Demo repo', tabs: [{id: 'd1', name: 'Builder'}, {id: 'd2', name: 'Secret tab'}]},
  ];
  if (extraTab) spaces.find(s => s.id === extraTab.space).tabs.push(extraTab.tab);
  const agents = [
    {address: 'a1', pane: 'x1', space: 'private', tab: 'p1', status: 'working'},
    {address: 'a2', pane: 'x2', space: 'demo', tab: 'd1', status: 'working'},
    {address: 'a3', pane: 'x3', space: 'demo', tab: 'd2', status: 'blocked'},
  ];
  const ran = [], execs = [];
  const el = () => { const p = new Proxy({}, {get: (_t, key) => (...args) => { if (key === 'when' && args[0]) args[1](p); return p; }}); return p; };
  const context = {View: class {}, div: el, h_flex: el, v_flex: el, svg: el, image: el,
    checking: () => false, focused: () => ({pane: 'x2'}), layout: () => ({id: 'root', children: []}), panes: () => [],
    run: (n, a) => ran.push([n, a]), props: () => (showcase ? {showcase: true} : {}),
    shared: k => shared[k], setShared: (k, v) => { shared[k] = v; },
    spaces: () => spaces, agents: () => agents, terminals: () => [], setAgentOrder() {},
    exec: async (cmd) => { execs.push(cmd); return {code: 1, stdout: ''}; }, home: () => '/h',
    hc: async () => ({stdout: '{}'}), nextCommand: () => new Promise(() => {}), openOverlay() {},
    localStorage: {getItem: () => null, setItem() {}}};
  const model = fs.readFileSync(path.join(folder, 'model.js'), 'utf8').replace(/^export /gm, '');
  const source = fs.readFileSync(path.join(folder, 'main.js'), 'utf8').replace(/^import .*;\n/gm, '').replace('export default class ', 'globalThis.Mod = class ');
  vm.runInNewContext(model + '\n' + source, context);
  const mod = new context.Mod();
  const cx = {focus_handle: () => ({focus() {}, is_focused: () => true}), spawn(fn) { fn(cx); }, notify() {}, timer: {every() {}}};
  mod.init({}, cx);
  return {mod, ran, execs, shared: () => shared};
}

test('outside Showcase the sidebar shows everything', () => {
  const {mod} = sidebar({showcase: false, picks: {spaces: ['demo'], hidden_tabs: ['d2']}});
  eq(mod.allSpaces().map(s => s.id), ['private', 'demo']);
  assert.equal(mod.allAgents().length, 3);
});

test('in Showcase only picked spaces and unhidden tabs show', () => {
  const {mod} = sidebar({showcase: true, picks: {spaces: ['demo'], hidden_tabs: ['d2']}});
  const spaces = mod.allSpaces();
  eq(spaces.map(s => s.id), ['demo']);
  eq(spaces[0].tabs.map(t => t.id), ['d1']);
  eq(mod.allAgents().map(a => a.address), ['a2']);
  assert.doesNotThrow(() => mod.renderSpaces({}));
});

test('in Showcase Cmd+] never reaches a hidden agent', () => {
  const {mod, ran} = sidebar({showcase: true, picks: {spaces: ['demo'], hidden_tabs: ['d2']}});
  mod.stepAgent(1); mod.stepAgent(1); mod.stepAgent(-1);
  const tabs = ran.filter(([n]) => n === 'tab.select').map(([, a]) => a.id);
  assert.ok(tabs.length > 0);
  assert.ok(tabs.every(id => id === 'd1'), tabs.join());
});

test('in Showcase the sidebar never reads real tasks', () => {
  const {execs} = sidebar({showcase: true, picks: {spaces: ['demo'], hidden_tabs: []}});
  assert.ok(!execs.some(cmd => String(cmd).includes('ops-tasks')));
  const outside = sidebar({showcase: false, picks: null});
  assert.ok(outside.execs.some(cmd => String(cmd).includes('ops-tasks')));
});

test('pick mode shows a space, then hides one of its tabs, then hides the space again', () => {
  const {mod, shared} = sidebar({showcase: false, picks: null});
  mod.pick('space', 'demo');
  eq(shared()['demo.showcase'], {spaces: ['demo'], hidden_tabs: []});
  mod.pick('tab', 'd2');
  eq(shared()['demo.showcase'], {spaces: ['demo'], hidden_tabs: ['d2']});
  mod.pick('space', 'demo');
  eq(shared()['demo.showcase'].spaces, []);
  mod.togglePicking();
  assert.doesNotThrow(() => mod.renderSpaces({}));
});

test('in Showcase the sidebar moves off a hidden tab left on screen', () => {
  const {mod, ran} = sidebar({showcase: true, picks: {spaces: ['demo'], hidden_tabs: ['d2']}});
  mod.renderSpaces({});
  eq(ran.filter(([n]) => n === 'space.select' || n === 'tab.select'), [['space.select', {id: 'demo'}], ['tab.select', {id: 'd1'}]]);
  // Throttled: an immediate second render doesn't repeat the switch.
  mod.renderSpaces({});
  assert.equal(ran.filter(([n]) => n === 'tab.select').length, 1);
});

test('outside Showcase the sidebar never moves the screen', () => {
  const {mod, ran} = sidebar({showcase: false, picks: {spaces: ['demo'], hidden_tabs: ['d2']}});
  mod.renderSpaces({});
  assert.equal(ran.filter(([n]) => n === 'space.select' || n === 'tab.select').length, 0);
});

test('pick mode does nothing inside Showcase', () => {
  const {mod} = sidebar({showcase: true, picks: {spaces: ['demo'], hidden_tabs: []}});
  mod.togglePicking();
  assert.equal(mod.picking, false);
});

test('the guard falls through to another picked space when the active one has no shown tab', () => {
  const {mod, ran} = sidebar({showcase: true, picks: {spaces: ['private', 'demo'], hidden_tabs: ['p1']}});
  mod.renderSpaces({});
  eq(ran.filter(([n]) => n === 'tab.select').map(([, a]) => a.id), ['d1']);
});

test('the guard stays in the active space when it still has a shown tab', () => {
  const {mod, ran} = sidebar({showcase: true, picks: {spaces: ['private', 'demo'], hidden_tabs: ['p1']},
    extraTab: {space: 'private', tab: {id: 'p0', name: 'Shown'}}});
  mod.renderSpaces({});
  eq(ran.filter(([n]) => n === 'space.select' || n === 'tab.select'), [['tab.select', {id: 'p0'}]]);
});

test('when no shown tab is left, the guard opens one new tab in a picked space', () => {
  const {mod, ran} = sidebar({showcase: true, picks: {spaces: ['private'], hidden_tabs: ['p1']}});
  mod.renderSpaces({}); mod.renderSpaces({});
  eq(ran.filter(([n]) => n === 'tab.new'), [['tab.new', {space: 'private'}]]);
});
