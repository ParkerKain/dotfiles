// Spaces sidebar: collapsible space groups with their sessions. A session launched for a
// task gets a second line, "▸ <task title>" in the accent color. The match is ops-tasks':
// the terminal's ops-task=<key> label, else the Play prompt's "Task:" line. Titles come
// from `ops-tasks list --json` (~/go/bin/ops-tasks), read every 5 minutes. Without the CLI
// (Omarchy) or after a failed read the lines stay off. Clicking the line opens the Tasks
// panel and asks it (shared "ops-tasks.reveal") to scroll to that task and flash it.
//
// Showcase demo (props.showcase, from demo-mode): only the spaces picked for Showcase show, minus
// the tabs hidden in them, and Cmd+] / Cmd+[ step through those agents only. Task lines stay off
// (they name real tasks), and right-click menus don't open (their worktree list names branches).
// "Showcase: choose what shows" (space-sessions.demo-pick) turns on pick mode outside Showcase:
// clicking a space or tab shows or hides it, and Esc ends it. Inside Showcase it does nothing.
//
// Cmd+; (space-sessions.next-waiting) goes to the agent that has waited on you longest: blocked
// first, then done, then marked unread, then finished and seen, oldest first, skipping delegated
// children and settled or snoozed agents. The order is in waiting.js, what waits in settle.js.
// Cmd+Shift+S settles the agent in view (settled=<ms>:<turn>), the palette snoozes it
// (snoozed=<wake ms>) or marks it unread (unread=<turn>), settled and snoozed tabs fold into a
// Settled row per space, and the waiting list goes to shared("agents.waiting").
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, spaces, panes, focused, layout, theme, run, hc, exec, home, props, shared, setShared, checking, setAgentOrder, openOverlay, nextCommand, terminals, notify } from "herdr";
import { SAMPLE_SPACES, SAMPLE_AGENTS, summary, ownerTabs, sidebarTabOrder } from "./model.js";
import { find } from "./layout.js";
import { labels } from "./labels.js";
import { AGENTS, beat, glowsOf, newest, pulsing, toClear } from "./glow.js";
import { nextWaiting, waitingAgents, isDelegatedChild } from "./waiting.js";
import { waitingRule, kidStatuses, waitState, settleLabel, dotFor, tabSettled, snoozeLabel, unreadLabel, unreadToClear, waitingSummary, settledTurn, SETTLED, SNOOZED, UNREAD } from "./settle.js";

// Task lines: the same task-to-session match as the ops-tasks panel.
const TASK_LABEL = "ops-task";
const REVEAL = "ops-tasks.reveal";
// The panel motion handshake (my-tabs, glances): "in" lets the Tasks panel slide in.
const MOTION = "panel.motion";
const TASK_EVERY = 5 * 60 * 1000;
// The waiting agents, for other mods (publishWaiting).
const WAITING_KEY = "agents.waiting";
const keyOf = task => `${task.source}:${task.kind}:${task.id}`;
function promptKey(argv, tasks) {
  const prompt = argv?.[argv.length - 1];
  if (typeof prompt !== "string" || !prompt.startsWith("You are helping me work a DevClarity task.")) return null;
  const task = tasks.find(task => prompt.includes(`\nTask: ${task.title}\n`) && (!task.project_name || prompt.includes(`\nProject: ${task.project_name}\n`)));
  return task ? keyOf(task) : null;
}
// Sample tasks for herdr-app check, on the sample spaces' tabs.
const SAMPLE_TASK_TABS = { design: { key: "personal:task:1", title: "Draft the day one recap email for the Acme Level Up cohort" },
  builder: { key: "personal:task:2", title: "Review the sidebar icons pull request" } };

// Showcase picks, shared with demo-mode and my-tabs: { spaces: [ids shown], hidden_tabs: [ids] }.
const PICKS = "demo.showcase";
const showcase = () => Boolean(props()?.showcase);
function picks() {
  const v = shared(PICKS) ?? {};
  return { spaces: new Set(Array.isArray(v.spaces) ? v.spaces : []), hidden: new Set(Array.isArray(v.hidden_tabs) ? v.hidden_tabs : []) };
}

const tint = (color, alpha) => /^#[0-9a-f]{6,8}$/i.test(color ?? "") ? color.slice(0,7) + alpha : "#00000000";

