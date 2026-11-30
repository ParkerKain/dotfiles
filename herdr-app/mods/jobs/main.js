// Scheduled agent jobs and hooks for this machine, from the job engine (herdr-app/jobs/job).
// Each machine lists its own job sources in herdr-app/machines/<machine>.toml, so the work
// Mac shows work jobs and Omarchy shows personal ones.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, home, theme, run, shared, focused, props, nextCommand } from "herdr";

const HINTS = "jobs.hints";
// Jump labels, easiest keys first; past single letters, two-letter labels behind reserved prefixes.
const KEYS = "asdfghjklqwertyuiopzxcvbnm";
function labels(n) {
  let p = 0;
  while (KEYS.length - p + p * KEYS.length < n && p < KEYS.length) p++;
  const out = KEYS.slice(0, KEYS.length - p).split("").slice(0, n);
  for (const prefix of KEYS.slice(KEYS.length - p)) for (const k of KEYS) if (out.length < n) out.push(prefix + k);
  return out;
}

// link.py links the engine here on every machine.
const cli = () => `${home()}/.local/bin/job`;
const DAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const STATE = {
  working: ["Working", "working"], blocked: ["Needs you", "blocked"], done: ["Done", "done"],
  idle: ["Idle", "idle"], error: ["Error", "blocked"], ended: ["Closed", "dim"],
  gone: ["Closed", "dim"], "no status": ["Not started", "blocked"],
};

