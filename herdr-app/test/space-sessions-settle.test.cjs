// Settle, snooze and mark unread: the pure rule in mods/space-sessions/settle.js and how Cmd+;
// (waiting.js) uses it.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const root = join(__dirname, '..');

const load = file => readFileSync(join(root, 'mods/space-sessions', file), 'utf8').replace(/^export /gm, '');
const ctx = {};
vm.runInNewContext(load('settle.js') + load('waiting.js') + '\nthis.s2={dotFor,snoozeLabel,unreadToClear,waitingSummary};this.s={waitState,waitingRule,kidStatuses,settledTurn,settleLabel,unreadLabel,snoozePresets,tabSettled,isWaiting,waitingAgents,nextWaiting};', ctx);
const {waitState, waitingRule, kidStatuses, settledTurn, settleLabel, unreadLabel, snoozePresets, tabSettled, isWaiting, waitingAgents, nextWaiting} = ctx.s;
const NOW = 1_700_000_000_000;
const a = (status, address = 'x') => ({address, status});
const core = (turn, labels = {}) => ({turn, labels});
const ids = list => list.map(x => x.address).join(',');

test('a finished agent waits: done, idle after you looked, and blocked', () => {
  assert.equal(waitState(a('done'), core(3), NOW), 'done');
  assert.equal(waitState(a('idle'), core(3), NOW), 'idle');
  assert.equal(waitState(a('blocked'), core(3), NOW), 'blocked');
  for (const s of ['done', 'idle', 'blocked']) assert.ok(isWaiting(waitState(a(s), core(3), NOW)));
});

test('a working agent, or one that never ran a turn, does not wait', () => {
  assert.equal(waitState(a('working'), core(3), NOW), null);
  assert.equal(waitState(a('idle'), core(0), NOW), null);
  assert.equal(waitState(a('idle'), undefined, NOW), null);
  assert.equal(waitState(a('idle'), core(3), NOW, ['working']), null);
});

test('settled lasts while the turn count is unchanged', () => {
  const labels = {settled: `${NOW - 5000}:3`};
  assert.equal(waitState(a('idle'), core(3, labels), NOW), 'settled');
  assert.equal(waitState(a('done'), core(3, labels), NOW), 'settled');
  // A new turn ended since: waiting again.
  assert.equal(waitState(a('done'), core(4, labels), NOW), 'done');
  assert.equal(waitState(a('idle'), core(4, labels), NOW), 'idle');
});

test('working or blocked, its own or a sub-agent\'s, ends a settle', () => {
  const labels = {settled: `${NOW}:3`};
  assert.equal(waitState(a('working'), core(3, labels), NOW), null);
  assert.equal(waitState(a('blocked'), core(3, labels), NOW), 'blocked');
  assert.equal(waitState(a('idle'), core(3, labels), NOW, ['blocked']), 'blocked');
  assert.equal(waitState(a('idle'), core(3, labels), NOW, ['working']), null);
  assert.equal(waitState(a('idle'), core(3, labels), NOW, ['idle', 'done']), 'settled');
});

test('an empty or broken settled label is no settle', () => {
  for (const v of ['', '123', 'x:y', ':']) assert.equal(waitState(a('idle'), core(3, {settled: v}), NOW), 'idle', v);
  assert.equal(settledTurn({settled: '5:7'}), 7);
  assert.equal(settledTurn({}), null);
  assert.equal(settledTurn(undefined), null);
});

test('snoozed hides an agent until it wakes, and a block wakes it early', () => {
  const labels = {snoozed: String(NOW + 60_000)};
  assert.equal(waitState(a('done'), core(3, labels), NOW), 'snoozed');
  assert.equal(waitState(a('idle'), core(3, labels), NOW), 'snoozed');
  assert.equal(waitState(a('done'), core(3, labels), NOW + 60_000), 'done');
  assert.equal(waitState(a('blocked'), core(3, labels), NOW), 'blocked');
  assert.equal(waitState(a('idle'), core(3, labels), NOW, ['blocked']), 'blocked');
  assert.equal(waitState(a('done'), core(3, {snoozed: ''}), NOW), 'done');
});

