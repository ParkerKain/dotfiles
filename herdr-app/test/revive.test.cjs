const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../mods/revive/main.js'), 'utf8')
  .replace(/^import [\s\S]*?;\n/gm, '').replace('export default class ', 'globalThis.Mod = class ');

const vault = '/Users/parker/Documents/internal/repos/devclarity-vault';
const SPACES = [
  {id: 'remote/jobs', folder: '/home/parker', machine: '100.121.1.109', active: false},
  {id: 'dotfiles', folder: '/Users/parker/dotfiles', machine: null, active: true},
  {id: 'vault', folder: vault, machine: null, active: false},
];

// Press Enter on one killed terminal and return the tab.new arguments revive sends.
async function restore(row, spaces = SPACES) {
  const ran = [];
  const tasks = [];
  const context = {View: class {}, appHome: () => '/config', spaces: () => spaces,
    exec: async () => ({code: 0, stdout: JSON.stringify({argv: ['claude', '--resume', 'abc'], how: 'claude --resume abc'}), stderr: ''}),
    hc: async () => ({code: 0, stdout: '', stderr: ''}),
    run: (name, args) => { ran.push({name, args}); return null; },
    notify: () => {}, closeOverlay: () => {}, props: () => ({overlay: 'revive'})};
  vm.runInNewContext(source, context);
  const mod = new context.Mod();
  const cx = {notify() {}, spawn(fn) { tasks.push(fn(cx)); }};
  Object.assign(mod, {rows: [row], selected: 0, busy: false, error: '', input: {value: () => ''}});
  mod.restore(cx);
  await Promise.all(tasks);
  assert.equal(mod.error, '');
  return ran.find(r => r.name === 'tab.new').args;
}

const row = (over) => ({address: 't1', kind: 'claude', title: 'Call follow-up', name: '', tab: 'Connect', cwd: vault, ...over});

test('a terminal whose space still exists goes back to it', async () => {
  const args = await restore(row({space: 'dotfiles'}));
  assert.equal(args.space, 'dotfiles');
  assert.deepEqual([...args.argv], ['claude', '--resume', 'abc']);
});

test('a terminal whose space is gone goes to the local space holding its folder, never a remote one', async () => {
  assert.equal((await restore(row({space: 'gone', cwd: `${vault}/notes`}))).space, 'vault');
});

test('a terminal in a folder no space holds goes to the shown local space', async () => {
  assert.equal((await restore(row({space: 'gone', cwd: '/private/tmp/scratchpad'}))).space, 'dotfiles');
});

test('a remote space is never picked, even when it is the only one shown', async () => {
  const spaces = SPACES.map(s => ({...s, active: s.machine !== null}));
  assert.equal((await restore(row({space: 'gone', cwd: '/tmp'}), spaces)).space, 'dotfiles');
});
