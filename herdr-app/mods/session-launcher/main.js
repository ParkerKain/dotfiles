import { View, div } from "gpui-kit";
import { h_flex, TextareaState, Textarea } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, home, knownAgents, nextCommand, pickFolder, props, readTextFile, settings, theme, window as appWindow, writeTextFile } from "herdr";
import { holdKeyboard, trackFocus } from "./hold-keyboard.js";
import { frame, hints, isIndent, line, link, screen, section, slot, slug, tag, turn, undoIndent, undoNewline, word } from "./strip.js";

// Prompt-driven session launcher (mod.open, Cmd+Shift+N). It is a command line that drops from
// the top edge of the window: agent, model, effort and repo are slots in one sentence, with the
// request in its own multi-line section underneath. Tab moves between slots, Up and Down spin
// the focused slot like a drum, and the repo slot holds the repos the request could go to, with
// the router's pick chosen. Tasks Play (ops-tasks) and the Lock-in fix (lock-in) open it the same
// way with props {task}. The overlay is a frameless window that covers the window (mod.json).
const HELPER = `${appHome()}/mods/session-launcher/projects.py`;
// Jobs for the detached start, one file each.
const JOBS = `${home()}/.cache/herdr-app/session-launcher`;
// projects.py leaves the request and error here when a background start fails.
const FAILED = `${home()}/.cache/herdr-app/session-launcher-failed.json`;

const mac = () => appWindow()?.platform !== "linux";

// Wait after the last keystroke before asking the router.
const ROUTE_DEBOUNCE = 400;
// How long the strip takes to slide away before the overlay closes.
const LIFT_MS = 220;
const DROP_MS = 180;
// Most candidate repos in the repo slot (the router's pick, an override and the default always show).
const MAX_CHIPS = 6;
// The request grows from 3 rows to 10 as it is written.
const REQUEST_ROWS = [3, 10];
// Slots in sentence order. The request comes last and has the keyboard when the strip opens.
const SLOTS = ["agent", "model", "effort", "repo", "message"];
const AGENT_KEYS = ["claude", "codex"];
// Words too common to say anything about which repo owns a request.
const STOP = new Set(["the", "and", "for", "with", "this", "that", "from", "into", "what", "want", "make", "add",
  "fix", "new", "use", "can", "you", "please", "should", "would", "need", "about", "some", "all", "out", "get", "set"]);

const baseName = folder => String(folder ?? "").replace(/\/+$/, "").split("/").pop();

// Models the launcher offers for each agent, weakest to strongest, in the order their number keys pick them.
// The entry marked default is the default, and both default to medium effort.
// Claude uses the CLI's family aliases, which always start the newest model in that family,
// so bump the version in each name when a new model lands.
// Codex's list is replaced by codexModels() from Codex's own model cache when that file reads.
const MODELS = {
  claude: [
    { id: "haiku", name: "Haiku 5.5" },
    { id: "sonnet", name: "Sonnet 5.5" },
    { id: "opus", name: "Opus 5.5", default: true },
    { id: "fable", name: "Fable 5.2" }
  ],
  codex: [
    { id: "gpt-6-luna", name: "Luna 6", efforts: ["low", "medium", "high", "xhigh", "max"] },
    { id: "gpt-6.1-terra", name: "Terra 6.1" },
    { id: "gpt-6.2-sol", name: "Sol 6.2", default: true },
    { id: "gpt-6.2-astra", name: "Astra 6.2" }
  ]
};
const EFFORTS = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["low", "medium", "high", "xhigh", "max", "ultra"]
};
const DEFAULT_EFFORT = "medium";
const CODEX_CACHE = () => `${home()}/.codex/models_cache.json`;
const defaultChoice = (agent, models = MODELS[agent]) => {
  const model = models.find(m => m.default) ?? models[0];
  const efforts = effortsFor(agent, model);
  return { model, effort: efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : efforts[0] };
};
const defaultModels = () => ({ claude: defaultChoice("claude"), codex: defaultChoice("codex") });
const effortsFor = (agent, model) => model.efforts ?? EFFORTS[agent];