test('marked unread holds for the turn it was marked on', () => {
  assert.equal(waitState(a('idle'), core(3, {unread: '3'}), NOW), 'unread');
  assert.equal(waitState(a('idle'), core(4, {unread: '3'}), NOW), 'idle');
  assert.equal(waitState(a('idle'), core(3, {unread: ''}), NOW), 'idle');
  // A done agent is unread already.
  assert.equal(waitState(a('done'), core(3, {unread: '3'}), NOW), 'done');
  // Settled wins over an old unread mark for the same turn.
  assert.equal(waitState(a('idle'), core(3, {unread: '3', settled: `${NOW}:3`}), NOW), 'settled');
});

test('Cmd+; ranks blocked, done, unread, then seen, and drops settled and snoozed agents', () => {
  const ordered = [
    {address: 'seen', status: 'idle', since: 10}, {address: 'unread', status: 'idle', since: 20},
    {address: 'done', status: 'done', since: 30}, {address: 'blocked', status: 'blocked', since: 40},
    {address: 'settled', status: 'done', since: 1}, {address: 'snoozed', status: 'idle', since: 2},
    {address: 'fresh', status: 'idle', since: 3}, {address: 'busy', status: 'working', since: 4}];
  const cores = new Map(Object.entries({
    seen: core(2), unread: core(2, {unread: '2'}), done: core(2), blocked: core(2),
    settled: core(2, {settled: `${NOW}:2`}), snoozed: core(2, {snoozed: String(NOW + 1)}), fresh: core(0), busy: core(2)}));
  assert.equal(ids(waitingAgents(ordered, cores, waitingRule(NOW))), 'blocked,done,unread,seen');
});

test('Cmd+; goes on past a done agent that turned idle and stayed in the list', () => {
  // Blocked A, done B and C, seen D. Looking at B turns it idle, so it moves to the seen rank.
  const status = {a: 'blocked', b: 'done', c: 'done', d: 'idle'};
  const since = {a: 100, b: 200, c: 300, d: 50};
  const cores = new Map(['a', 'b', 'c', 'd'].map(id => [id, core(1)]));
  const now = () => ['a', 'b', 'c', 'd'].map(id => ({address: id, status: status[id], since: since[id]}));
  let at = 'elsewhere', last = null; const seen = [];
  for (let i = 0; i < 5; i++) {
    const r = nextWaiting(now(), cores, at, waitingRule(NOW), last);
    at = r.agent.address; last = r.mark; seen.push(at);
    if (status[at] === 'done') status[at] = 'idle';
  }
  // After C the seen ones come in since order: D (50), B (200), C (300), then wrap to A.
  assert.deepEqual(seen, ['a', 'b', 'c', 'd', 'b']);
});

test('sub-agent statuses come from terminals(), through a shell, and a seen done counts as idle', () => {
  const kidsOf = kidStatuses([
    {address: 'p'}, {address: 'shell', parent: 'p'}, {address: 'k1', parent: 'shell', status: 'working'},
    {address: 'k2', parent: 'p', status: 'done', turn: 2, labels: {'herdr.seen': '2'}},
    {address: 'k3', parent: 'p', status: 'blocked', state: 'exited'},
    {address: 'loop', parent: 'loop2', status: 'idle'}, {address: 'loop2', parent: 'loop', status: 'idle'}]);
  assert.deepEqual([...kidsOf('p')].sort(), ['idle', 'working']);
  assert.deepEqual([...kidsOf('nobody')], []);
  assert.deepEqual([...kidsOf('loop')], ['idle']);
});

test('the labels each action writes', () => {
  assert.deepEqual([...settleLabel(core(4), NOW, 'idle')], ['settled', `${NOW}:4`]);
  assert.deepEqual([...settleLabel(core(4), NOW, 'settled')], ['settled', '']);
  assert.deepEqual([...settleLabel(undefined, NOW, 'done')], ['settled', `${NOW}:0`]);
  assert.deepEqual([...unreadLabel(core(6))], ['unread', '6']);
});

test('snooze presets are soonest first and leave out a time that passed', () => {
  const morning = new Date(2026, 11, 9, 7, 30).getTime();
  assert.deepEqual([...snoozePresets(morning).map(p => p.label)], ['In 1 hour', 'This evening', 'Tomorrow 9am']);
  assert.equal(snoozePresets(morning)[1].at, new Date(2026, 11, 9, 18).getTime());
  assert.equal(snoozePresets(morning)[2].at, new Date(2026, 11, 10, 9).getTime());
  const night = new Date(2026, 11, 9, 21, 0).getTime();
  assert.deepEqual([...snoozePresets(night).map(p => p.label)], ['In 1 hour', 'Tomorrow 9am']);
});

