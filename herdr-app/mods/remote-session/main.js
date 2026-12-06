// remote-session: New Omarchy session (Cmd+Shift+H). Omarchy's Tailscale SSH runs in check mode,
// so after each check period ssh waits on a browser sign-in and Herdr shows the machine as
// unreachable. This probes ssh, opens the sign-in link and waits on it, reconnects Herdr, then
// offers Omarchy's folders and agents and opens the session in a new space there.
// It stays open while it waits, because closing an overlay ends the mod's script.
// remote.py does the ssh work. The machine comes from this machine's manifest ([remote]).
//
// The dialog is a command line that drops from the top edge of the window: agent, model, effort
// and folder are slots in one sentence, with the first message in its own section underneath.
// Tab moves between slots, and Up and Down spin the focused slot like a drum, with its neighbors
// ghosted above and below. The message is multi-line, so Enter there is a new line and Cmd+Enter starts.
import { View, div } from "gpui-kit";
import { h_flex, TextareaState, Textarea } from "gpui-base";
import { appHome, checking, closeOverlay, exec, knownAgents, props, run, settings, theme, window as appWindow } from "herdr";
import { holdKeyboard, trackFocus } from "./hold-keyboard.js";
import { frame, hints, isIndent, line, link, screen, section, slot, slug, tag, turn, undoIndent, undoNewline, word, SLIDE_MS } from "./strip.js";

const HELPER = `${appHome()}/mods/remote-session/remote.py`;
// A Python with tomllib (3.11+): Homebrew's on the Mac, the system one on Linux.
const PYTHONS = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "python3"];
// Agents offered here, in order, when the remote has them. A plain shell is always offered.
const AGENTS = ["codex", "claude", "pi"];
// Models offered per agent, weakest to strongest, with the default marked, as in the session launcher.
// Claude uses the CLI's family aliases. Codex's list is replaced by the remote's model cache when it reads.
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
const effortsFor = (key, model) => model.efforts ?? EFFORTS[key];
const defaultChoice = (key, models) => {
  const model = models.find(m => m.default) ?? models[0];
  const efforts = effortsFor(key, model);
  return { model, effort: efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : efforts[0] };
};
// The flags that start each agent CLI on the chosen model and effort.
function modelFlags(key, choice) {
  if (!choice) return [];
  if (key === "claude") return ["--model", choice.model.id, "--effort", choice.effort];
  if (key === "codex") return ["-m", choice.model.id, "-c", `model_reasoning_effort=${choice.effort}`];
  return [];
}

const openLink = url => exec(appWindow()?.platform === "linux" ? "xdg-open" : "open", [url]).catch(() => null);

async function helper(action, timeout = 30000) {
  let lastError = "";
  for (const py of PYTHONS) {
    try {
      const r = await exec(py, [HELPER, action], { timeout });
      const body = JSON.parse(r.stdout.trim().split("\n").pop() || "{}");
      if (r.code !== 0 && !body.error) body.error = r.stderr.trim().split("\n").pop() || `remote.py ${action} failed`;
      if (/tomllib/.test(body.error ?? "")) { lastError = body.error; continue; }
      return body;
    } catch (error) {
      lastError = String(error?.message ?? error);
    }
  }
  return { error: lastError || "No Python 3.11 found." };
}

// The message grows from 3 rows to 10 as it is written.
const MESSAGE_ROWS = [3, 10];
// Slots in sentence order. The message comes last and has the keyboard when the strip opens.
const SLOTS = ["agent", "model", "effort", "folder", "message"];
const COLORS = t => ({ agent: t.ansi3, model: t.ansi6, effort: t.ansi13, folder: t.ansi2 });
const tilde = folder => String(folder ?? "").replace(/^\/(home|Users)\/[^/]+/, "~");
// A folder as the sentence shows it: the whole path when it is short, otherwise its last
// folders behind an ellipsis, so the name that matters survives a narrow window.
const FOLDER_CHARS = 30;
function shortFolder(folder) {
  const path = tilde(folder);
  if (path.length <= FOLDER_CHARS) return path;
  const parts = path.split("/").filter(Boolean);
  let out = parts.pop() ?? path;
  while (parts.length && out.length + parts.at(-1).length + 3 <= FOLDER_CHARS) out = `${parts.pop()}/${out}`;
  return `…/${out}`;
}

