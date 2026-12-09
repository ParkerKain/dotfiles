// Which agent "Next waiting agent" (Cmd+;) goes to. Pure, so node tests run it without Herdr.
//
// Waiting means blocked or done. Blocked agents come first, then done ones, each with the oldest
// `since` first (the agent that has waited longest), and sidebar order breaks ties. An agent whose
// `since` is unknown (null, from an older remote core) goes after the known ones of its kind.
// Delegated children are skipped: a terminal with a Core parent or the herdr-delegate=1 label,
// since their owner relays what they need.
//
// The settle work can pass its own rule later: rule(agent, core) returns a rank (lower goes
// first) for a waiting agent, or null for one that isn't waiting (settled, snoozed, working).

const RANK = { blocked: 0, done: 1 };
export const blockedThenDone = agent => RANK[agent.status] ?? null;

export function isDelegatedChild(core) {
  return Boolean(core?.parent) || core?.labels?.["herdr-delegate"] === "1";
}

// The waiting agents in the order the key visits them. `ordered` is the sidebar order and `cores`
// maps an agent's address to its terminals() entry.
export function waitingAgents(ordered, cores, rule = blockedThenDone) {
  const rows = [];
  ordered.forEach((agent, index) => {
    const core = cores.get(agent.address);
    if (isDelegatedChild(core)) return;
    const rank = rule(agent, core);
    if (rank === null || rank === undefined) return;
    rows.push({ agent, rank, since: typeof agent.since === "number" ? agent.since : null, index });
  });
  rows.sort((a, b) => a.rank - b.rank
    || (a.since === null) - (b.since === null)
    || (a.since ?? 0) - (b.since ?? 0)
    || a.index - b.index);
  return rows.map(row => row.agent);
}

// The agent to go to from `current` (the focused agent's address, or null), as
// { agent, reason }. From an agent in the list it goes to the one after it, wrapping, so the
// first press from the longest waiter goes to the second and repeated presses reach every
// blocked agent, which stays blocked while looked at. From anywhere else it goes to the first.
// agent is null when nothing is waiting ("none") or the only waiting agent is the one in view
// ("only-current").
export function nextWaiting(ordered, cores, current, rule = blockedThenDone) {
  const list = waitingAgents(ordered, cores, rule);
  if (!list.length) return { agent: null, reason: "none" };
  const at = current ? list.findIndex(agent => agent.address === current) : -1;
  if (at < 0) return { agent: list[0], reason: "first" };
  if (list.length === 1) return { agent: null, reason: "only-current" };
  return { agent: list[(at + 1) % list.length], reason: "after-current" };
}
