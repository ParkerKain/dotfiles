// Which agent "Next waiting agent" (Cmd+;) goes to. Pure, so node tests run it without Herdr.
//
// Waiting means blocked or done. Blocked agents come first, then done ones, each with the oldest
// `since` first (the agent that has waited longest), and sidebar order breaks ties. An agent whose
// `since` is unknown (null, from an older remote core) goes after the known ones of its kind.
// Delegated children are skipped: a terminal with a Core parent or the herdr-delegate=1 label,
// since their owner relays what they need.
//
// main.js passes settle.js's waitingRule: rule(agent, core) returns a rank (lower goes first)
// for a waiting agent, or null for one that isn't waiting (settled, snoozed, working).

const RANK = { blocked: 0, done: 1 };
export const blockedThenDone = agent => RANK[agent.status] ?? null;

export function isDelegatedChild(core) {
  return Boolean(core?.parent) || core?.labels?.["herdr-delegate"] === "1";
}

// Visit order: rank, then known since before unknown, then oldest since, then sidebar position.
function compareRows(a, b) {
  return a.rank - b.rank
    || (a.since === null) - (b.since === null)
    || (a.since ?? 0) - (b.since ?? 0)
    || a.index - b.index;
}

function waitingRows(ordered, cores, rule) {
  const rows = [];
  ordered.forEach((agent, index) => {
    const core = cores.get(agent.address);
    if (isDelegatedChild(core)) return;
    const rank = rule(agent, core);
    if (rank === null || rank === undefined) return;
    rows.push({ agent, rank, since: typeof agent.since === "number" ? agent.since : null, index });
  });
  return rows.sort(compareRows);
}

// The waiting agents in the order the key visits them. `ordered` is the sidebar order and `cores`
// maps an agent's address to its terminals() entry.
export function waitingAgents(ordered, cores, rule = blockedThenDone) {
  return waitingRows(ordered, cores, rule).map(row => row.agent);
}

// The agent to go to from `current` (the focused agent's address, or null), as
// { agent, reason, mark }. From an agent in the list it goes to the one after it, wrapping, so
// the first press from the longest waiter goes to the second and repeated presses reach every
// blocked agent, which stays blocked while looked at. A done agent turns idle once looked at and
// leaves the list, so `last` (the mark the previous press returned) lets the next press carry on
// from where that agent stood instead of going back to the first. From anywhere else it goes to
// the first. agent is null when nothing is waiting ("none") or the only waiting agent is the one
// in view ("only-current"). Keep `mark` and pass it back as `last` on the next press.
export function nextWaiting(ordered, cores, current, rule = blockedThenDone, last = null) {
  const rows = waitingRows(ordered, cores, rule);
  const pick = (row, reason) => ({ agent: row.agent, reason, mark: { address: row.agent.address, rank: row.rank, since: row.since, index: row.index } });
  if (!rows.length) return { agent: null, reason: "none", mark: null };
  const at = current ? rows.findIndex(row => row.agent.address === current) : -1;
  // Still on the agent the last press went to, and looking at it made it less urgent (done turns
  // idle) or took it out of the list: carry on from where it stood then. If it became more
  // urgent (blocked again), go on from where it stands now, so no blocked agent is skipped.
  if (current && last?.address === current && (at < 0 || compareRows(rows[at], last) > 0)) {
    const after = rows.find(row => row.agent.address !== current && compareRows(row, last) > 0);
    if (after) return pick(after, "after-last");
  }
  if (at >= 0) {
    if (rows.length === 1) return { agent: null, reason: "only-current", mark: null };
    return pick(rows[(at + 1) % rows.length], "after-current");
  }
  return pick(rows[0], "first");
}