test('a tab folds into Settled only when nothing in it works or waits', () => {
  assert.equal(tabSettled(['settled']), true);
  assert.equal(tabSettled(['settled', null], ['idle', 'idle']), true);
  assert.equal(tabSettled(['settled', 'done']), false);
  assert.equal(tabSettled(['settled', null], ['idle', 'working']), false);
  assert.equal(tabSettled([null]), false);
  assert.equal(tabSettled(['snoozed']), true);
  assert.equal(tabSettled(['snoozed', 'idle']), false);
});

test('a row shows one dot: blocked, done, unread, working, then seen', () => {
  const {dotFor} = ctx.s2;
  assert.equal(dotFor(['idle', 'blocked', 'done']), 'blocked');
  assert.equal(dotFor(['idle', 'unread', 'done']), 'done');
  assert.equal(dotFor(['idle', 'unread'], ['working']), 'unread');
  assert.equal(dotFor(['idle', null], ['idle', 'working']), 'working');
  assert.equal(dotFor(['idle']), 'idle');
  assert.equal(dotFor(['settled', 'snoozed', null]), null);
});

// The commands, run through the mod with no Herdr.
const {loadMod, element} = require('./_load.cjs');
function sidebar({focusedPane = 'none', cores = [], agents = [], sample = false, hcCode = 0} = {}) {
  const labelled = [], notes = [];
  const context = {View: class {}, div: element, h_flex: element, v_flex: element, svg: element, image: element,
    checking: () => sample, focused: () => ({pane: focusedPane}), layout: () => ({id: 'root', children: []}), panes: () => [],
    run() {}, props: () => ({}), shared: () => null, setShared() {}, terminals: () => cores, agents: () => agents, spaces: () => [],
    hc: async args => { labelled.push(args.join(' ')); return {code: hcCode, stdout: '', stderr: 'nope'}; },
    exec: async () => ({stdout: '{}', code: 1}), home: () => '/nowhere', setAgentOrder() {},
    notify: n => notes.push(n.title), nextCommand: () => new Promise(() => {}),
    localStorage: {getItem: () => null, setItem() {}}};
  loadMod(root, 'space-sessions', context);
  const mod = new context.Mod();
  mod.init({}, {focus_handle: () => ({focus() {}, is_focused: () => false}), spawn() {}, notify() {}, timer: {every() {}}});
  return {mod, labelled, notes};
}
const settled = l => l.filter(x => x.startsWith('label ')).map(x => x.replace(/settled=\d{13}:/, 'settled=<ms>:'));
const tick = () => new Promise(r => setTimeout(r, 0));

test('Cmd+Shift+S settles the agent in view, and again unsettles it', async () => {
  const agents = [{address: 'm', tab: 'main', pane: 'pm', status: 'idle'}];
  let {mod, labelled, notes} = sidebar({focusedPane: 'pm', agents, cores: [{address: 'm', turn: 4, labels: {}}]});
  mod.settleInView(); await tick();
  assert.deepEqual(settled(labelled), ['label m settled=<ms>:4']);
  assert.deepEqual(notes, ['Settled']);
  ({mod, labelled, notes} = sidebar({focusedPane: 'pm', agents, cores: [{address: 'm', turn: 4, labels: {settled: '1:4'}}]}));
  mod.settleInView(); await tick();
  assert.deepEqual(labelled, ['label m settled=']);
  assert.deepEqual(notes, ['Unsettled']);
});

test('settling a done agent works, a working one is refused, and nothing in view says so', async () => {
  let {mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'done'}], cores: [{address: 'm', turn: 2}]});
  mod.settleInView(); await tick();
  assert.deepEqual(settled(labelled), ['label m settled=<ms>:2']);
  ({mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'working'}], cores: [{address: 'm', turn: 2}]}));
  mod.settleInView(); await tick();
  assert.deepEqual(labelled, []); assert.deepEqual(notes, ['Still working']);
  ({mod, labelled, notes} = sidebar({focusedPane: 'nowhere', agents: [{address: 'm', pane: 'pm', status: 'idle'}]}));
  mod.settleInView(); await tick();
  assert.deepEqual(labelled, []); assert.deepEqual(notes, ['No agent in view']);
});