export default class RemoteSession extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.phase = "checking";  // checking | login | connecting | ready | error
    this.status = "Checking Omarchy…";
    this.error = "";
    this.login = "";
    this.target = null;
    this.folders = [];
    this.folder = null;
    this.agents = [];
    this.agent = null;
    this.slot = "message";
    // Model and effort per agent, so switching agents keeps each one's choice.
    this.modelLists = { ...MODELS };
    this.choices = { claude: defaultChoice("claude", MODELS.claude), codex: defaultChoice("codex", MODELS.codex) };
    this.message = TextareaState.new({ placeholder: "First message (optional)", rows: MESSAGE_ROWS[0] });
    this.message.set_auto_grow(...MESSAGE_ROWS);
    this.message.on("submit", (_e, cx) => this.start(cx));
    this.lastValue = "";
    this.lastContent = this.message.content();
    this.message.on("change", (_e, cx) => {
      const value = this.message.value();
      if (value === this.lastValue) return;
      // Tab inside the textarea indents before the key reaches this view. Undo it and move on a slot.
      if (this.phase === "ready" && isIndent(this.lastValue, value)) {
        undoIndent(this.message, this.lastValue, this.lastContent);
        this.tabAt = Date.now();
        this.move(1, cx);
        return;
      }
      this.lastValue = value;
      this.lastContent = this.message.content();
    });
    // The strip mounts above the window's edge and slides down a frame later.
    this.shown = checking();
    this.closing = false;
    this.handle.focus();
    const field = trackFocus(this.message);
    // Cmd+Enter in the message arrives here, not in onKey.
    this.message.on("submit", (e, cx) => { if (e?.secondary) { undoNewline(this.message); this.start(cx); } });
    holdKeyboard(cx, () => this.closing || this.handle.is_focused() || field.focused, () => this.takeKeyboard());
    if (checking()) return;
    cx.timer.after(30, cx => { this.shown = true; cx.notify(); });
    this.connect(cx);
  }

  set(cx, fields) {
    Object.assign(this, fields);
    cx.notify();
  }

  takeKeyboard() {
    (this.phase === "ready" && this.slot === "message" ? this.message : this.handle).focus();
  }

  // Esc and a click outside: the strip slides back up, then the overlay closes.
  dismiss(cx) {
    if (this.closing) return;
    this.closing = true;
    cx.notify();
    cx.timer.after(SLIDE_MS + 30, () => closeOverlay(props().overlay));
  }

  connect(cx) {
    this.set(cx, { phase: "checking", status: "Checking Omarchy…", error: "", login: "" });
    cx.spawn(async cx => {
      const target = await helper("target");
      if (target.error) return this.fail(cx, target.error);
      this.set(cx, { target, status: `Checking ${target.label}…` });
      let probe = await helper("probe");
      if (probe.login) {
        openLink(probe.login);
        this.set(cx, { phase: "login", login: probe.login, status: "Sign in to Tailscale in your browser. This waits up to 5 minutes." });
        probe = await helper("wait", 310000);
      }
      if (probe.error) return this.fail(cx, probe.error);
      this.set(cx, { phase: "connecting", login: "", status: `Connecting Herdr to ${target.label}…` });
      const herdr = await helper("reconnect", 60000);
      if (herdr.error) return this.fail(cx, herdr.error);
      const [folders, agents, codexModels] = await Promise.all([
        helper("folders"),
        knownAgents({ on: target.machine }).catch(() => []),
        helper("codex-models")
      ]);
      if (Array.isArray(codexModels) && codexModels.length) {
        this.modelLists = { ...this.modelLists, codex: codexModels };
        this.choices = { ...this.choices, codex: defaultChoice("codex", codexModels) };
      }
      if (folders.error) return this.fail(cx, folders.error);
      const offered = AGENTS.map(key => agents.find(a => a.key === key && a.installed)).filter(Boolean);
      const shell = agents.find(a => a.shell && a.installed);
      const list = [...offered, ...(shell ? [shell] : [])];
      const preferred = folders.find(f => f.folder.endsWith(target.default_folder.replace(/^~/, ""))) ?? folders[0] ?? null;
      this.set(cx, { phase: "ready", status: "", folders, folder: preferred, agents: list, agent: list[0] ?? null, slot: "message" });
      this.message.focus();
    });
  }

  // Keeps the effort when the new model offers it, otherwise falls back to medium.
  pickModel(key, model) {
    const efforts = effortsFor(key, model);
    const effort = efforts.includes(this.choices[key].effort) ? this.choices[key].effort
      : efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : efforts[0];
    this.choices[key] = { model, effort };
  }

  fail(cx, error) {
    this.set(cx, { phase: "error", error: String(error), status: "" });
    this.handle.focus();
  }

  // The slots this agent has. Pi and a plain shell take no model or effort.
  slots() {
    return this.choices[this.agent?.key] ? SLOTS : ["agent", "folder", "message"];
  }

  // A slot's options: the list, where the choice sits in it, how to label one and how to pick one.
  options(slot) {
    const key = this.agent?.key;
    const choice = this.choices[key];
    if (slot === "agent") return { list: this.agents, at: this.agents.indexOf(this.agent),
      label: a => (a.shell ? a.name.toLowerCase() : a.key), set: a => { this.agent = a; } };
    if (slot === "folder") return { list: this.folders, at: this.folders.indexOf(this.folder),
      label: f => shortFolder(f.folder), set: f => { this.folder = f; } };
    if (!choice) return null;
    if (slot === "model") return { list: this.modelLists[key], at: this.modelLists[key].findIndex(m => m.id === choice.model.id),
      label: m => slug(m.name), set: m => this.pickModel(key, m) };
    const efforts = effortsFor(key, choice.model);
    if (slot === "effort") return { list: efforts, at: efforts.indexOf(choice.effort),
      label: e => e, set: e => { this.choices[key] = { ...this.choices[key], effort: e }; } };
    return null;
  }

  focusSlot(slot, cx) {
    this.slot = slot;
    this.takeKeyboard();
    cx.notify();
  }

  // Tab and Shift+Tab, and Left and Right outside the message.
  move(step, cx) {
    const slots = this.slots();
    const at = Math.max(0, slots.indexOf(this.slot));
    this.focusSlot(slots[(at + step + slots.length) % slots.length], cx);
  }

  // Up and Down: the focused slot turns to the option above or below, wrapping at the ends.
  spin(step, cx) {
    const o = this.options(this.slot);
    if (!o?.list.length) return;
    o.set(turn(o.list, o.at, step));
    cx.notify();
  }

  // A number key picks that option of the focused slot. Returns true when the key was used.
  pickNumber(n, cx) {
    const o = this.options(this.slot);
    if (!o?.list[n - 1]) return false;
    o.set(o.list[n - 1]);
    cx.notify();
    return true;
  }

  start(cx) {
    if (this.phase !== "ready" || !this.folder || this.closing || this.started) return;
    this.started = true;
    const agent = this.agent;
    // Codex must run without its shared daemon in Herdr, or hc can't nest its children.
    // knownAgents usually includes --no-daemon already, and Codex rejects it twice.
    const noDaemon = agent?.key === "codex" && !agent.run.includes("--no-daemon") ? ["--no-daemon"] : [];
    const argv = agent && !agent.shell ? [...agent.run, ...noDaemon, ...modelFlags(agent.key, this.choices[agent.key])] : undefined;
    const task = this.message.value().trim();
    run("space.new", { name: this.folder.name, folder: this.folder.folder, machine: this.target.machine,
      ...(argv ? { argv } : {}), ...(task && argv ? { task } : {}) });
    closeOverlay(props().overlay);
  }

  onKey(e, cx) {
    const plain = !e.modifiers.platform && !e.modifiers.control && !e.modifiers.alt;
    // Esc on a slot goes back to the message. Esc there closes.
    if (e.key === "escape") {
      if (this.phase === "ready" && this.slot !== "message") this.focusSlot("message", cx); else this.dismiss(cx);
      cx.stop_propagation();
      return;
    }
    if (this.phase === "error" && e.key === "enter") { this.connect(cx); cx.stop_propagation(); return; }
    if (this.phase !== "ready") return;
    // Enter is a new line in the message, so Cmd+Enter starts from there. On a slot, Enter starts too.
    if (e.key === "enter" && (e.modifiers.platform || e.modifiers.control)) { this.start(cx); cx.stop_propagation(); return; }
    if (e.key === "enter" && this.slot !== "message") { this.focusSlot("message", cx); cx.stop_propagation(); return; }
    // The textarea's own Tab indent is undone in init, which also moves the slot. Skip the key if it did.
    if (e.key === "tab" && plain) {
      if (Date.now() - (this.tabAt ?? 0) > 80) this.move(e.modifiers.shift ? -1 : 1, cx);
      cx.stop_propagation();
      return;
    }
    if (this.slot === "message" || !plain) return;
    if (e.key === "left" || e.key === "right") this.move(e.key === "left" ? -1 : 1, cx);
    else if (e.key === "up" || e.key === "down") this.spin(e.key === "up" ? -1 : 1, cx);
    else if (/^[1-9]$/.test(e.key)) { if (!this.pickNumber(Number(e.key), cx)) return; }
    else return;
    cx.stop_propagation();
  }

  slotView(t, name, open) {
    const o = this.options(name);
    if (!o || o.at < 0) return null;
    return slot(t, { name, color: COLORS(t)[name], list: o.list, at: o.at, label: o.label, open, focus: this.slot === name,
      shrink: name === "folder", bar: name === "effort",
      onFocus: cx => this.focusSlot(name, cx), onPick: (item, cx) => { o.set(item); cx.notify(); } });
  }

  render() {
    const t = theme();
    const ready = this.phase === "ready";
    const open = ready && this.slot !== "message";
    const up = !this.shown || this.closing;
    const mac = appWindow()?.platform !== "linux";
    let sentence = line(t, open, settings().font_family).child(tag(t, (this.target?.label ?? "Omarchy").toLowerCase()));

    if (this.phase === "error") {
      sentence = sentence
        .child(div().flex_1().min_w(0).truncate().text_size(15).text_color(t.blocked).child(this.error))
        .child(link(t, "retry", "Try again", cx => this.connect(cx)))
        .child(hints(t, ["↵", "try again"], ["esc", "close"]));
    } else if (!ready) {
      sentence = sentence
        .child(div().flex_1().min_w(0).truncate().text_size(15).text_color(t.working).child(this.status))
        .when(Boolean(this.login), el => el.child(link(t, "reopen", "Open sign-in again", () => openLink(this.login))))
        .child(hints(t, ["esc", "close"]));
    } else {
      sentence = sentence
        .children(["agent", "model", "effort"].map(name => this.slotView(t, name, open)).filter(Boolean))
        .child(word(t, "in"))
        .child(this.slotView(t, "folder", open) ?? word(t, "no folders"));
    }

    // The message has its own section under the sentence, and grows as it is written. The key
    // hints sit under it, so the sentence has the whole width of a narrow window to itself.
    const message = section(t, "message")
      .on_mouse_down("left", (_e, cx) => { if (this.slot !== "message") this.focusSlot("message", cx); })
      .child(h_flex().items_start().gap(9).text_size(15)
        .child(div().flex_none().text_color(open ? t.dim : t.accent).child("❯"))
        .child(div().flex_1().min_w(0).child(Textarea.new(this.message).w_full().text_color(t.foreground))))
      .child(h_flex().justify_end().child(open
        ? hints(t, ["⇥", "slot"], ["↑↓", "spin"], ["1-9", "pick"], ["↵", "keep"], [mac ? "⌘↵" : "ctrl ↵", "start"])
        : hints(t, ["⇥", "slots"], [mac ? "⌘↵" : "ctrl ↵", "start"], ["esc", "close"])));

    return screen("remote-session", this.handle, up, { onKey: (e, cx) => this.onKey(e, cx), onOutside: cx => this.dismiss(cx) })
      .child(frame(t, up).child(sentence).when(ready, el => el.child(message)));
  }
}
