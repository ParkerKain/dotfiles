// Next waiting agent (Cmd+;): the pure rule in mods/space-sessions/waiting.js, the command that
// uses it, and its key. Cmd+] and Cmd+[ must keep working beside it.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const {loadMod, element} = require('./_load.cjs');
const root = join(__dirname, '..');

const ctx = {};
vm.runInNewContext(readFileSync(join(root, 'mods/space-sessions/waiting.js'), 'utf8').replace(/^export /gm, '')
  + '\nthis.waitingAgents=waitingAgents;this.nextWaiting=nextWaiting;this.isDelegatedChild=isDelegatedChild;this.blockedThenDone=blockedThenDone;', ctx);
const {waitingAgents, nextWaiting, isDelegatedChild, blockedThenDone} = ctx;
const ids = list => list.map(a => a.address).join(',');
const agent = (address, status, since, tab = 'tab-' + address) => ({address, status, since, tab, pane: 'pane-' + address});
const none = new Map();
// Objects made inside the vm context have another realm's prototypes, so compare them as JSON.
const same = (actual, expected) => assert.equal(JSON.stringify(actual), JSON.stringify(expected));

test('blocked agents come before done ones, each oldest first', () => {
  const ordered = [agent('d1', 'done', 100), agent('b1', 'blocked', 300), agent('w', 'working', 1), agent('b2', 'blocked', 200), agent('d2', 'done', 50), agent('i', 'idle', 2)];
  assert.equal(ids(waitingAgents(ordered, none)), 'b2,b1,d2,d1');
});

test('an unknown since goes after the known ones of its kind, and sidebar order breaks ties', () => {
  const ordered = [agent('b0', 'blocked', null), agent('b1', 'blocked', 500), agent('d1', 'done', 7), agent('d2', 'done', 7), agent('d0', 'done', undefined)];
  assert.equal(ids(waitingAgents(ordered, none)), 'b1,b0,d1,d2,d0');
});

test('a delegated child is skipped, by its parent or its herdr-delegate label', () => {
  const ordered = [agent('parent', 'done', 900), agent('child', 'blocked', 1), agent('labelled', 'blocked', 2), agent('own', 'blocked', 3)];
  const cores = new Map([['child', {address: 'child', parent: 'parent'}], ['labelled', {address: 'labelled', labels: {'herdr-delegate': '1'}}], ['own', {address: 'own', labels: {'herdr-delegate': '0'}}]]);
  assert.equal(ids(waitingAgents(ordered, cores)), 'own,parent');
  assert.equal(nextWaiting(ordered, cores, null).agent.address, 'own');
  assert.equal(isDelegatedChild(undefined), false);
  assert.equal(isDelegatedChild({parent: ''}), false);
});

test('with nothing waiting it goes nowhere', () => {
  same({...nextWaiting([], none, null)}, {agent: null, reason: 'none'});
  const quiet = [agent('w', 'working', 1), agent('i', 'idle', 2)];
  same({...nextWaiting(quiet, none, 'w')}, {agent: null, reason: 'none'});
  const onlyChild = [agent('c', 'blocked', 1)];
  assert.equal(nextWaiting(onlyChild, new Map([['c', {parent: 'p'}]]), null).reason, 'none');
});

test('from outside the waiting list it goes to the longest waiter', () => {
  const ordered = [agent('d1', 'done', 100), agent('b1', 'blocked', 300), agent('w', 'working', 1)];
  const r = nextWaiting(ordered, none, 'w');
  assert.equal(r.agent.address, 'b1'); assert.equal(r.reason, 'first');
  assert.equal(nextWaiting(ordered, none, null).agent.address, 'b1');
});

test('already on the first one it goes to the second, and repeated presses reach every blocked agent', () => {
  const ordered = [agent('b1', 'blocked', 100), agent('b2', 'blocked', 200), agent('b3', 'blocked', 300)];
  const r = nextWaiting(ordered, none, 'b1');
  assert.equal(r.agent.address, 'b2'); assert.equal(r.reason, 'after-current');
  // Blocked agents stay blocked while looked at, so the list doesn't change between presses.
  let at = 'b1'; const seen = [];
  for (let i = 0; i < 3; i++) { at = nextWaiting(ordered, none, at).agent.address; seen.push(at); }
  assert.deepEqual(seen, ['b2', 'b3', 'b1']);
});

test('on the only waiting agent it stays put', () => {
  const ordered = [agent('b1', 'blocked', 100), agent('i', 'idle', 1)];
  same({...nextWaiting(ordered, none, 'b1')}, {agent: null, reason: 'only-current'});
});