test('with a delegated child in view it settles the parent, and a refused write says so', async () => {
  const agents = [{address: 'p', pane: 'pp', status: 'idle'}, {address: 'c', pane: 'pc', status: 'idle'}];
  let {mod, labelled, notes} = sidebar({focusedPane: 'pc', agents, cores: [{address: 'p', turn: 3}, {address: 'c', parent: 'p', turn: 1}]});
  mod.settleInView(); await tick();
  assert.deepEqual(settled(labelled), ['label p settled=<ms>:3']);
  ({mod, labelled, notes} = sidebar({focusedPane: 'pp', agents, cores: [{address: 'p', turn: 3}], hcCode: 1}));
  mod.settleInView(); await tick();
  assert.deepEqual(notes, ["Couldn't update the agent"]);
});

test('in the sample (herdr-app check) settle writes nothing', async () => {
  const {mod, labelled, notes} = sidebar({sample: true, focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'idle'}]});
  mod.settleInView(); await tick();
  assert.deepEqual(labelled, []); assert.deepEqual(notes, []);
});

test('Cmd+Shift+S is a free global key bound to settle, with a palette entry', () => {
  const keys = JSON.parse(readFileSync(join(root, 'machines/mac/keys.json')));
  assert.equal(keys.global['cmd-shift-s'], 'space-sessions.settle');
  // The launcher keeps its own Cmd+Shift+S while it has focus, and Present sends it to the terminal.
  assert.equal(keys['mod:session-launcher']['cmd-shift-s'], 'session-launcher.start');
  assert.equal(keys['layout:Demo']['cmd-shift-s'], 'terminal');
  const palette = JSON.parse(readFileSync(join(root, 'mods/space-sessions/mod.json'))).palette;
  assert.ok(palette.some(p => p.command === 'space-sessions.settle'));
  assert.ok(readFileSync(join(root, 'mods/space-sessions/main.js'), 'utf8').includes('command === "settle"'));
});

function rendered({cores, agents, tabs, focus = () => 'none'}) {
  const ids = [], el = () => element([], ids);
  const context = {View: class {}, div: el, h_flex: el, v_flex: el, svg: el, image: el,
    checking: () => false, focused: () => ({pane: focus()}), layout: () => ({id: 'root', children: []}), panes: () => [],
    run() {}, props: () => ({showcase: true}), shared: () => ({spaces: ['s'], hidden_tabs: []}), setShared() {}, terminals: () => cores, agents: () => agents,
    spaces: () => [{id: 's', name: 'S', active: true, tabs}], hc: async () => ({code: 0}), exec: async () => ({stdout: '{}', code: 1}),
    home: () => '/nowhere', setAgentOrder() {}, notify() {}, nextCommand: () => new Promise(() => {}), openOverlay() {},
    localStorage: {getItem: () => null, setItem() {}}};
  loadMod(root, 'space-sessions', context);
  const mod = new context.Mod();
  mod.init({}, {focus_handle: () => ({focus() {}, is_focused: () => true}), spawn() {}, notify() {}, timer: {every() {}}});
  mod.guardShowcase = () => {};
  return {mod, ids, render: () => { ids.length = 0; mod.renderSpaces({}); return ids; }};
}

test('a settled tab folds into a closed Settled group at the bottom of its space', () => {
  const tabs = [{id: 'a', name: 'A', active: true}, {id: 'b', name: 'B'}, {id: 'c', name: 'C'}, {id: 'd', name: 'D'}];
  const agents = [{address: 'xa', tab: 'a', pane: 'pa', space: 's', status: 'idle'}, {address: 'xb', tab: 'b', pane: 'pb', space: 's', status: 'idle'},
    {address: 'xc', tab: 'c', pane: 'pc', space: 's', status: 'working'}, {address: 'xd', tab: 'd', pane: 'pd', space: 's', status: 'done'}];
  const cores = [{address: 'xa', turn: 2, labels: {settled: '1:2'}}, {address: 'xb', turn: 2}, {address: 'xc', turn: 2, labels: {settled: '1:2'}},
    {address: 'xd', turn: 3, labels: {settled: '1:2'}}];
  const {mod, render} = rendered({cores, agents, tabs});
  let ids = render();
  // Only A stays settled: C is working and D finished a turn since.
  assert.ok(ids.includes('settled-s'));
  assert.ok(!ids.includes('session-a'));
  for (const id of ['b', 'c', 'd']) assert.ok(ids.includes('session-' + id), id);
  assert.ok(ids.indexOf('settled-s') > ids.indexOf('session-d'));
  mod.startHints(); render();
  assert.deepEqual([...mod.hintMap.map(([, t]) => t.id)], ['b', 'c', 'd']);
  mod.endHints(false);
  mod.openSettled.add('s');
  ids = render();
  assert.ok(ids.includes('session-a') && ids.includes('settled-tabs-s'));
  mod.startHints(); render();
  // Letters follow the screen: the open Settled group's tabs come last.
  assert.deepEqual([...mod.hintMap.map(([, t]) => t.id)], ['b', 'c', 'd', 'a']);
});

