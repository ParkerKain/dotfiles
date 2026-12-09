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
vm.runInNewContext(load('settle.js') + load('waiting.js') + '\nthis.s={waitState,waitingRule,kidStatuses,settledTurn,settleLabel,unreadLabel,snoozePresets,tabSettled,isWaiting,waitingAgents,nextWaiting};', ctx);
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
  assert.equal(tabSettled(['snoozed']), false);
});