// Codex families from weakest to strongest. A family not listed here sorts after them.
const CODEX_FAMILIES = ["luna", "terra", "sol", "astra"];
const familyRank = slug => {
  const at = CODEX_FAMILIES.indexOf(String(slug).split("-").at(-1));
  return at < 0 ? CODEX_FAMILIES.length : at;
};

// The newest model in each Codex family (Luna, Terra, Sol, Astra), weakest to strongest.
// The default is the first model in Codex's own menu order.
// Returns null when the cache is missing or unreadable, so the built-in list stays.
function codexModels(text) {
  let models;
  try { models = JSON.parse(text ?? "")?.models; } catch { return null; }
  if (!Array.isArray(models)) return null;
  const families = new Set();
  const list = models
    .filter(m => m?.slug && m.visibility === "list")
    .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999))
    .filter(m => {
      const family = m.slug.split("-").at(-1);
      if (families.has(family)) return false;
      families.add(family);
      return true;
    })
    .slice(0, 9)
    .map(m => {
      const named = /^gpt-([\d.]+)-([a-z]+)$/i.exec(m.slug);
      const efforts = (m.supported_reasoning_levels ?? []).map(l => l?.effort).filter(Boolean);
      return { id: m.slug, name: named ? `${named[2][0].toUpperCase()}${named[2].slice(1)} ${named[1]}` : (m.display_name ?? m.slug),
        ...(efforts.length ? { efforts } : {}) };
    });
  if (!list.length) return null;
  list[0].default = true;
  return list.sort((a, b) => familyRank(a.id) - familyRank(b.id));
}

// The flags that start each agent CLI on the chosen model and effort.
function modelFlags(agent, choice) {
  if (agent === "claude") return ["--model", choice.model.id, "--effort", choice.effort];
  if (agent === "codex") return ["-m", choice.model.id, "-c", `model_reasoning_effort=${choice.effort}`];
  return [];
}

// Writes the clipboard's image to a PNG file. Returns false when it holds no image.
async function saveClipboardImage(path) {
  if (!mac()) {
    // Wayland (Omarchy): wl-paste lists the clipboard's types and writes the PNG.
    const result = await exec("/bin/sh", ["-c", 'wl-paste --list-types | grep -qx image/png && wl-paste --type image/png > "$0" && echo ok', path], { timeout: 10000 });
    return result.code === 0 && result.stdout.trim() === "ok";
  }
  const script = [
    "try",
    "  set png to (the clipboard as «class PNGf»)",
    "on error",
    "  return \"none\"",
    "end try",
    `set f to open for access (POSIX file ${JSON.stringify(path)}) with write permission`,
    "set eof f to 0",
    "write png to f",
    "close access f",
    "return \"ok\""
  ].join("\n");
  const result = await exec("osascript", ["-e", script], { timeout: 10000 });
  return result.code === 0 && result.stdout.trim() === "ok";
}