test('with nothing settled there is no Settled row', () => {
  const {render} = rendered({tabs: [{id: 'a', name: 'A'}], agents: [{address: 'xa', tab: 'a', pane: 'pa', space: 's', status: 'idle'}], cores: [{address: 'xa', turn: 1}]});
  assert.ok(!render().includes('settled-s'));
});

test('a snooze preset writes its wake time, and one that passed writes nothing', () => {
  const {snoozeLabel} = ctx.s2;
  const morning = new Date(2026, 11, 9, 7, 30).getTime();
  assert.deepEqual([...snoozeLabel('hour', morning)], ['snoozed', String(morning + 3600000)]);
  assert.deepEqual([...snoozeLabel('tomorrow', morning)], ['snoozed', String(new Date(2026, 11, 10, 9).getTime())]);
  assert.equal(snoozeLabel('evening', new Date(2026, 11, 9, 19).getTime()), null);
  assert.equal(snoozeLabel('nonsense', morning), null);
});

test('the snooze commands label the agent in view, wake it, and refuse a past time', async () => {
  const agents = [{address: 'm', pane: 'pm', status: 'done'}];
  let {mod, labelled, notes} = sidebar({focusedPane: 'pm', agents, cores: [{address: 'm', turn: 2}]});
  mod.snoozeInView('hour'); await tick();
  assert.equal(labelled.length, 1);
  assert.match(labelled[0], /^label m snoozed=\d{13}$/);
  assert.ok(Math.abs(Number(labelled[0].split('=')[1]) - Date.now() - 3600000) < 5000);
  assert.deepEqual(notes, ['Snoozed']);
  ({mod, labelled, notes} = sidebar({focusedPane: 'pm', agents, cores: [{address: 'm', turn: 2, labels: {snoozed: String(Date.now() + 9e6)}}]}));
  mod.snoozeInView('wake'); await tick();
  assert.deepEqual(labelled, ['label m snoozed=']);
  assert.deepEqual(notes, ['Woken']);
  ({mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'blocked'}], cores: [{address: 'm', turn: 2}]}));
  mod.snoozeInView('hour'); await tick();
  assert.deepEqual(labelled, []); assert.deepEqual(notes, ['It needs you now']);
});

test('every snooze command has a palette entry and a handler', () => {
  const palette = JSON.parse(readFileSync(join(root, 'mods/space-sessions/mod.json'))).palette;
  const main = readFileSync(join(root, 'mods/space-sessions/main.js'), 'utf8');
  for (const id of ['hour', 'evening', 'tomorrow', 'wake']) {
    assert.ok(palette.some(p => p.command === `space-sessions.snooze-${id}`), id);
  }
  assert.ok(main.includes('startsWith("snooze-")'));
});

test('an unread mark clears once you leave the agent and come back', () => {
  const {unreadToClear} = ctx.s2;
  let left = new Set();
  // Marked while in view: nothing yet.
  let r = unreadToClear(['m'], 'm', left); assert.deepEqual([...r.clear], []); left = r.left;
  // Away: it counts as left, and stays marked.
  r = unreadToClear(['m'], 'other', left); assert.deepEqual([...r.clear], []); left = r.left;
  assert.ok(left.has('m'));
  // Back: clear it.
  r = unreadToClear(['m'], 'm', left); assert.deepEqual([...r.clear], ['m']);
  // A mark that's gone drops out of left.
  assert.equal(unreadToClear([], 'm', new Set(['m'])).left.size, 0);
});