export default class SpaceSessions extends View {
  init(_props, cx) {
    this.sample = checking();
    // keys.json: space-sessions.hints labels every tab (or collapsed space) with a letter; typing it jumps there.
    this.handle = cx.focus_handle();
    this.hinting = false; this.typed = ""; this.hintMap = [];
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "hints") this.startHints();
        if (command === "focus") this.handle.focus();
        if (command === "next-agent") this.stepAgent(1);
        if (command === "prev-agent") this.stepAgent(-1);
        if (command === "next-waiting") this.nextWaitingAgent();
        if (command === "settle") this.settleInView();
        if (command?.startsWith("snooze-")) this.snoozeInView(command.slice("snooze-".length));
        if (command === "mark-unread") this.markUnreadInView();
        if (command === "demo-pick") this.togglePicking();
        cx.notify();
      }
    });
    try {
      const saved = JSON.parse(localStorage.getItem("collapsed-spaces") ?? "[]");
      this.collapsed = new Set(Array.isArray(saved) ? saved.filter(id => typeof id === "string") : []);
    } catch { this.collapsed = new Set(); }
    try {
      const saved = JSON.parse(localStorage.getItem("collapsed-machines") ?? "[]");
      this.collapsedMachines = new Set(Array.isArray(saved) ? saved.filter(id => typeof id === "string") : []);
    } catch { this.collapsedMachines = new Set(); }
    // A remote machine's name is its address; `hc machine ls` knows its host name (omarchy).
    this.hosts = {};
    // Task titles by key, from ops-tasks. Failures keep the last good read; none at all shows no lines.
    this.tasks = [];
    this.picking = false;
    // Unread marks you've left since they were set (settle.js unreadToClear), and ones being cleared.
    this.leftUnread = new Set(); this.clearingUnread = new Set();
    // Spaces whose Settled group is open. Closed by default, and not kept across restarts.
    this.openSettled = new Set();
    // The guard also runs on a timer, since a hidden sidebar (Cmd+B) isn't rendered.
    if (!this.sample && showcase()) cx.timer.every(400, () => this.guardShowcase());
    // A snooze ends on the clock, with no event, so redraw once a minute to bring it back. A
    // hidden sidebar (Cmd+B) isn't rendered, so unread marks and agents.waiting also update here.
    if (!this.sample) cx.timer.every(60 * 1000, cx => cx.notify());
    if (!this.sample) cx.timer.every(1000, () => this.tickWaiting());
    // A new agent glow pulses for a moment: redraw while one is pulsing.
    if (!this.sample) cx.timer.every(200, cx => { if (pulsing(glowsOf(shared(AGENTS)))) cx.notify(); });
    if (!this.sample && !showcase()) {
      this.loadTasks(cx);
      cx.timer.every(TASK_EVERY, cx => this.loadTasks(cx));
    }
    if (!this.sample) cx.spawn(async cx => {
      try {
        const out = await hc(["machine", "ls", "--json"]);
        for (const m of JSON.parse(out.stdout).machines ?? []) if (m.name && m.host) this.hosts[m.name] = m.host;
        cx.notify();
      } catch {}
    });
  }
  loadTasks(cx) {
    cx.spawn(async cx => {
      try {
        const result = await exec(`${home()}/go/bin/ops-tasks`, ["list", "--json"]);
        const value = JSON.parse(result.stdout);
        if (result.code !== 0 || !value.ok) return;
        this.tasks = value.data?.tasks ?? [];
        cx.notify();
      } catch {}
    });
  }

  // The task a tab's agents were launched for: the first agent whose terminal matches one.
  taskOfTab(tab, tabAgents, cores) {
    if (this.sample) return SAMPLE_TASK_TABS[tab.id] ?? null;
    if (showcase() || !this.tasks.length) return null;
    for (const agent of tabAgents) {
      const core = cores.get(agent.address);
      if (!core || (core.state && core.state !== "live")) continue;
      const key = core.labels?.[TASK_LABEL] || promptKey(core.argv, this.tasks);
      const task = key && this.tasks.find(task => keyOf(task) === key);
      if (task) return { key, title: task.title };
    }
    return null;
  }

  // Open the Tasks panel and ask ops-tasks to scroll to the task and flash it.
  revealTask(key) {
    if (this.sample) return;
    const root = layout(), body = find(root, "panel-body"), panel = find(root, "panel");
    if (!body?.children?.some(child => child.id === "ops-tasks")) return;
    const opening = !panel || panel.hidden || body.active !== "ops-tasks";
    run("layout.select", { stack: "panel-body", child: "ops-tasks" });
    if (panel) run("layout.show", { id: "panel" });
    if (opening) setShared(MOTION, { id: "ops-tasks", phase: "in", at: Date.now() });
    setShared(REVEAL, { key, at: Date.now() });
  }

  machineKey(space) { return space.machine ?? ""; }
  machineLabel(key) { return key ? (this.hosts[key] ?? key) : "This machine"; }
  toggleMachine(key, cx) {
    if (this.collapsedMachines.has(key)) this.collapsedMachines.delete(key);
    else this.collapsedMachines.add(key);
    try { localStorage.setItem("collapsed-machines", JSON.stringify([...this.collapsedMachines])); } catch {}
    cx.notify();
  }
  // In Showcase, only what's picked: spaces in the allowlist, minus hidden tabs (and their agents).
  allSpaces() {
    if (this.sample) return SAMPLE_SPACES;
    if (!showcase()) return spaces();
    const p = picks();
    return spaces().filter(s => p.spaces.has(s.id)).map(s => ({ ...s, tabs: (s.tabs ?? []).filter(t => !p.hidden.has(t.id)) }));
  }
  allAgents() {
    if (this.sample) return SAMPLE_AGENTS;
    if (!showcase()) return agents();
    const p = picks();
    return agents().filter(a => p.spaces.has(a.space) && !p.hidden.has(a.tab));
  }

  togglePicking() {
    if (showcase()) return;
    this.picking = !this.picking;
    if (this.picking) {
      if (this.hinting) this.endHints(false);
      const sidebar = find(layout(), "sidebar");
      if (sidebar?.hidden) run("layout.show", { id: "sidebar" });
      this.returnPane = focused()?.pane ?? null;
      this.handle.focus();
    } else if (this.returnPane) run("pane.focus", { pane: this.returnPane });
  }
  // A space shows when it's in the allowlist; a tab hides when it's in hidden_tabs.
  pick(kind, id) {
    const v = shared(PICKS) ?? {};
    const shown = new Set(Array.isArray(v.spaces) ? v.spaces : []), hidden = new Set(Array.isArray(v.hidden_tabs) ? v.hidden_tabs : []);
    const set = kind === "space" ? shown : hidden;
    if (set.has(id)) set.delete(id); else set.add(id);
    setShared(PICKS, { spaces: [...shown], hidden_tabs: [...hidden] });
  }
  act(name,args) { if(!this.sample)run(name,args); }

  // Agents in the order the sidebar shows them: spaces by machine, tabs depth-first with owned tabs
  // under their owner, panes in model order within a tab.
  orderedAgents() {
    const allAgents = this.allAgents();
    const keys = [...new Set(this.allSpaces().map(s => this.machineKey(s)))].sort((a, b) => (a ? 1 : 0) - (b ? 1 : 0));
    const all = keys.flatMap(k => this.allSpaces().filter(s => this.machineKey(s) === k));
    const cores = this.sample ? [] : terminals();
    const ownersOf = new Map(all.map(space => [space.id, ownerTabs(space.tabs ?? [], allAgents, cores)]));
    const states = this.statesFor(allAgents, cores);
    // Settled tabs, with the tabs they own, go last in their space, as the sidebar draws them.
    const folds = this.foldsFor(all, ownersOf, allAgents, states);
    const tabOrder = all.flatMap(space => {
      const order = sidebarTabOrder(space.tabs ?? [], ownersOf.get(space.id));
      return [...order.filter(id => !folds.under.has(id)), ...order.filter(id => folds.under.has(id))];
    });
    const rank = id => { const i = tabOrder.indexOf(id); return i < 0 ? tabOrder.length : i; };
    const ordered = allAgents.map((a, i) => [a, i]).sort((x, y) => rank(x[0].tab) - rank(y[0].tab) || x[1] - y[1]).map(([a]) => a);
    return {all, ownersOf, ordered, states, folds, cores};
  }

  // Waiting states for the agents shown. Sample agents have no terminals, so they keep Herdr's
  // own blocked and done for their dots.
  statesFor(allAgents, list) {
    if (this.sample) return new Map(allAgents.map(a => [a.address, ["blocked", "done"].includes(a.status) ? a.status : null]));
    return this.waitStates(allAgents, list);
  }

  // Top-level tabs whose agents are all settled or snoozed (settled), every tab under one of them,
  // however deep (under), and the ones of those whose space's Settled group is closed (folded).
  // Pick mode folds nothing, so every tab can be shown or hidden.
  foldsFor(all, ownersOf, allAgents, states) {
    const settled = new Set(this.picking ? [] : all.flatMap(space => (space.tabs ?? []).filter(tab => {
      if (ownersOf.get(space.id)?.has(tab.id)) return false;
      const own = allAgents.filter(a => a.tab === tab.id);
      return tabSettled(own.map(a => states.get(a.address)), own.map(a => a.status));
    }).map(tab => tab.id)));
    const under = new Set(), folded = new Set();
    for (const space of all) {
      const owners = ownersOf.get(space.id);
      for (const tab of space.tabs ?? []) {
        let root = tab.id;
        for (let n = 0; n < 8 && owners?.has(root); n++) root = owners.get(root);
        if (!settled.has(root)) continue;
        under.add(tab.id);
        if (!this.openSettled.has(space.id)) folded.add(tab.id);
      }
    }
    return { settled, under, folded };
  }

  // keys.json: Cmd+] and Cmd+[ step through agents in sidebar order. The built-in agent.next folds a
  // delegated child into its parent when it works out the current agent, so it stalls on the child.
  stepAgent(dir) {
    // Agents folded away in a closed Settled group have no row to land on, so they're skipped.
    const { ordered: all, folds } = this.orderedAgents();
    const folded = folds?.folded ?? new Set();
    const ordered = all.filter(a => !folded.has(a.tab) || a.pane === focused()?.pane);
    if (!ordered.length) return;
    const pane = focused()?.pane;
    let at = ordered.findIndex(a => a.pane === pane);
    if (at < 0) {
      const space = this.allSpaces().find(s => s.active);
      const tab = space?.tabs?.find(t => t.active);
      at = ordered.findIndex(a => a.tab === tab?.id);
    }
    const next = ordered[at < 0 ? (dir > 0 ? 0 : ordered.length - 1) : (at + dir + ordered.length) % ordered.length];
    this.act("tab.select", { id: next.tab });
    if (next.pane) this.act("pane.focus", { pane: next.pane });
  }

  // keys.json: Cmd+; goes to the waiting agent next in line (waiting.js). In Showcase allAgents()
  // holds only shown agents, so it never reaches a hidden one. With none, it says so and stays.
  // this.waitMark is where the last press went, so a done agent that turned idle once looked at
  // doesn't send the next press back to the first. Present (the Demo layout) never jumps.
  nextWaitingAgent() {
    if (!this.sample && shared("layout") === "Demo") return;
    const ordered = this.orderedAgents().ordered;
    const list = this.sample ? [] : terminals();
    const cores = new Map(list.map(c => [c.address, c]));
    const pane = focused()?.pane;
    const current = ordered.find(a => a.pane === pane)?.address ?? null;
    const rule = waitingRule(Date.now(), kidStatuses(list));
    const { agent, reason, mark } = nextWaiting(ordered, cores, current, rule, this.waitMark);
    this.waitMark = mark;
    if (!agent) { this.say(reason === "none" ? "Nothing waiting" : "Nothing else waiting"); return; }
    this.act("tab.select", { id: agent.tab });
    if (agent.pane) this.act("pane.focus", { pane: agent.pane });
  }
  say(title) { if (!this.sample) notify({ title, level: "info", timeout: 2000 }); }

  // Waiting states for every agent, read once per render or command: address -> settle.js state.
  waitStates(agents, list) {
    const now = Date.now(), cores = new Map(list.map(c => [c.address, c])), kidsOf = kidStatuses(list);
    // A delegated child's owner relays what it needs, and settle acts on the owner, so a seen
    // child draws no ring that settle couldn't clear. Its blocked and done still show.
    return new Map(agents.map(a => {
      const core = cores.get(a.address), state = waitState(a, core, now, kidsOf(a.address));
      return [a.address, state === "idle" && isDelegatedChild(core) ? null : state];
    }));
  }
  // The agent in view: the focused pane's, or for a delegated child in view, its top-level parent.
  agentInView(list) {
    const pane = focused()?.pane, all = this.allAgents();
    let agent = all.find(a => a.pane === pane);
    const core = agent && list.find(c => c.address === agent.address);
    if (core && isDelegatedChild(core) && core.parent) agent = all.find(a => a.address === core.parent) ?? agent;
    return agent ?? null;
  }
  // Write one label on an agent's terminal. An empty value clears it. Says so when it fails.
  async writeLabel(address, key, value) {
    if (this.sample) return false;
    const r = await hc(["label", address, `${key}=${value}`]).catch(e => ({ code: 1, stderr: String(e) }));
    if (r?.code === 0 || r?.code === undefined) return true;
    notify({ title: "Couldn't update the agent", body: String(r.stderr ?? "").trim(), level: "error" });
    return false;
  }

  // Cmd+Shift+S: settle the agent in view (it leaves the waiting set until new work), or unsettle
  // a settled one. A working agent can't be settled: it will finish and say so.
  settleInView() {
    if (this.sample) return;
    const list = terminals(), agent = this.agentInView(list);
    if (!agent) { this.say("No agent in view"); return; }
    this.settle(agent, list);
  }
  // Palette "Snooze agent: ...": hide the agent in view until a preset time (settle.js), or
  // "wake" to clear a snooze. A blocked agent needs you now, so it can't be snoozed.
  snoozeInView(id) {
    if (this.sample) return;
    const list = terminals(), agent = this.agentInView(list);
    if (!agent) { this.say("No agent in view"); return; }
    if (id === "wake") {
      this.writeLabel(agent.address, SNOOZED, "").then(ok => { if (ok) this.say("Woken"); });
      return;
    }
    if (this.waitStates([agent], list).get(agent.address) === "blocked") { this.say("It needs you now"); return; }
    const label = snoozeLabel(id, Date.now());
    if (!label) { this.say("That time has passed"); return; }
    this.writeLabel(agent.address, ...label).then(ok => { if (ok) this.say("Snoozed"); });
  }
  // Palette "Mark agent unread": draw the idle agent in view as waiting again, until you leave it
  // and come back. On a marked agent it clears the mark. A done agent is unread already.
  markUnreadInView() {
    if (this.sample) return;
    const list = terminals(), agent = this.agentInView(list);
    if (!agent) { this.say("No agent in view"); return; }
    const state = this.waitStates([agent], list).get(agent.address);
    if (state === UNREAD) { this.writeLabel(agent.address, UNREAD, "").then(ok => { if (ok) this.say("Marked read"); }); return; }
    if (agent.status === "working" || state === "blocked") { this.say(agent.status === "working" ? "Still working" : "It needs you now"); return; }
    const core = list.find(c => c.address === agent.address);
    // A done agent is unread already, so only a snooze or settle hiding it needs clearing.
    if (agent.status !== "idle") {
      const hide = [...(state === "snoozed" ? [SNOOZED] : []), ...(settledTurn(core?.labels) !== null && state !== "done" ? [SETTLED] : [])];
      if (!hide.length) { this.say("It's unread already"); return; }
      Promise.all(hide.map(key => this.writeLabel(agent.address, key, ""))).then(([ok]) => { if (ok) this.say("Marked unread"); });
      return;
    }
    this.leftUnread.delete(agent.address);
    // Unsettle and wake it too, since either mark hides an unread one. A snoozed agent can be
    // settled underneath, so check the settled label itself, not the state.
    const writes = [this.writeLabel(agent.address, ...unreadLabel(core))];
    if (settledTurn(core?.labels) !== null) writes.push(this.writeLabel(agent.address, SETTLED, ""));
    if (state === "snoozed") writes.push(this.writeLabel(agent.address, SNOOZED, ""));
    Promise.all(writes).then(([ok]) => { if (ok) this.say("Marked unread"); });
  }
  // Clears the unread marks you came back to. Runs each render, since focus changes redraw.
  trackUnread(states, list) {
    if (this.sample) return;
    const marked = [...states].filter(([, s]) => s === UNREAD).map(([address]) => address);
    const inView = this.agentInView(list)?.address ?? null;
    const { clear, left } = unreadToClear(marked, inView, this.leftUnread);
    this.leftUnread = left;
    for (const address of clear) {
      if (this.clearingUnread.has(address)) continue;
      this.clearingUnread.add(address);
      this.writeLabel(address, UNREAD, "").finally(() => this.clearingUnread.delete(address));
    }
  }
  // Agent glows (glow.js) still showing. Drops the one you're looking at and any whose agent is gone.
  trackGlows(allAgents, list) {
    // A Herdr check draws the sample sidebar with sampleGlows (tests set it) in place of shared state.
    const glows = glowsOf(this.sample ? this.sampleGlows : shared(AGENTS));
    if (this.sample || !Object.keys(glows).length) return glows;
    const clear = toClear(glows, this.agentInView(list)?.address ?? null, new Set(allAgents.map(a => a.address)));
    if (!clear.length) return glows;
    const left = { ...glows };
    for (const a of clear) delete left[a];
    setShared(AGENTS, left);
    return left;
  }

  // A glow behind a row: a wash of the color that beats while new, then holds, and a bar on the left.
  glowOn(el, t, key, glow, blocked) {
    if (!glow) return el;
    const color = blocked ? t.blocked : t.done, b = beat(glow.at);
    return el.relative()
      .child(div().id(`glow-${key}`).absolute().inset_0().bg(tint(color, "66"))
        .opacity(b === null ? 0.5 : b ? 1 : 0.15).transition("opacity", { duration: 360, easing: "ease-in-out" }))
      .child(div().absolute().left(0).top(0).bottom(0).w(3).bg(color));
  }

  // shared("agents.waiting") for other mods: { count, blocked, agents }. Written only when it
  // changes. Showcase sees only shown agents, and the sample isn't real, so neither writes it.
  publishWaiting(ordered, cores, states, list) {
    if (this.sample || showcase()) return;
    const summary = waitingSummary(waitingAgents(ordered, cores, waitingRule(Date.now(), kidStatuses(list))), states);
    const text = JSON.stringify(summary);
    if (text === this.publishedWaiting) return;
    this.publishedWaiting = text;
    setShared(WAITING_KEY, summary);
  }
  // The render's waiting work, for when the sidebar is hidden. Both steps skip repeat writes.
  tickWaiting() {
    const { ordered, states, cores: list } = this.orderedAgents();
    this.trackUnread(states, list);
    this.publishWaiting(ordered, new Map(list.map(c => [c.address, c])), states, list);
  }
  settle(agent, list = terminals()) {
    const state = this.waitStates([agent], list).get(agent.address);
    if (agent.status === "working") { this.say("Still working"); return; }
    if (state === "blocked") { this.say("It needs you now"); return; }
    const core = list.find(c => c.address === agent.address);
    const [key, value] = settleLabel(core, Date.now(), state);
    // Settling a snoozed agent wakes it into Settled, so the key can unsettle it next time.
    const writes = [this.writeLabel(agent.address, key, value)];
    if (state === "snoozed") writes.push(this.writeLabel(agent.address, SNOOZED, ""));
    Promise.all(writes).then(([ok]) => { if (ok) this.say(state === SETTLED ? "Unsettled" : "Settled"); });
  }

  startHints() {
    if (this.hinting) { this.endHints(); return; }
    const sidebar = find(layout(), "sidebar");
    if (sidebar?.hidden) run("layout.show", { id: "sidebar" });
    this.returnPane = focused()?.pane ?? null;
    this.hinting = true; this.typed = "";
    this.handle.focus();
  }

  endHints(restore = true) {
    this.hinting = false; this.typed = "";
    if (restore && this.returnPane) run("pane.focus", { pane: this.returnPane });
  }

  // Jump to a tab and put the keyboard in its focused pane.
  jump(target) {
    this.endHints(false);
    if (target.kind === "space") { this.act("space.select", { id: target.id }); return; }
    this.act("tab.select", { id: target.id });
    const own = panes().filter(p => p.tab === target.id);
    const pane = own.find(p => p.focused) ?? own[0];
    if (pane) this.act("pane.focus", { pane: pane.pane });
  }

  hintKey(key) {
    if (key === "escape") { this.endHints(); return; }
    if (key === "backspace") { this.typed = this.typed.slice(0, -1); return; }
    if (!/^[a-z]$/.test(key)) return;
    const typed = this.typed + key, matches = this.hintMap.filter(([label]) => label.startsWith(typed));
    if (!matches.length) return;
    const exact = matches.find(([label]) => label === typed);
    if (exact) this.jump(exact[1]); else this.typed = typed;
  }

  badge(t, label) {
    const live = label.startsWith(this.typed);
    return div().flex_none().px(4).rounded(3).text_size(11).font_semibold()
      .bg(live ? t.accent : t.border).text_color(live ? t.background : t.dim).child(label);
  }

  toggleSpace(id, cx) {
    if (this.collapsed.has(id)) this.collapsed.delete(id);
    else this.collapsed.add(id);
    try { localStorage.setItem("collapsed-spaces", JSON.stringify([...this.collapsed])); } catch {}
    cx.notify();
  }

  // A status dot: filled for blocked, done (and marked unread) and working, a ring for a
  // finished agent you've seen. null draws nothing.
  dot(t, kind) {
    if (!kind) return null;
    if (kind === "idle") return div().size(5).rounded(3).flex_none().border_1().border_color(t.done);
    return div().size(5).rounded(3).flex_none().bg(t[kind === "unread" ? "done" : kind]);
  }

  renderAgentRow(t, agent, space, tab, state) {
    const program = agent.program;
    const selected = space.active && tab.active && agent.focused;
    const label = agent.pane_name || agent.title || program?.name || agent.address;
    return h_flex().id(`agent-${agent.address}`).gap(6).items_center().px(8).py(3)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .on_click(() => { this.act("tab.select", {id:tab.id}); this.act("pane.focus", {pane:agent.pane}); })
      .bg(selected ? t.selected : "#00000000")
      .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(11).text_color(t.dim) : image(program.icon).size(11)))
      .when(!program?.icon, el => el.child(div().w(11).flex_none().text_size(10).text_color(t.dim).child("›_")))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(selected ? t.foreground : t.dim).child(label))
      .when(Boolean(dotFor([state], [agent.status])), el => el.child(this.dot(t, dotFor([state], [agent.status]))));
  }

  // In Showcase the screen may only show a picked space and an unhidden tab. Closing a tab, picking
  // in pick mode or a layout switch from elsewhere can leave a hidden one showing; this moves to the
  // first shown tab (the same rule demo-mode lands by). Throttled so a slow switch isn't repeated.
  guardShowcase() {
    if (this.sample || !showcase()) return;
    const all = spaces(), p = picks();
    const active = all.find(s => s.active), tab = active?.tabs?.find(x => x.active);
    if (active && p.spaces.has(active.id) && tab && !p.hidden.has(tab.id)) return;
    if (Date.now() - (this.guardedAt ?? 0) < 500) return;
    this.guardedAt = Date.now();
    // demo-mode's landing rule: stay in the active space when it has a shown tab.
    const hasShown = s => p.spaces.has(s.id) && (s.tabs ?? []).some(x => !p.hidden.has(x.id));
    const target = active && hasShown(active) ? active : all.find(hasShown);
    if (!target) {
      // The last shown tab closed and a hidden one took its place: open a new tab, which shows by
      // default, in a picked space. The throttle above keeps this to one tab.
      const home = active && p.spaces.has(active.id) ? active : all.find(s => p.spaces.has(s.id));
      if (!home) return;
      if (home !== active) run("space.select", { id: home.id });
      run("tab.new", { space: home.id });
      return;
    }
    const shownTabs = target.tabs.filter(x => !p.hidden.has(x.id));
    const next = shownTabs.find(x => x.active) ?? shownTabs[0];
    if (target !== active) run("space.select", { id: target.id });
    run("tab.select", { id: next.id });
  }

  renderSpaces(t) {
    this.guardShowcase();
    const allAgents = this.allAgents();
    const keys = [...new Set(this.allSpaces().map(s => this.machineKey(s)))].sort((a, b) => (a ? 1 : 0) - (b ? 1 : 0));
    const multi = keys.length > 1;
    const {all, ownersOf, ordered, states, folds, cores: list} = this.orderedAgents();
    const cores = new Map(list.map(c => [c.address, c]));
    this.trackUnread(states, list);
    this.publishWaiting(ordered, cores, states, list);
    const glows = this.trackGlows(allAgents, list);
    const shown = all.filter(s => !multi || !this.collapsedMachines.has(this.machineKey(s)));
    const grouped = true;
    // agent.select and other built-in navigation use the sidebar order too.
    if (!this.sample) setAgentOrder(ordered.map(a => a.address));
    if (this.hinting) {
      if (this.handle.is_focused()) this.hadFocus = true;
      else if (this.hadFocus) this.endHints(false);
    } else this.hadFocus = false;
    // Settled tabs fold into their space's Settled group (foldsFor). Hint letters follow the
    // screen: folded tabs get none, and an open group's tabs come last.
    const settledTabs = folds.settled;
    const targets = shown.flatMap(space => this.collapsed.has(space.id) ? [{kind:"space", id:space.id}]
      : (space.tabs ?? []).filter(tab => !folds.folded.has(tab.id))
        .sort((x, y) => folds.under.has(x.id) - folds.under.has(y.id)).map(tab => ({kind:"tab", id:tab.id})));
    const names = labels(targets.length);
    this.hintMap = targets.map((target, i) => [names[i], target]);
    const labelFor = (kind, id) => this.hinting ? this.hintMap.find(([, x]) => x.kind === kind && x.id === id)?.[0] : null;
    const p = this.picking ? picks() : null;
    const pickPill = on => div().flex_none().px(5).py(1).rounded(4).text_size(10).font_semibold()
      .border_1().border_color(on ? t.accent : t.border).text_color(on ? t.accent : t.dim).child(on ? "SHOWN" : "HIDDEN");
    const cardFor = space => {
      const expanded = !this.collapsed.has(space.id);
      const spaceShown = !p || p.spaces.has(space.id);
      const details = summary(space, allAgents);
      const count = space.tabs?.length ?? 0;
      const busy = details.counts.blocked ? `${details.counts.blocked} needs you`
        : details.counts.working ? `${details.counts.working} working` : "";
      const spaceAgents = allAgents.filter(a => a.space === space.id || (space.tabs ?? []).some(x => x.id === a.tab));
      const spaceGlow = expanded ? null : newest(glows, spaceAgents.map(a => a.address));
      const heading = h_flex().id(`pick-${space.id}`).gap(5).items_center().px(5).py(4).rounded(5)
        .when(Boolean(spaceGlow), el => this.glowOn(el, t, `space-${space.id}`, spaceGlow, spaceAgents.some(a => a.status === "blocked")))
        .cursor_pointer().on_click((_e, cx) => { if (p) { this.pick("space", space.id); cx.notify(); } else this.act("space.select", {id:space.id}); })
        .on_mouse_down("right", (_e,cx) => {cx.stop_propagation();if(!this.sample&&!showcase())openOverlay({mod:"menu",kind:"popup",width:200,height:260,props:{tab:"space",target:{id:space.id}}});})
        .child(div().id(`fold-${space.id}`).w(16).h(18).flex_none().flex().items_center().justify_center().rounded(4)
          .text_size(12).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(`${expanded ? "Collapse" : "Expand"} ${space.name}`)
          .accessibility_label(`${expanded ? "Collapse" : "Expand"} ${space.name}`)
          .on_mouse_down("left", (_e,cx) => cx.stop_propagation())
          .on_click((_e,cx) => {cx.stop_propagation();this.toggleSpace(space.id,cx);})
          .child(expanded ? "▾" : "▸"))
        .when(Boolean(labelFor("space", space.id)), el => el.child(this.badge(t, labelFor("space", space.id))))
        .child(div().flex_1().min_w(0).truncate().text_size(11.8).font_semibold()
          .text_color(space.active ? t.foreground : t.muted).child(space.name))
        .when(Boolean(busy) && !p, el => el.child(div().text_size(10).text_color(details.counts.blocked ? t.blocked : t.dim).child(busy)))
        .when(Boolean(p), el => el.child(pickPill(spaceShown)))
        .when(!p, el => el.child(div().px(5).py(1).rounded(4).text_size(10).text_color(t.dim).child(String(count))));
      const owners = ownersOf.get(space.id);
      const childTabs = id => (space.tabs ?? []).filter(x => owners.get(x.id) === id);
      const allTop = (space.tabs ?? []).filter(x => !owners.has(x.id));
      const topTabs = allTop.filter(x => !settledTabs.has(x.id));
      const settledTop = allTop.filter(x => settledTabs.has(x.id));
      const renderTab = (tab, index, depth) => {
        const selected = space.active && tab.active;
        const tabAgents = allAgents.filter(a => a.tab === tab.id);
        const program = tabAgents[0]?.program;
        const task = this.taskOfTab(tab, tabAgents, cores);
        const tabShown = !p || (spaceShown && !p.hidden.has(tab.id));
        const tabDot = tabAgents.length ? dotFor(tabAgents.map(a => states.get(a.address)), tabAgents.map(a => a.status)) : null;
        const line = h_flex().gap(7).items_center()
          .when(Boolean(labelFor("tab", tab.id)), el => el.child(this.badge(t, labelFor("tab", tab.id))))
          .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(13).text_color(t.muted) : image(program.icon).size(13)))
          .when(!program?.icon, el => el.child(div().w(13).flex_none().text_size(11).text_color(t.dim).child("›_")))
          .child(div().flex_1().min_w(0).truncate().text_color(selected ? t.foreground : t.muted).child(tab.name))
          .when(Boolean(tabDot), el => el.child(this.dot(t, tabDot)))
          .when(Boolean(p) && spaceShown, el => el.child(pickPill(tabShown)));
        // The task line sits under the name, past the icon, and opens the task in the Tasks panel.
        const taskLine = task && h_flex().id(`task-${tab.id}`).ml(20).min_w(0).rounded(3).cursor_pointer()
          .tooltip(`Show in Tasks: ${task.title}`)
          .hover(s => s.text_color(t.foreground))
          .text_size(11).text_color(t.accent)
          .on_mouse_down("left", (_e,cx) => cx.stop_propagation())
          .on_click((_e,cx) => {cx.stop_propagation();this.revealTask(task.key);})
          .child(div().flex_1().min_w(0).truncate().child(`▸ ${task.title}`));
        const glow = newest(glows, tabAgents.map(a => a.address));
        const row = v_flex().id(`session-${tab.id}`).gap(1).px(8).py(4).rounded(0)
          .cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { if (p) { if (spaceShown) { this.pick("tab", tab.id); cx.notify(); } } else this.act("tab.select", {id:tab.id}); })
          .opacity(tabShown ? 1 : 0.45)
          .on_mouse_down("right", (_e,cx) => {cx.stop_propagation();if(!this.sample&&!showcase())openOverlay({mod:"menu",kind:"popup",width:200,props:{tab:"tab",target:{id:tab.id,space:space.id}}});})
          .bg(selected ? t.selected : "#00000000")
          .when(Boolean(glow), el => this.glowOn(el, t, tab.id, glow, tabAgents.some(a => a.status === "blocked")))
          .child(line)
          .when(Boolean(taskLine), el => el.child(taskLine));
        const paneRows = tabAgents.length > 1 ? tabAgents.map(agent => this.renderAgentRow(t, agent, space, tab, states.get(agent.address))) : [];
        return v_flex().id(`row-${tab.id}`).child(row)
          .when(paneRows.length > 0, el => el.child(v_flex().id(`panes-${tab.id}`).pl(20).pb(2).children(paneRows)))
          .when(childTabs(tab.id).length > 0 && depth < 4, el => el.child(v_flex().id(`owned-${tab.id}`).pl(14).children(
            childTabs(tab.id).map((child, i) => renderTab(child, i, depth + 1)))))
          .when(depth === 0 && index < topTabs.length - 1 && !selected, el => el.child(div().h(1).ml(28).mr(8).bg(tint(t.foreground,"1b"))));
      };
      const sessions = topTabs.map((tab, index) => renderTab(tab, index, 0));
      // The Settled group: one quiet row at the bottom of the space, open on click.
      if (settledTop.length) {
        const open = this.openSettled.has(space.id);
        sessions.push(h_flex().id(`settled-${space.id}`).gap(5).items_center().px(8).py(3).cursor_pointer()
          .text_size(10.5).text_color(t.dim).hover(s => s.text_color(t.foreground))
          .tooltip(`${open ? "Hide" : "Show"} settled sessions`)
          .on_click((_e, cx) => { if (open) this.openSettled.delete(space.id); else this.openSettled.add(space.id); cx.notify(); })
          .child(div().w(10).flex_none().child(open ? "▾" : "▸"))
          .child(div().flex_1().min_w(0).truncate().child(`Settled · ${settledTop.length}`)));
        if (open) sessions.push(v_flex().id(`settled-tabs-${space.id}`).opacity(0.6).children(settledTop.map((tab, index) => renderTab(tab, index + topTabs.length, 1))));
      }
      return v_flex().id(`space-${space.id}`).gap(0).mx(7).my(3).px(4).py(3).rounded(8).opacity(spaceShown ? 1 : 0.55)
        .border_1().border_color(space.active ? t.input : t.border).bg(tint(t.surface,"20"))
        .child(heading)
        .when(grouped && expanded, el => el.child(v_flex().id(`sessions-${space.id}`).pl(14).pr(2).gap(2).children(sessions)));
    };
    const cards = !multi ? all.map(cardFor) : keys.flatMap(key => {
      const own = all.filter(s => this.machineKey(s) === key);
      const open = !this.collapsedMachines.has(key);
      const counts = own.map(s => summary(s, allAgents).counts);
      const blocked = counts.reduce((n, c) => n + c.blocked, 0), working = counts.reduce((n, c) => n + c.working, 0);
      const busy = blocked ? `${blocked} needs you` : working ? `${working} working` : "";
      const label = this.machineLabel(key);
      const header = h_flex().id(`machine-${key || "local"}`).gap(5).items_center().px(12).pt(6).pb(2)
        .cursor_pointer().text_color(t.dim).hover(s => s.text_color(t.foreground))
        .tooltip(`${open ? "Collapse" : "Expand"} ${label}`)
        .accessibility_label(`${open ? "Collapse" : "Expand"} ${label}`)
        .on_click((_e, cx) => this.toggleMachine(key, cx))
        .child(div().w(10).flex_none().text_size(10).child(open ? "▾" : "▸"))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().child(label.toUpperCase()))
        .when(!open && Boolean(busy), el => el.child(div().text_size(10).text_color(blocked ? t.blocked : t.dim).child(busy)))
        .child(div().text_size(10).child(String(own.length)));
      return [header, ...(open ? own.map(cardFor) : [])];
    });
    return v_flex().id("space-sessions").track_focus(this.handle).size_full().min_h(0).text_size(12.5).bg(t.chrome)
      .on_key_down((e, cx) => {
        if (this.picking && e.key === "escape") this.togglePicking();
        else if (this.hinting) this.hintKey(e.key);
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .child(h_flex().items_center().justify_between().px(12).py(7).text_color(this.picking ? t.accent : t.muted)
        .child(this.picking ? "Choose what Showcase shows · Esc" : this.hinting ? `Jump to a tab${this.typed ? ` · ${this.typed}` : ""} · Esc` : "Spaces")
        .child(div().text_size(10).child(String(all.length))))
      .child(v_flex().id("context-list").min_h(0).overflow_y_scrollbar()
        .when(grouped, el => el.flex_1()).children(cards))
      .when(!all.length, el => el.child(div().p(12).text_color(t.muted).child(showcase()
        ? "No spaces picked for Showcase. Leave demo mode and run \"Showcase: choose what shows\" from the palette."
        : "Open a space to start a work context.")));
  }

  render() { return this.renderSpaces(theme()); }
}