function clock(ts) {
  const d = new Date(ts * 1000);
  const h = d.getHours(), m = String(d.getMinutes()).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "AM" : "PM"}`;
}

function day(ts, now) {
  const d = new Date(ts * 1000), n = new Date(now);
  const midnight = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((midnight(d) - midnight(n)) / 86400000);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  return DAYS[d.getDay() || 7];
}

function schedule(job) {
  if (!job.times.length) return "Manual";
  const times = job.times.map((t) => {
    const [h, m] = t.split(":").map(Number);
    return `${h % 12 || 12}${m ? ":" + String(m).padStart(2, "0") : ""}${h < 12 ? "a" : "p"}`;
  }).join(", ");
  const d = job.weekdays;
  const days = !d.length ? "daily" : d.join() === "1,2,3,4,5" ? "weekdays" : d.map((x) => DAYS[x]).join(" ");
  return `${times} ${days}`;
}

// With a measured offset, Next already shows when jobs fire; say so in a line instead of the long why.
function clockNote(clock, offset) {
  if (!offset?.seconds) return `Schedules are off: ${clock}`;
  const min = Math.round(Math.abs(offset.seconds) / 60);
  return `Jobs fire ${min} min ${offset.seconds > 0 ? "late" : "early"} until you restart the Mac (launchd kept the old time zone). Next shows when they fire.`;
}

export default class Jobs extends View {
  init(_props, cx) {
    this.jobs = []; this.hooks = []; this.paused = null; this.error = null; this.loading = false; this.starting = null;
    this.handle = cx.focus_handle();
    cx.spawn(async cx => {
      for (;;) {
        if (await nextCommand() === "focus") this.handle.focus();
        cx.notify();
      }
    });
    this.hinting = false; this.typed = ""; this.picked = null; this.hintMap = [];
    // Opened by the hint key itself: a stamp from the last two seconds means start labelled.
    this.seenHints = shared(HINTS);
    if (this.seenHints && Date.now() - this.seenHints < 2000) cx.timer.after(0, cx => { this.startHints(); cx.notify(); });
    this.load(cx);
    cx.timer.every(60000, (cx) => this.load(cx));
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    // Show the spinner for at least 600ms; notify on the next tick since load can run from render.
    this.spinUntil = Date.now() + 600; cx.timer.after(0, cx => cx.notify());
    cx.spawn(async (cx) => {
      try {
        const r = await exec(cli(), ["status"], { timeout: 20000 });
        let data;
        try { data = JSON.parse(r.stdout); } catch { throw new Error(r.stderr.trim().split("\n").pop() || `job status exited ${r.code}`); }
        if (!data.ok) throw new Error(r.stderr.trim() || "job status failed");
        // A failing hook script shows its error on its own row without hiding the others.
        this.jobs = data.jobs; this.hooks = data.hooks ?? []; this.paused = data.paused ?? null; this.clock = data.clock ?? null; this.clockOffset = data.clock_offset ?? null; this.error = null;
      } catch (e) { this.error = String(e?.message ?? e); }
      this.loading = false;
      cx.notify();
      cx.timer.after(Math.max(0, this.spinUntil - Date.now()), cx => cx.notify());
    });
  }

  hookAction(hook, command, cx) {
    if (this.starting) return;
    this.starting = hook.name;
    cx.notify();
    cx.spawn(async (cx) => {
      // A check from the panel runs even while paused; only the schedule stops.
      const args = command === "check" ? ["check", hook.name, "--force"] : [command, hook.name];
      const r = await exec(cli(), args, { timeout: 90000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      let out = {};
      try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
      this.error = out.ok ? null : (out.error || r.stderr.trim().split("\n").pop() || `${command} failed`);
      this.starting = null;
      this.load(cx);
    });
  }

  start(job, cx) {
    if (this.starting) return;
    this.starting = job.name;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(cli(), ["run", job.name, "--force"], { timeout: 90000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      let out = {};
      try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
      this.error = out.started ? null : (out.why || r.stderr.trim() || `could not start ${job.name}`);
      this.starting = null;
      this.loading = false;
      this.load(cx);
    });
  }

  // Pause or resume every scheduled job and hook, for demos.
  togglePause(cx) {
    if (this.pausing) return;
    this.pausing = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(cli(), [this.paused ? "resume" : "pause"], { timeout: 20000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
      let out = {};
      try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
      if (out.ok) { this.paused = out.paused ?? null; this.error = null; } else this.error = r.stderr.trim() || "pause failed";
      // A resume names the slots the pause skipped; nothing was started for them.
      const skipped = out.skipped ?? [];
      this.notice = skipped.length ? `Skipped while paused: ${skipped.map(s => `${s.job} ${day(s.slot ?? s.at, Date.now())} ${clock(s.slot ?? s.at)}`).join(", ")}. Run one with ▶ if it still matters.` : null;
      this.pausing = false;
      cx.notify();
    });
  }

  // The picked row's number keys: [key, label, action].
  actions(item) {
    if (item.kind === "hook") {
      const hook = item.hook;
      return [["1", "check now", cx => this.hookAction(hook, "check", cx)], ["2", hook.loaded ? "turn off" : "turn on", cx => this.hookAction(hook, hook.loaded ? "uninstall" : "install", cx)]];
    }
    const job = item.job, address = job.last?.address;
    return [["1", "run", cx => this.start(job, cx)], ...(address ? [["2", "go to session", () => run("agent.focus", { terminal: address })]] : [])];
  }

  startHints() {
    if (this.hinting) { this.endHints(); return; }
    this.returnPane = focused()?.pane ?? null;
    this.hinting = true; this.typed = ""; this.picked = null;
    this.handle.focus();
  }

  endHints(restore = true) {
    this.hinting = false; this.typed = ""; this.picked = null;
    if (restore && this.returnPane) run("pane.focus", { pane: this.returnPane });
  }

  hintKey(key, cx) {
    if (key === "escape") { this.endHints(); return; }
    if (this.picked) {
      const action = this.actions(this.picked).find(([k]) => k === key);
      // "go to session" moves focus itself, so don't send it back to the old pane.
      if (action) { this.endHints(action[1] !== "go to session"); action[2](cx); }
      return;
    }
    if (key === "backspace") { this.typed = this.typed.slice(0, -1); return; }
    if (!/^[a-z]$/.test(key)) return;
    const typed = this.typed + key, matches = this.hintMap.filter(([label]) => label.startsWith(typed));
    if (!matches.length) return;
    const exact = matches.find(([label]) => label === typed);
    if (exact) { this.picked = exact[1]; this.typed = ""; } else this.typed = typed;
  }

  render(cx) {
    // my-tabs bumps this when the refresh key is pressed with Jobs showing.
    const latest = shared("jobs.refresh");
    if (latest !== this.seenRefresh) { this.seenRefresh = latest; this.load(cx); }
    const hints = shared(HINTS);
    if (hints !== this.seenHints) { this.seenHints = hints; cx.timer.after(0, cx => { this.startHints(); cx.notify(); }); }
    if (this.hinting) {
      if (this.handle.is_focused()) this.hadFocus = true;
      else if (this.hadFocus) this.endHints(false);
    } else this.hadFocus = false;
    const t = theme(), now = Date.now();
    const items = [...this.jobs.map(job => ({ kind: "job", job })), ...this.hooks.map(hook => ({ kind: "hook", hook }))];
    // Keep the picked row across reloads by matching its name.
    if (this.picked) this.picked = items.find(i => i.kind === this.picked.kind && (i.job ?? i.hook).name === (this.picked.job ?? this.picked.hook).name) ?? null;
    const names = labels(items.length);
    this.hintMap = items.map((item, i) => [names[i], item]);
    const labelOf = new Map(items.map((item, i) => [item.job ?? item.hook, names[i]]));
    const badge = (key) => {
      const label = labelOf.get(key), live = label?.startsWith(this.typed);
      return div().flex_none().px(4).rounded(3).font_semibold().bg(live ? t.accent : t.border).text_color(live ? t.background : t.dim).child(label ?? "");
    };
    const isPicked = (key) => this.picked && (this.picked.job ?? this.picked.hook) === key;
    const mark = (el, key) => el.when(this.hinting && !this.picked, el => el.child(badge(key)));
    const ring = (el, key) => el.when(isPicked(key), el => el.bg(t.hover).border_1().border_color(t.accent));
    const legend = this.picked ? this.actions(this.picked).map(([k, label]) => `${k} ${label}`).join(" · ") + " · Esc" : `Pick a job${this.typed ? ` · ${this.typed}` : ""} · Esc`;
    const row = (job) => {
      const last = job.last;
      const [label, tone] = last ? (STATE[last.state] ?? [last.state, "dim"]) : ["Never run", "dim"];
      const starting = this.starting === job.name;
      return ring(v_flex().id(`job-${job.name}`).p(8).gap(4).rounded(6).hover((s) => s.bg(t.hover)), job)
        .when(last?.address, (el) => el.cursor_pointer().on_click(() => run("agent.focus", { terminal: last.address })))
        .child(mark(h_flex().gap(6).items_center(), job)
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(job.name))
          .child(div().text_color(t[tone] ?? t.dim).child(starting ? "Starting…" : label))
          .child(div().id(`run-${job.name}`).px(4).cursor_pointer().text_color(starting ? t.dim : t.accent).child("▶")
            .on_click((_e, cx) => { cx.stop_propagation(); this.start(job, cx); })))
        .child(h_flex().gap(8).text_color(t.muted)
          .child(div().flex_1().min_w(0).truncate().child(`${schedule(job)} · ${job.agent}`))
          .when(job.times.length && !job.loaded, (el) => el.child(div().text_color(t.blocked).child("not loaded"))))
        .when(job.error, (el) => el.child(div().text_color(t.blocked).child(job.error)))
        .child(h_flex().gap(8).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(last ? `Last ${day(last.ts, now)} ${clock(last.ts)}` : "Last: never"))
          .when(job.next && job.loaded, (el) => el.child(div().child(`Next ${day(job.next, now)} ${clock(job.next)}`))))
        // The run's outcome line stays here after its session is closed.
        .when(job.outcome, (el) => el.child(div().truncate().text_color(outcomeTone(job.outcome.text))
          .child(`${day(job.outcome.ts, now)} ${clock(job.outcome.ts)} · ${job.outcome.text}`)));
    };
    const outcomeTone = (text) => /^ok\b/i.test(text) ? t.done : /^(blocked|error)\b/i.test(text) ? t.blocked : t.muted;
    const hookRow = (hook) => {
      const check = hook.last_check, fired = hook.last_trigger;
      const busy = this.starting === hook.name;
      const checkText = check ? `Checked ${day(check.ts, now)} ${clock(check.ts)} · ${check.result}` : "Never checked";
      const fireText = fired ? `Triggered ${day(fired.ts, now)} ${clock(fired.ts)} · ${fired.subject}` : "Never triggered";
      return ring(v_flex().id(`hook-${hook.name}`).p(8).gap(4).rounded(6).hover((s) => s.bg(t.hover)), hook)
        .child(mark(h_flex().gap(6).items_center(), hook)
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(hook.title ?? hook.name))
          .child(div().text_color(check?.state === "error" || hook.error ? t.blocked : hook.loaded ? t.done : t.dim)
            .child(hook.error ? "Status failed" : hook.loaded ? check?.state === "error" ? "Check failed" : "On" : "Off"))
          .child(div().id(`hook-check-${hook.name}`).px(4).cursor_pointer().text_color(busy ? t.dim : t.accent).child(busy ? "Checking…" : "Check now")
            .on_click((_e, cx) => { cx.stop_propagation(); this.hookAction(hook, "check", cx); }))
          .child(div().id(`hook-toggle-${hook.name}`).px(4).cursor_pointer().text_color(t.muted).child(hook.loaded ? "Turn off" : "Turn on")
            .on_click((_e, cx) => { cx.stop_propagation(); this.hookAction(hook, hook.loaded ? "uninstall" : "install", cx); })))
        .child(div().text_color(t.muted).child(`Checks every ${hook.interval / 60} minutes`))
        .when(hook.error, (el) => el.child(div().text_color(t.blocked).child(hook.error)))
        .child(div().text_color(check?.state === "error" ? t.blocked : t.dim).child(checkText))
        .child(div().text_color(t.dim).child(fireText)
          .when(fired?.address, (el) => el.cursor_pointer().on_click(() => run("agent.focus", { terminal: fired.address }))));
    };
    return v_flex().id("jobs").track_focus(this.handle).size_full().min_h(0).bg(props()?.glass ? t.chrome : t.background).text_size(12)
      .on_key_down((e, cx) => { if (!this.hinting) return; this.hintKey(e.key, cx); cx.stop_propagation(); cx.notify(); })
      .child(h_flex().h(40).px(12).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(this.hinting ? legend : "Jobs & Hooks"))
        .child(div().id("pause").px(6).mr(6).rounded(4).cursor_pointer()
          .when(this.paused, (el) => el.bg(t.blocked).text_color(t.background))
          .when(!this.paused, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
          .child(this.pausing ? "…" : this.paused ? "▶ Resume" : "⏸ Pause")
          .on_click((_e, cx) => this.togglePause(cx)))
        .child(div().id("refresh").cursor_pointer().text_color(t.muted).child(this.loading || Date.now() < (this.spinUntil ?? 0) ? svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.muted).spin(900) : "↻").on_click((_e, cx) => this.load(cx))))
      .when(this.paused, (el) => el.child(div().px(12).py(8).border_b(1).border_color(t.border).text_color(t.blocked)
        .child(`Paused${this.paused.by === "demo" ? " for demo" : ""} since ${day(this.paused.ts, now)} ${clock(this.paused.ts)} · scheduled jobs and hooks skip until ${this.paused.until ? `${day(this.paused.until, now)} ${clock(this.paused.until)} or you resume` : this.paused.by === "demo" ? "you leave Demo or resume" : "you resume"}`)))
      .when(this.clock, (el) => el.child(div().px(12).py(8).border_b(1).border_color(t.border).text_color(t.blocked)
        .child(clockNote(this.clock, this.clockOffset))))
      .when(this.error, (el) => el.child(div().p(10).text_color(t.blocked).child(this.error)))
      .when(this.notice && !this.paused, (el) => el.child(div().px(12).py(8).border_b(1).border_color(t.border).text_color(t.muted)
        .child(this.notice)))
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().p(8).gap(6)
        .child(div().p(4).font_semibold().text_color(t.foreground).child(`Jobs · ${this.jobs.length}`))
        .when(!this.jobs.length && !this.error, (el) => el.child(div().p(8).text_color(t.dim).child("No jobs on this machine.")))
        .children(this.jobs.map(row))
        // Omarchy has no hooks yet; skip the empty heading there.
        .when(this.hooks.length, (el) => el
          .child(div().p(4).font_semibold().text_color(t.foreground).child(`Hooks · ${this.hooks.length}`))
          .children(this.hooks.map(hookRow))));
  }
}