test('Mark agent unread labels the idle agent in view, toggles off, and clears after leave and return', async () => {
  let pane = 'pm';
  const agents = [{address: 'm', pane: 'pm', status: 'idle', tab: 't'}, {address: 'o', pane: 'po', status: 'idle', tab: 't'}];
  const cores = [{address: 'm', turn: 5, labels: {settled: '1:5'}}, {address: 'o', turn: 1}];
  let {mod, labelled, notes} = sidebar({focusedPane: 'pm', agents, cores});
  mod.markUnreadInView(); await tick();
  assert.deepEqual(labelled, ['label m unread=5', 'label m settled=']);
  assert.deepEqual(notes, ['Marked unread']);
  // Already marked: the command marks it read.
  const marked = [{address: 'm', turn: 5, labels: {unread: '5'}}, {address: 'o', turn: 1}];
  ({mod, labelled, notes} = sidebar({focusedPane: 'pm', agents, cores: marked}));
  mod.markUnreadInView(); await tick();
  assert.deepEqual(labelled, ['label m unread=']); assert.deepEqual(notes, ['Marked read']);
  // Working, done and blocked agents are refused.
  for (const [status, say] of [['working', 'Still working'], ['done', "It's unread already"], ['blocked', 'It needs you now']]) {
    ({mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status}], cores: [{address: 'm', turn: 2}]}));
    mod.markUnreadInView(); await tick();
    assert.deepEqual(labelled, [], status); assert.deepEqual(notes, [say]);
  }
});

test('the sidebar clears an unread mark when focus leaves the agent and comes back', async () => {
  const marked = [{address: 'm', turn: 5, labels: {unread: '5'}}, {address: 'o', turn: 1}];
  const agents = [{address: 'm', pane: 'pm', status: 'idle'}, {address: 'o', pane: 'po', status: 'idle'}];
  let pane = 'pm';
  const {mod, labelled} = sidebar({focusedPane: 'pm', agents, cores: marked});
  const states = () => mod.waitStates(agents, marked);
  const focusedTo = p => { pane = p; mod.agentInView = () => agents.find(a => a.pane === pane); };
  focusedTo('pm'); mod.trackUnread(states(), marked); await tick();
  assert.deepEqual(labelled, []);
  focusedTo('po'); mod.trackUnread(states(), marked); await tick();
  assert.deepEqual(labelled, []);
  focusedTo('pm'); mod.trackUnread(states(), marked); await tick();
  assert.deepEqual(labelled, ['label m unread=']);
});

test('shared agents.waiting holds the count, the blocked count and the Cmd+; order, written on change only', () => {
  const sets = [];
  const ids = [], el = () => element([], ids);
  const agents = [{address: 'a', tab: 't', pane: 'pa', space: 's', status: 'idle', since: 5}, {address: 'b', tab: 't', pane: 'pb', space: 's', status: 'blocked', since: 9},
    {address: 'c', tab: 't', pane: 'pc', space: 's', status: 'done', since: 1}, {address: 'd', tab: 't', pane: 'pd', space: 's', status: 'idle', since: 1}];
  const cores = [{address: 'a', turn: 1}, {address: 'b', turn: 1}, {address: 'c', turn: 1}, {address: 'd', turn: 1, labels: {settled: '1:1'}}];
  const context = {View: class {}, div: el, h_flex: el, v_flex: el, svg: el, image: el,
    checking: () => false, focused: () => ({pane: 'none'}), layout: () => ({id: 'root', children: []}), panes: () => [],
    run() {}, props: () => ({}), shared: () => null, setShared: (k, v) => sets.push([k, JSON.stringify(v)]), terminals: () => cores, agents: () => agents,
    spaces: () => [{id: 's', name: 'S', active: true, tabs: [{id: 't', name: 'T', active: true}]}], hc: async () => ({code: 0}),
    exec: async () => ({stdout: '{}', code: 1}), home: () => '/nowhere', setAgentOrder() {}, notify() {}, nextCommand: () => new Promise(() => {}),
    openOverlay() {}, localStorage: {getItem: () => null, setItem() {}}};
  loadMod(root, 'space-sessions', context);
  const mod = new context.Mod();
  mod.init({}, {focus_handle: () => ({focus() {}, is_focused: () => false}), spawn() {}, notify() {}, timer: {every() {}}});
  mod.renderSpaces({}); mod.renderSpaces({});
  const published = sets.filter(([k]) => k === 'agents.waiting');
  assert.equal(published.length, 1);
  assert.deepEqual(JSON.parse(published[0][1]), {count: 3, blocked: 1, agents: ['b', 'c', 'a']});
  agents[1].status = 'working';
  mod.renderSpaces({});
  assert.deepEqual(JSON.parse(sets.filter(([k]) => k === 'agents.waiting').at(-1)[1]), {count: 2, blocked: 0, agents: ['c', 'a']});
});

