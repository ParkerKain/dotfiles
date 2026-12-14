// Agent notifications as a glow on the agent's row, in place of a toast. parker-toast writes
// shared AGENTS as { [terminal address]: { at, level, title } } when Herdr posts that an agent
// needs you or finished while you weren't looking. The row pulses a few times, then holds a
// soft glow until you look at that agent.

export const AGENTS = "toast.agents";
export const PULSE_MS = 2400;
const BEAT_MS = 400;

export const glowsOf = value => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

// During the pulse, true on a bright beat and false on a dim one. null once the pulse is over.
export function beat(at, now = Date.now()) {
  const d = now - at;
  if (!(d >= 0) || d >= PULSE_MS) return null;
  return Math.floor(d / BEAT_MS) % 2 === 0;
}

// Whether any glow is still pulsing, so the sidebar keeps redrawing.
export const pulsing = (glows, now = Date.now()) => Object.values(glows).some(g => beat(g?.at, now) !== null);

// Glows to drop: the agent you're looking at, and agents that are gone.
export const toClear = (glows, inView, alive) => Object.keys(glows).filter(a => a === inView || !alive.has(a));

// The newest glow among some agents, or null.
export function newest(glows, addresses) {
  let best = null;
  for (const a of addresses) if (glows[a] && (!best || glows[a].at > best.at)) best = glows[a];
  return best;
}
