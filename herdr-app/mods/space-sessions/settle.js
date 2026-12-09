// Settle, snooze and mark unread: which agents wait on you. Pure, so node tests run it without Herdr.
//
// Waiting means a top-level agent that is blocked, or finished a turn (done, or idle after you
// looked), and isn't settled, snoozed or working. The marks are terminal labels, so they live in
// herdr-core, survive an app restart and every mod sees them:
//   settled=<ms>:<turn>  handled. Lasts while the turn count is unchanged and nothing in it works or blocks.
//   snoozed=<wake ms>    hidden until then. A block wakes it early.
//   unread=<turn>        an idle agent drawn as waiting again, until you leave it and come back (main.js).
// An empty value clears a mark. Herdr's own herdr.seen=<turn> label is read here, never written.

export const SETTLED = "settled", SNOOZED = "snoozed", UNREAD = "unread";

const busy = s => s === "working" || s === "blocked";
const num = v => (v === undefined || v === null || v === "" ? NaN : Number(v));

// The turn a settled label was written at, or null for no (or a bad) label.
export function settledTurn(labels) {
  const v = labels?.[SETTLED];
  if (typeof v !== "string" || !v.includes(":")) return null;
  const turn = num(v.split(":")[1]);
  return Number.isFinite(turn) ? turn : null;
}

// One agent's state: "blocked", "done", "unread", "idle" (finished and seen) are waiting;
// "settled", "snoozed" and null (working, or never ran a turn) are not.
// `agent` is from agents(), `core` its terminals() entry (labels, turn), `kids` the statuses of
// the sub-agents under it, and `now` the clock in ms.
export function waitState(agent, core, now, kids = []) {
  const labels = core?.labels ?? {};
  const turn = num(core?.turn);
  // A failed turn needs you as a question does. agents() has no word for it, so read the core's.
  const status = core?.status === "error" ? "blocked" : agent?.status;
  // Needing you anywhere in it ends a settle and wakes a snooze.
  if (status === "blocked" || kids.includes("blocked")) return "blocked";
  if (status === "working") return null;
  if (num(labels[SNOOZED]) > now) return "snoozed";
  const settled = settledTurn(labels);
  if (settled !== null && !(turn > settled) && !kids.some(busy)) return SETTLED;
  if (status === "done") return "done";
  if (status !== "idle" || kids.includes("working")) return null;
  // Idle: marked unread for this turn, or finished at least one turn and seen.
  const unread = num(labels[UNREAD]);
  if (Number.isFinite(unread) && !(turn > unread)) return UNREAD;
  return turn >= 1 ? "idle" : null;
}

export const WAITING = new Set(["blocked", "done", UNREAD, "idle"]);
export const isWaiting = state => WAITING.has(state);

// Cmd+; ranks for waiting.js: blocked, then done (not yet seen), then marked unread, then seen.
const WAIT_RANK = { blocked: 0, done: 1, [UNREAD]: 2, idle: 3 };

// The rule waiting.js takes: rank for a waiting agent, null otherwise. `kidsOf(address)` gives
// the statuses of the sub-agents under it.
export function waitingRule(now, kidsOf = () => []) {
  return (agent, core) => WAIT_RANK[waitState(agent, core, now, kidsOf(agent.address))] ?? null;
}

// The live sub-agent statuses under each address, all the way down, from terminals(). A shell
// between (no status) passes on what it started. `seen` stops a loop in the parents.
export function kidStatuses(cores) {
  const kids = new Map();
  for (const c of cores) {
    if (!c.parent || (c.state && c.state !== "live")) continue;
    const list = kids.get(c.parent);
    if (list) list.push(c); else kids.set(c.parent, [c]);
  }
  const under = (address, seen = new Set([address])) => (kids.get(address) ?? []).flatMap(c => {
    if (seen.has(c.address)) return [];
    seen.add(c.address);
    // A sub-agent's done that Herdr's seen label covers has been read.
    // A sub-agent's failed turn needs you as a block does.
    const own = c.status === "error" ? "blocked"
      : c.status === "done" && num(c.labels?.["herdr.seen"]) >= num(c.turn) ? "idle" : c.status;
    return [...(own ? [own] : []), ...under(c.address, seen)];
  });
  return address => under(address);
}

// The label to write for each action, as [key, value]. settle of a settled agent unsettles it.
export function settleLabel(core, now, state) {
  if (state === SETTLED) return [SETTLED, ""];
  return [SETTLED, `${now}:${num(core?.turn) || 0}`];
}
export const unreadLabel = core => [UNREAD, String(num(core?.turn) || 0)];

// Snooze menu times, soonest first, in local time. Ones already past are left out.
export function snoozePresets(now) {
  const d = new Date(now);
  const at = (days, h) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h).getTime();
  return [
    { id: "hour", label: "In 1 hour", at: now + 3600000 },
    { id: "evening", label: "This evening", at: at(0, 18) },
    { id: "tomorrow", label: "Tomorrow 9am", at: at(1, 9) },
  ].filter(p => p.at > now);
}

// A tab folds into its space's Settled group when one of its agents is settled or snoozed and
// none of them works or waits. `states` are its agents' waitState values; `statuses` their
// agents() statuses.
export function tabSettled(states, statuses = []) {
  return states.some(s => s === SETTLED || s === "snoozed") && !states.some(isWaiting) && !statuses.includes("working");
}

// The snoozed label for a preset id at `now`, or null when that time has passed.
export function snoozeLabel(id, now) {
  const preset = snoozePresets(now).find(p => p.id === id);
  return preset ? [SNOOZED, String(preset.at)] : null;
}

// The one dot a row shows for its agents: needing you, then unread news, then work, then a
// finished agent you've seen (drawn as a ring). Settled, snoozed and never-ran agents show none.
// `states` are the agents' waitState values and `statuses` their agents() statuses.
export function dotFor(states, statuses = []) {
  if (states.includes("blocked")) return "blocked";
  if (states.includes("done")) return "done";
  if (states.includes(UNREAD)) return UNREAD;
  if (statuses.includes("working")) return "working";
  if (states.includes("idle")) return "idle";
  return null;
}

// Mark unread ends once you leave the agent and come back to it. `marked` are the addresses with
// a live unread mark, `inView` the agent in view, and `left` the marked ones you've left since
// the mark. Returns the marks to clear now and the new `left`.
export function unreadToClear(marked, inView, left) {
  const clear = [], next = new Set();
  for (const address of marked) {
    if (address !== inView) next.add(address);
    else if (left.has(address)) clear.push(address);
  }
  return { clear, left: next };
}

// What shared("agents.waiting") holds for other mods (a Dock badge, a status line): how many
// agents wait on you, how many of those are blocked, and their addresses in Cmd+; order.
// `waiting` is waitingAgents()'s list and `states` the waitState map.
export function waitingSummary(waiting, states) {
  const agents = waiting.map(a => a.address);
  return { count: agents.length, blocked: agents.filter(x => states.get(x) === "blocked").length, agents };
}