// Review fixes.
test('Cmd+; on an agent that went from done to blocked while in view goes to the next blocked one', () => {
  const cores = new Map(['a', 'b', 'c'].map(id => [id, core(1)]));
  const rows = s => [{address: 'a', status: s, since: 100}, {address: 'b', status: 'blocked', since: 400}, {address: 'c', status: 'done', since: 500}];
  const first = nextWaiting(rows('done'), cores, 'elsewhere', waitingRule(NOW));
  // b is blocked, so it comes first. Go to a by hand, as Parker might, with the mark on a.
  const mark = {address: 'a', rank: 1, since: 100, index: 0};
  assert.equal(first.agent.address, 'b');
  assert.equal(nextWaiting(rows('blocked'), cores, 'a', waitingRule(NOW), mark).agent.address, 'b');
  // Looking at a made it less urgent (done to idle): carry on from where it stood, to c.
  assert.equal(nextWaiting(rows('idle'), cores, 'a', waitingRule(NOW), mark).agent.address, 'c');
});

test('a failed turn, its own or a sub-agent\'s, needs you and ends a settle or snooze', () => {
  const labels = {settled: `${NOW}:3`, snoozed: String(NOW + 9e6)};
  assert.equal(waitState(a('idle'), {turn: 3, labels, status: 'error'}, NOW), 'blocked');
  const kidsOf = kidStatuses([{address: 'k', parent: 'p', status: 'error'}]);
  assert.deepEqual([...kidsOf('p')], ['blocked']);
  assert.equal(waitState(a('idle', 'p'), core(3, labels), NOW, kidsOf('p')), 'blocked');
});

test('settle refuses a blocked agent and wakes a snoozed one into Settled', async () => {
  let {mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'blocked'}], cores: [{address: 'm', turn: 2}]});
  mod.settleInView(); await tick();
  assert.deepEqual(labelled, []); assert.deepEqual(notes, ['It needs you now']);
  ({mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'idle'}],
    cores: [{address: 'm', turn: 2, labels: {settled: '1:2', snoozed: String(Date.now() + 9e6)}}]}));
  mod.settleInView(); await tick();
  assert.deepEqual(settled(labelled), ['label m settled=<ms>:2', 'label m snoozed=']);
  assert.deepEqual(notes, ['Settled']);
});

test('mark unread on a snoozed agent wakes it', async () => {
  const {mod, labelled} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'idle'}],
    cores: [{address: 'm', turn: 2, labels: {snoozed: String(Date.now() + 9e6)}}]});
  mod.markUnreadInView(); await tick();
  assert.deepEqual(labelled, ['label m unread=2', 'label m snoozed=']);
});

test('Cmd+] skips tabs folded in a closed Settled group, and they go last in agent order', () => {
  const tabs = [{id: 'x', name: 'X', active: true}, {id: 's', name: 'S'}, {id: 'y', name: 'Y'}];
  const agents = [{address: 'ax', tab: 'x', pane: 'px', space: 's', status: 'idle'}, {address: 'as', tab: 's', pane: 'ps', space: 's', status: 'idle'},
    {address: 'ay', tab: 'y', pane: 'py', space: 's', status: 'idle'}];
  const cores = [{address: 'ax', turn: 1}, {address: 'as', turn: 1, labels: {settled: '1:1'}}, {address: 'ay', turn: 1}];
  let pane = 'px';
  const {mod, render} = rendered({cores, agents, tabs, focus: () => pane});
  render();
  assert.deepEqual([...mod.orderedAgents().ordered.map(x => x.address)], ['ax', 'ay', 'as']);
  const went = [];
  mod.act = (n, args) => { if (n === 'pane.focus') { pane = args.pane; went.push(pane); } };
  // Closed group: x, y, x. S is folded.
  mod.stepAgent(1); mod.stepAgent(1);
  assert.deepEqual(went, ['py', 'px']);
  // Open group: x, y, then s at the bottom.
  mod.openSettled.add('s'); render(); went.length = 0;
  mod.stepAgent(1); mod.stepAgent(1); mod.stepAgent(1);
  assert.deepEqual(went, ['py', 'ps', 'px']);
});