export default class SessionLauncher extends View {
  init(_props, cx) {
    const task = props()?.task;
    this.task = task ?? null;
    this.text = task?.prompt ?? "";
    // Tasks Play: optional extra instructions appended to the task's prompt.
    this.extra = "";
    this.agent = "claude";
    // Model and effort per agent, so switching agents keeps each one's choice.
    this.models = defaultModels();
    this.modelLists = { ...MODELS };
    // The focused slot. "message" is the request, where typing goes.
    this.slot = "message";
    this.busy = false;
    this.error = "";
    this.origin = focused();
    this.route = null;
    this.override = null;
    this.routing = false;
    this.revision = 0;
    this.pendingRoute = null;
    // Pasted images: "[Image #N]" chip text -> saved PNG path.
    this.images = new Map();
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.input = TextareaState.new({ value: task ? "" : this.text, placeholder: task ? "Anything to add to the prompt? (optional)" : "What do you want to work on?", rows: REQUEST_ROWS[0] });
    this.input.set_auto_grow(...REQUEST_ROWS);
    // Candidate chips: the repos projects.py can route to, the router's own pick for the current
    // request (kept so Tab can come back to it), and the default folder.
    this.catalog = [];
    this.autoRoute = null;
    this.defaultFolder = null;
    this.leaving = false;
    // The strip mounts above the window's edge and slides down a frame later.
    this.shown = checking();
    this.closing = false;
    if (!checking()) cx.timer.after(30, cx => { this.shown = true; cx.notify(); });
    this.lastValue = this.input.value();
    this.lastContent = this.input.content();
    this.input.on("change", (_e, cx) => {
      const value = this.input.value();
      if (value === this.lastValue) return;
      // Tab inside the textarea indents before the key reaches this view. Undo it and move on a slot.
      if (!this.busy && isIndent(this.lastValue, value)) {
        undoIndent(this.input, this.lastValue, this.lastContent);
        this.tabAt = Date.now();
        this.move(1, cx);
        return;
      }
      this.lastValue = value;
      this.lastContent = this.input.content();
      if (task) this.extra = value; else this.text = value;
      this.error = "";
      this.scheduleRoute(cx);
      cx.notify();
    });
    this.input.on("paste_other", (_e, cx) => this.pasteImage(cx));
    // Cmd+Enter in the request arrives here, not in onKey.
    this.input.on("submit", (e, cx) => {
      if (!e?.secondary) return;
      undoNewline(this.input);
      if (task) this.extra = this.input.value(); else this.text = this.input.value();
      this.start(cx);
    });
    const field = trackFocus(this.input);
    this.input.focus();
    holdKeyboard(cx, () => this.closing || this.leaving || this.handle.is_focused() || field.focused,
      () => this.takeKeyboard());
    if (!checking() && this.text.trim()) this.scheduleRoute(cx);
    if (!checking()) {
      // Usually cached by Herdr. Fetching now keeps Start from waiting on the agent check.
      this.agents = knownAgents().catch(() => null);
      if (!task) cx.spawn(async cx => this.restoreFailed(cx));
      cx.spawn(async cx => this.loadCodexModels(cx));
      // The machine's default folder (vault on the work Mac, Documents on Omarchy) and starting agent.
      cx.spawn(async cx => {
        const r = await exec("python3", [HELPER, "default"], { timeout: 10000 }).catch(() => null);
        let machine = null;
        try { machine = JSON.parse(r?.stdout ?? ""); } catch { /* keep the built-in defaults */ }
        if (machine?.name) this.defaultName = machine.name;
        if (machine?.folder) this.defaultFolder = machine.folder;
        // Omarchy starts on Codex, where it's signed in. Only before anything is chosen by hand.
        if (machine?.agent && machine.agent !== this.agent && !this.agentTouched && !this.busy && ["claude", "codex"].includes(machine.agent)) this.agent = machine.agent;
        cx.notify();
      });
      cx.spawn(async cx => {
        const r = await exec("python3", [HELPER, "catalog"], { timeout: 10000 }).catch(() => null);
        try { this.catalog = JSON.parse(r?.stdout ?? "[]"); } catch { this.catalog = []; }
        cx.notify();
      });
    }
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "start") this.start(cx);
        if (command === "toggle-agent") this.toggleAgent(cx);
        if (command === "toggle-model") this.toggleModelPicker(cx);
      }
    });
  }

  // The model and effort slots while one is focused, as the model picker's step. Null otherwise.
  get picking() {
    return this.slot === "model" || this.slot === "effort" ? this.slot : null;
  }

  takeKeyboard() {
    (this.slot && this.slot !== "message" ? this.handle : this.input).focus();
  }

  focusSlot(slot, cx) {
    this.slot = slot;
    this.takeKeyboard();
    cx.notify();
  }

  // Tab and Shift+Tab, and Left and Right outside the request.
  move(step, cx) {
    if (this.busy) return;
    const at = Math.max(0, SLOTS.indexOf(this.slot));
    this.focusSlot(SLOTS[(at + step + SLOTS.length) % SLOTS.length], cx);
  }

  // A slot's options: the list, where the choice sits in it, how to label one and how to pick one.
  options(slot) {
    const choice = this.choice();
    if (slot === "agent") return { list: AGENT_KEYS, at: AGENT_KEYS.indexOf(this.agent), label: a => a,
      set: a => { this.agentTouched = true; this.agent = a; } };
    if (slot === "repo") {
      const list = this.candidates();
      const picked = this.override ?? this.route?.folder ?? null;
      return { list, at: list.findIndex(p => p.folder === picked), label: p => p.name, set: (p, cx) => this.pickChip(p.folder, cx) };
    }
    if (!choice) return null;
    if (slot === "model") {
      const list = this.modelList();
      return { list, at: list.findIndex(m => m.id === choice.model.id), label: m => slug(m.name), set: m => this.setModel(m) };
    }
    const efforts = effortsFor(this.agent, choice.model);
    if (slot === "effort") return { list: efforts, at: efforts.indexOf(choice.effort), label: e => e,
      set: e => { choice.effort = e; if (this.agent === "codex") this.codexTouched = true; } };
    return null;
  }

  // Keeps the effort when the new model offers it, otherwise falls back to medium.
  setModel(model) {
    const choice = this.choice();
    if (this.agent === "codex") this.codexTouched = true;
    const efforts = effortsFor(this.agent, model);
    this.models[this.agent] = { model, effort: efforts.includes(choice.effort) ? choice.effort : defaultChoice(this.agent, [model]).effort };
  }

  // Up and Down: the focused slot turns to the option above or below, wrapping at the ends.
  spin(step, cx) {
    const o = this.options(this.slot);
    if (this.busy || !o?.list.length) return;
    o.set(o.at < 0 ? o.list[step > 0 ? 0 : o.list.length - 1] : turn(o.list, o.at, step), cx);
    cx.notify();
  }

  // Esc on the request and a click outside: the strip slides back up, then the overlay closes.
  dismiss(cx) {
    if (this.busy || this.closing) return;
    this.closing = true;
    cx.notify();
    cx.timer.after(DROP_MS + 40, () => closeOverlay(props()?.overlay));
  }

  pasteImage(cx) {
    if (this.busy) return;
    cx.spawn(async cx => {
      const dir = `${home()}/.cache/herdr-app/pasted-images`;
      const path = `${dir}/${Date.now()}.png`;
      await exec("mkdir", ["-p", dir]);
      if (!(await saveClipboardImage(path))) { this.error = "The clipboard has no image to paste."; cx.notify(); return; }
      const label = `[Image #${this.images.size + 1}]`;
      this.images.set(label, path);
      this.input.replace_with_token({ id: label, text: label, label });
      this.error = "";
      cx.notify();
    });
  }

  // Swaps each image chip still in the text for the image's file path, so the agent can open it.
  withImages(text) {
    let out = text;
    for (const [label, path] of this.images) out = out.split(label).join(`${label} (${path})`);
    return out;
  }

  toggleAgent(cx) {
    if (this.busy) return;
    this.agentTouched = true;
    this.agent = this.agent === "claude" ? "codex" : "claude";
    cx.notify();
  }

  // Swaps in Codex's current model list. Keeps a model already picked by hand if it's still listed.
  async loadCodexModels(cx) {
    const list = codexModels(await readTextFile(CODEX_CACHE()).catch(() => null));
    if (!list) return;
    this.modelLists = { ...(this.modelLists ?? MODELS), codex: list };
    const picked = this.codexTouched && list.find(m => m.id === this.models.codex.model.id);
    if (picked) {
      const efforts = effortsFor("codex", picked);
      this.models.codex = { model: picked, effort: efforts.includes(this.models.codex.effort) ? this.models.codex.effort : defaultChoice("codex", [picked]).effort };
    } else {
      this.models.codex = defaultChoice("codex", list);
    }
    cx.notify();
  }

  modelList(agent = this.agent) {
    return (this.modelLists ?? MODELS)[agent];
  }

  choice() {
    this.models ??= defaultModels();
    return this.models[this.agent] ?? null;
  }

  // Cmd+Shift+M: focuses the model slot, so number keys pick instead of typing. Again goes back.
  toggleModelPicker(cx) {
    if (this.busy) return;
    this.focusSlot(this.picking ? "message" : "model", cx);
  }

  closeModelPicker(cx) {
    this.focusSlot("message", cx);
  }

  // A number key picks that option of the focused slot. From the model it moves on to the effort,
  // and from the effort back to the request. Returns true when the key was used.
  pickNumber(n, cx) {
    const slot = this.slot;
    const o = this.options(slot);
    if (this.busy || !o?.list[n - 1]) return false;
    o.set(o.list[n - 1], cx);
    if (slot === "model") this.focusSlot("effort", cx);
    else if (slot === "effort") this.focusSlot("message", cx);
    else cx.notify();
    return true;
  }

  request() {
    const text = this.withImages(this.text.trim());
    const extra = this.task ? this.withImages(this.extra.trim()) : "";
    return extra ? `${text}\n\nAdditional instructions from me:\n${extra}` : text;
  }

  scheduleRoute(cx) {
    this.revision++;
    this.route = null;
    if (this.routing || this.busy) return;
    this.routing = true;
    cx.spawn(async cx => {
      try {
        for (;;) {
          const revision = this.revision;
          await cx.sleep(ROUTE_DEBOUNCE);
          if (this.busy) break;
          if (revision !== this.revision) continue;
          if (!this.text.trim()) break;
          // Tab back to the router's own pick restores its cached route; nothing left to ask.
          if (this.route) break;
          try {
            const request = this.request();
            const plan = await this.resolveRoute(request, revision);
            if (this.busy) break;
            if (revision !== this.revision) continue;
            this.route = plan;
            if (!this.override) this.autoRoute = { request, route: plan };
            this.error = "";
          } catch (error) {
            if (this.busy) break;
            if (revision !== this.revision) continue;
            this.error = String(error?.message ?? error);
          }
          break;
        }
      } finally { this.routing = false; cx.notify(); }
    });
    cx.notify();
  }

  resolveRoute(request, revision) {
    if (this.pendingRoute?.revision === revision) return this.pendingRoute.promise;
    const pending = { revision, promise: this.plan(request).finally(() => {
      if (this.pendingRoute === pending) this.pendingRoute = null;
    }) };
    this.pendingRoute = pending;
    return pending.promise;
  }

  // The repos worth showing for this request: a cheap word match against the catalog, plus the
  // router's pick, any override and the default folder. The router alone decides the destination.
  candidates() {
    const request = this.request();
    if (!request.trim()) return [];
    const words = [...new Set(request.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? [])].filter(w => !STOP.has(w));
    const scored = (this.catalog ?? []).map(p => {
      const name = p.name.toLowerCase();
      const about = String(p.description ?? "").toLowerCase();
      let score = 0;
      for (const w of words) score += name === w || name.includes(w) || (name.length > 3 && w.includes(name)) ? 3 : about.includes(w) ? 1 : 0;
      return { p, score };
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).map(x => x.p);
    const auto = this.autoRoute?.request === request ? this.autoRoute.route.folder : null;
    const must = [auto, this.route?.folder, this.override, this.defaultFolder].filter(Boolean);
    const list = [];
    const add = folder => {
      if (!folder || list.some(p => p.folder === folder)) return;
      const known = (this.catalog ?? []).find(p => p.folder === folder);
      list.push(known ?? { name: baseName(folder), folder });
    };
    for (const p of scored) { if (list.length >= MAX_CHIPS - must.length) break; add(p.folder); }
    for (const folder of must) add(folder);
    return list;
  }

  pickChip(folder, cx) {
    if (this.busy) return;
    const auto = this.autoRoute?.request === this.request() ? this.autoRoute.route : null;
    if (auto && auto.folder === folder) {
      // Back on the router's own pick: drop the override and reuse its route.
      this.override = null;
      this.revision++;
      this.route = auto;
      this.error = "";
      cx.notify();
      return;
    }
    if (this.override === folder && this.route?.folder === folder) return;
    this.override = folder;
    this.scheduleRoute(cx);
  }

  changeFolder(cx) {
    if (this.busy) return;
    cx.spawn(async cx => {
      try {
        const folder = await pickFolder({ prompt: "Use for this session" });
        if (folder && !this.busy) { this.override = folder; this.scheduleRoute(cx); }
      } catch (error) { this.error = String(error?.message ?? error); cx.notify(); }
    });
  }

  // What projects.py needs to route this request: everything but the agent's command.
  payload(request) {
    const origin = this.origin ?? focused();
    const task = this.task && { folder: this.task.folder, title: this.task.title, slug: this.task.slug, ref: this.task.ref };
    return { request, override: this.override, task: task || null, origin: origin ? { space: origin.space, cwd: origin.cwd } : null };
  }

  // Closes the window right away. projects.py routes and launches in a detached process, because
  // closing the overlay ends this script and any work it is still doing.
  start(cx) {
    if (this.busy || !this.text?.trim()) return;
    this.busy = true;
    this.error = "";
    // The card lifts and fades while the job is written; the overlay closes once both are done.
    this.leaving = true;
    const liftStarted = Date.now();
    const selectedAgent = this.agent;
    // A non-null route is always current: scheduleRoute clears it on every edit or folder change.
    const job = { ...this.payload(this.request()), plan: this.route };
    cx.notify();
    cx.spawn(async cx => {
      try {
        const agents = (await this.agents) ?? await knownAgents();
        const agent = agents.find(a => a.installed && (a.key?.toLowerCase() === selectedAgent || a.name?.toLowerCase().includes(selectedAgent)));
        if (!agent) throw new Error(`${selectedAgent} is not installed in Herdr.`);
        const choice = this.models?.[selectedAgent] ?? defaultModels()[selectedAgent];
        job.agent = { key: selectedAgent, run: [...agent.run, ...(choice ? modelFlags(selectedAgent, choice) : [])] };
        const path = `${JOBS}/${Date.now()}.json`;
        await exec("mkdir", ["-p", JOBS]);
        await writeTextFile(path, JSON.stringify(job), null);
        const started = await exec("/bin/sh", ["-c", 'nohup python3 "$0" start "$1" >>"$2" 2>&1 </dev/null &', HELPER, path, `${JOBS}/start.log`]);
        if (started.code !== 0) throw new Error(started.stderr.trim() || "Could not start the session in the background.");
        const rest = LIFT_MS - (Date.now() - liftStarted);
        if (rest > 0) await cx.sleep(rest);
        closeOverlay(props().overlay);
      } catch (error) {
        this.error = String(error?.message ?? error);
        this.busy = false;
        this.leaving = false;
        cx.notify();
      }
    });
  }

  async plan(request) {
    const result = await exec("python3", [HELPER, "plan", JSON.stringify(this.payload(request))], { timeout: 150000 });
    if (result.code !== 0) throw new Error(result.stderr.trim() || "Session planning failed.");
    return JSON.parse(result.stdout);
  }

  // Brings back the request and error from a background start that failed after the window closed.
  async restoreFailed(cx) {
    const saved = await readTextFile(FAILED);
    if (!saved) return;
    await exec("rm", ["-f", FAILED]);
    const failed = JSON.parse(saved);
    if (!failed.task && failed.request && !this.text.trim()) {
      this.text = failed.request;
      this.input.set_value(failed.request);
      this.scheduleRoute(cx);
    }
    this.error = `The last session didn't start: ${failed.error}`;
    cx.notify();
  }

  // The line under the request: why the router chose this repo, or what it is doing. The repo
  // itself is in the sentence.
  note() {
    if (this.route?.reason) return this.route.reason;
    if (this.override && (this.routing || this.busy)) return "Planning the tab…";
    if (this.routing || (this.busy && this.text.trim())) return "Routing…";
    return this.text.trim() ? "" : `Goes to ${this.defaultName ?? "the default folder"} unless the request names a project.`;
  }

  onKey(e, cx) {
    const plain = !e.modifiers.platform && !e.modifiers.control && !e.modifiers.alt;
    const key = e.key.toLowerCase();
    // Esc on a slot goes back to the request. Esc there closes.
    if (key === "escape") {
      if (this.slot !== "message") this.focusSlot("message", cx); else this.dismiss(cx);
      cx.stop_propagation();
      return;
    }
    if (key === "m" && e.modifiers.platform && e.modifiers.shift) { this.toggleModelPicker(cx); cx.stop_propagation(); return; }
    if (key === "a" && e.modifiers.platform && e.modifiers.shift) { this.toggleAgent(cx); cx.stop_propagation(); return; }
    if (key === "s" && e.modifiers.platform && e.modifiers.shift) { this.start(cx); cx.stop_propagation(); return; }
    // Ctrl+V pastes an image, as in Claude Code. ⌘V reaches pasteImage through the textarea's paste_other.
    // On Linux Ctrl+V is the textarea's own paste, which already reaches paste_other.
    if (mac() && key === "v" && e.modifiers.control && !e.modifiers.platform) { this.pasteImage(cx); cx.stop_propagation(); return; }
    // Enter is a new line in the request, so Cmd+Enter starts, from a slot too. Enter on a slot
    // keeps the choice and goes back to the request, so a half-written request never starts.
    if (key === "enter" && (e.modifiers.platform || e.modifiers.control)) { this.start(cx); cx.stop_propagation(); return; }
    if (key === "enter" && this.slot !== "message") { this.focusSlot("message", cx); cx.stop_propagation(); return; }
    // The textarea's own Tab indent is undone in init, which also moves the slot. Skip the key if it did.
    if (key === "tab" && plain) {
      if (Date.now() - (this.tabAt ?? 0) > 80) this.move(e.modifiers.shift ? -1 : 1, cx);
      cx.stop_propagation();
      return;
    }
    if (this.slot === "message" || !plain) return;
    if (key === "left" || key === "right") this.move(key === "left" ? -1 : 1, cx);
    else if (key === "up" || key === "down") this.spin(key === "up" ? -1 : 1, cx);
    else if (/^[1-9]$/.test(key)) { if (!this.pickNumber(Number(key), cx)) return; }
    else return;
    cx.stop_propagation();
  }

  slotView(t, name, open) {
    const o = this.options(name);
    if (!o) return null;
    const repo = name === "repo";
    const colors = { agent: t.ansi3, model: t.ansi6, effort: t.ansi13, repo: t.ansi2 };
    // Before the router answers, the repo slot says what is happening instead of a choice.
    const routing = this.routing && !this.route && !this.override;
    const empty = repo ? (routing ? "routing…" : (this.defaultName ?? "the default folder")) : "";
    return slot(t, { name, color: colors[name], list: o.list, at: o.at, label: o.label, open, focus: this.slot === name,
      shrink: repo, bar: name === "effort", empty, pulse: repo && routing,
      onFocus: cx => { if (!this.busy) this.focusSlot(name, cx); },
      onPick: (item, cx) => { if (!this.busy) { o.set(item, cx); cx.notify(); } } });
  }

  render() {
    const t = theme();
    const open = this.slot !== "message";
    const up = !this.shown || this.closing || this.leaving;
    const canStart = !this.busy && Boolean(this.text.trim());
    const sentence = line(t, open, settings().font_family)
      .child(tag(t, this.task ? "task" : "new"))
      .children(["agent", "model", "effort"].map(name => this.slotView(t, name, open)).filter(Boolean))
      .child(word(t, "in"))
      .child(this.slotView(t, "repo", open));
    // The request has its own section under the sentence, and grows as it is written. Under it
    // are why the router chose this repo, and the keys.
    const startKey = mac() ? "⌘↵" : "ctrl ↵";
    const request = section(t, "request")
      .on_mouse_down("left", (_e, cx) => { if (this.slot !== "message" && !this.busy) this.focusSlot("message", cx); })
      // One line: a long Tasks Play title would push the request down.
      .when(Boolean(this.task), el => el.child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(`Starting ${this.task?.title}`)))
      .child(h_flex().items_start().gap(9).text_size(15)
        .child(div().flex_none().text_color(open ? t.dim : t.accent).child("❯"))
        .child(div().flex_1().min_w(0).child(Textarea.new(this.input).w_full().text_color(t.foreground))))
      .when(Boolean(this.error), el => el.child(div().text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted)
          .child(this.note()))
        .child(link(t, "change-folder", "Change folder", cx => this.changeFolder(cx)))
        .when(Boolean(this.override), el => el.child(link(t, "auto", "Auto", cx => { if (!this.busy) { this.override = null; this.scheduleRoute(cx); } })))
        .child(this.busy ? div().flex_none().text_size(11).text_color(t.working).child("Starting…")
          : open ? hints(t, ["⇥", "slot"], ["↑↓", "spin"], ["1-9", "pick"], ["↵", "keep"], [startKey, canStart ? "start" : "needs a request"])
            : hints(t, ["⇥", "slots"], [startKey, canStart ? (this.error ? "retry" : "start") : "needs a request"], ["esc", "close"])));

    return screen("session-launcher", this.handle, up, { onKey: (e, cx) => this.onKey(e, cx), onOutside: cx => this.dismiss(cx) })
      .child(frame(t, up).child(sentence).child(request));
  }
}