test('a later rule can drop agents and rank them its own way', () => {
  const ordered = [agent('b1', 'blocked', 100), agent('d1', 'done', 50), agent('i1', 'idle', 10)];
  const settled = new Set(['b1']);
  const rule = (a, core) => settled.has(a.address) ? null : a.status === 'idle' && core?.labels?.unread ? 2 : blockedThenDone(a);
  const cores = new Map([['i1', {labels: {unread: '4'}}]]);
  assert.equal(ids(waitingAgents(ordered, cores, rule)), 'd1,i1');
  assert.equal(nextWaiting(ordered, cores, 'd1', rule).agent.address, 'i1');
});

// The command, run through the mod with no Herdr.
function sidebar({focusedPane = 'none', cores = [], sample = false} = {}) {
  const ran = [], notes = [];
  const context = {View: class {}, div: element, h_flex: element, v_flex: element, svg: element, image: element,
    checking: () => sample, focused: () => ({pane: focusedPane}), layout: () => ({id: 'root', children: []}), panes: () => [],
    run: (n, a) => ran.push([n, a]), props: () => ({}), shared: () => null, setShared() {}, terminals: () => cores,
    hc: async () => ({stdout: '{}'}), exec: async () => ({stdout: '{}', code: 1}), home: () => '/nowhere', setAgentOrder() {},
    notify: n => notes.push(n.title), nextCommand: () => new Promise(() => {}),
    localStorage: {getItem: () => null, setItem() {}}};
  loadMod(root, 'space-sessions', context);
  const mod = new context.Mod();
  mod.init({}, {focus_handle: () => ({focus() {}, is_focused: () => false}), spawn() {}, notify() {}, timer: {every() {}}});
  mod.allSpaces = () => [{id: 's', active: true, tabs: [{id: 'main', active: true}, {id: 'other'}, {id: 'child'}]}];
  return {mod, ran, notes};
}

test('Cmd+; selects the tab and focuses the pane of the agent it picks', () => {
  const {mod, ran, notes} = sidebar({focusedPane: 'pm', cores: [{address: 'c', parent: 'm'}]});
  mod.allAgents = () => [{address: 'm', tab: 'main', pane: 'pm', status: 'idle', since: 1}, {address: 'o', tab: 'other', pane: 'po', status: 'done', since: 9},
    {address: 'c', tab: 'child', pane: 'pc', status: 'blocked', since: 2}];
  mod.nextWaitingAgent();
  same(ran.filter(([n]) => n === 'tab.select' || n === 'pane.focus'), [['tab.select', {id: 'other'}], ['pane.focus', {pane: 'po'}]]);
  assert.deepEqual(notes, []);
});

test('Cmd+; with nothing waiting says so and moves nothing', () => {
  const {mod, ran, notes} = sidebar({focusedPane: 'pm'});
  mod.allAgents = () => [{address: 'm', tab: 'main', pane: 'pm', status: 'working', since: 1}];
  mod.nextWaitingAgent();
  same(ran.filter(([n]) => n === 'tab.select' || n === 'pane.focus'), []);
  assert.deepEqual(notes, ['Nothing waiting']);
  mod.allAgents = () => [{address: 'm', tab: 'main', pane: 'pm', status: 'blocked', since: 1}];
  mod.nextWaitingAgent();
  assert.deepEqual(notes, ['Nothing waiting', 'Nothing else waiting']);
});

test('Cmd+; in the sample (herdr-app check) runs nothing and posts nothing', () => {
  const {mod, ran, notes} = sidebar({sample: true});
  mod.nextWaitingAgent();
  same(ran.filter(([n]) => n === 'tab.select' || n === 'pane.focus'), []);
  assert.deepEqual(notes, []);
});

test('Cmd+; is bound beside Cmd+] and Cmd+[, which keep their commands, and goes to the terminal in Demo', () => {
  const keys = JSON.parse(readFileSync(join(root, 'machines/mac/keys.json')));
  assert.equal(keys.global['cmd-;'], 'space-sessions.next-waiting');
  assert.equal(keys.global['cmd-]'], 'space-sessions.next-agent');
  assert.equal(keys.global['cmd-['], 'space-sessions.prev-agent');
  assert.equal(keys['layout:Demo']['cmd-;'], 'terminal');
  assert.equal(keys['layout:Showcase']['cmd-;'], undefined);
  const owners = Object.entries(keys).flatMap(([scope, map]) => Object.keys(map).filter(k => k === 'cmd-;' && map[k] !== 'terminal').map(() => scope));
  assert.deepEqual(owners, ['global']);
  const palette = JSON.parse(readFileSync(join(root, 'mods/space-sessions/mod.json'))).palette;
  assert.ok(palette.some(p => p.command === 'space-sessions.next-waiting' && p.title === 'Next waiting agent'));
  assert.ok(readFileSync(join(root, 'mods/space-sessions/main.js'), 'utf8').includes('command === "next-waiting"'));
});