test('a seen delegated child draws no ring, while its done and blocked still show', () => {
  const {mod} = sidebar({});
  const agents = [{address: 'c', status: 'idle'}, {address: 'd', status: 'done'}, {address: 'o', status: 'idle'}];
  const list = [{address: 'c', turn: 2, parent: 'p'}, {address: 'd', turn: 2, labels: {'herdr-delegate': '1'}}, {address: 'o', turn: 2}];
  const states = mod.waitStates(agents, list);
  assert.equal(states.get('c'), null);
  assert.equal(states.get('d'), 'done');
  assert.equal(states.get('o'), 'idle');
});

// Second review pass.
test('mark unread on a snoozed agent that was settled underneath clears both, and wakes a done one', async () => {
  let {mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'idle'}],
    cores: [{address: 'm', turn: 3, labels: {settled: '1:3', snoozed: String(Date.now() + 9e6)}}]});
  mod.markUnreadInView(); await tick();
  assert.deepEqual(labelled, ['label m unread=3', 'label m settled=', 'label m snoozed=']);
  ({mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'done'}],
    cores: [{address: 'm', turn: 3, labels: {snoozed: String(Date.now() + 9e6)}}]}));
  mod.markUnreadInView(); await tick();
  assert.deepEqual(labelled, ['label m snoozed=']); assert.deepEqual(notes, ['Marked unread']);
});

test('the fold is worked out fresh each time, with no render, and reaches tabs owned two levels down', () => {
  const tabs = [{id: 'x', name: 'X', active: true}, {id: 's', name: 'S'}, {id: 'k', name: 'K'}, {id: 'g', name: 'G'}];
  const agents = [{address: 'ax', tab: 'x', pane: 'px', space: 's', status: 'idle'}, {address: 'as', tab: 's', pane: 'ps', space: 's', status: 'idle'},
    {address: 'ak', tab: 'k', pane: 'pk', space: 's', status: 'idle'}, {address: 'ag', tab: 'g', pane: 'pg', space: 's', status: 'idle'}];
  // k is owned by s (its agent's parent is as), and g by k.
  const cores = [{address: 'ax', turn: 1}, {address: 'as', turn: 1, labels: {settled: '1:1'}}, {address: 'ak', turn: 1, parent: 'as'}, {address: 'ag', turn: 1, parent: 'ak'}];
  const {mod} = rendered({cores, agents, tabs});
  const r = mod.orderedAgents();
  assert.deepEqual([...r.ordered.map(x => x.address)], ['ax', 'as', 'ak', 'ag']);
  assert.deepEqual([...r.folds.folded].sort(), ['g', 'k', 's']);
  // It blocks while the sidebar is hidden: out of the fold at once.
  agents[1].status = 'blocked';
  assert.deepEqual([...mod.orderedAgents().folds.folded], []);
});

test('mark unread on a done agent hidden by a settle, with or without a snooze, brings it back', async () => {
  for (const [labels, writes] of [[{settled: '1:3'}, ['label m settled=']], [{settled: '1:3', snoozed: String(Date.now() + 9e6)}, ['label m snoozed=', 'label m settled=']]]) {
    const {mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'done'}], cores: [{address: 'm', turn: 3, labels}]});
    mod.markUnreadInView(); await tick();
    assert.deepEqual(labelled, writes); assert.deepEqual(notes, ['Marked unread']);
  }
  // A done agent settled at an older turn is done again, and unread already.
  const {mod, labelled, notes} = sidebar({focusedPane: 'pm', agents: [{address: 'm', pane: 'pm', status: 'done'}], cores: [{address: 'm', turn: 4, labels: {settled: '1:3'}}]});
  mod.markUnreadInView(); await tick();
  assert.deepEqual(labelled, []); assert.deepEqual(notes, ["It's unread already"]);
});
