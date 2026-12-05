// remote-session: New Omarchy session (Cmd+Shift+H). Omarchy's Tailscale SSH runs in check mode,
// so after each check period ssh waits on a browser sign-in and Herdr shows the machine as
// unreachable. This dialog probes ssh, opens the sign-in link and waits on it, reconnects Herdr,
// then offers Omarchy's folders and agents and opens the session in a new space there.
// The dialog stays open while it waits, because closing an overlay ends the mod's script.
// remote.py does the ssh work. The machine comes from this machine's manifest ([remote]).
import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { appHome, checking, closeOverlay, exec, knownAgents, props, run, theme, window as appWindow } from "herdr";

const HELPER = `${appHome()}/mods/remote-session/remote.py`;
// A Python with tomllib (3.11+): Homebrew's on the Mac, the system one on Linux.
const PYTHONS = ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "python3"];
const MAX_FOLDERS = 8;
// Agents offered here, in order, when the remote has them. A plain shell is always offered.
const AGENTS = ["codex", "claude", "pi"];
// Models offered per agent, first is the default, as in the session launcher.
// Claude uses the CLI's family aliases. Codex's list is replaced by the remote's model cache when it reads.
const MODELS = {
  claude: [
    { id: "opus", name: "Opus" },
    { id: "sonnet", name: "Sonnet" },
    { id: "fable", name: "Fable" },
    { id: "haiku", name: "Haiku" }
  ],
  codex: [
    { id: "gpt-6.2-sol", name: "Sol 6.2" },
    { id: "gpt-6.2-astra", name: "Astra 6.2" },
    { id: "gpt-6.1-terra", name: "Terra 6.1" },
    { id: "gpt-6-luna", name: "Luna 6", efforts: ["low", "medium", "high", "xhigh", "max"] }
  ]
};
const EFFORTS = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["low", "medium", "high", "xhigh", "max", "ultra"]
};
const DEFAULT_EFFORT = "medium";
const effortsFor = (key, model) => model.efforts ?? EFFORTS[key];
const defaultChoice = (key, models) => {
  const model = models[0];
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

export default class RemoteSession extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.phase = "checking";  // checking | login | connecting | ready | starting | error
    this.status = "Checking Omarchy…";
    this.error = "";
    this.login = "";
    this.target = null;
    this.folders = [];
    this.folder = null;
    this.agents = [];
    this.agent = null;
    // Model and effort per agent, so switching agents keeps each one's choice.
    this.modelLists = { ...MODELS };
    this.choices = { claude: defaultChoice("claude", MODELS.claude), codex: defaultChoice("codex", MODELS.codex) };
    this.message = InputState.new({ placeholder: "First message (optional)" });
    this.message.on("submit", (_e, cx) => this.start(cx));
    if (checking()) return;
    this.connect(cx);
  }

  set(cx, fields) {
    Object.assign(this, fields);
    cx.notify();
  }

  close() {
    closeOverlay(props().overlay);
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
      this.set(cx, { phase: "ready", status: "", folders: folders.slice(0, MAX_FOLDERS), folder: preferred,
        agents: list, agent: list[0] ?? null });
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
  }

  start(cx) {
    if (this.phase !== "ready" || !this.folder) return;
    const agent = this.agent;
    // Codex must run without its shared daemon in Herdr, or hc can't nest its children.
    // knownAgents usually includes --no-daemon already, and Codex rejects it twice.
    const noDaemon = agent?.key === "codex" && !agent.run.includes("--no-daemon") ? ["--no-daemon"] : [];
    const argv = agent && !agent.shell ? [...agent.run, ...noDaemon, ...modelFlags(agent.key, this.choices[agent.key])] : undefined;
    const task = this.message.value().trim();
    run("space.new", { name: this.folder.name, folder: this.folder.folder, machine: this.target.machine,
      ...(argv ? { argv } : {}), ...(task && argv ? { task } : {}) });
    this.close();
  }

  render() {
    const t = theme();
    const key = (k) => div().px(5).rounded(4).border_1().border_color(t.border).text_size(11).text_color(t.muted).child(k);
    const chip = (id, label, selected, onClick) => h_flex().id(id).items_center().cursor_pointer().px(12).py(6).rounded(8)
      .border_1().border_color(selected ? t.accent : t.border).bg(selected ? t.hover : t.raised)
      .text_size(14).text_color(selected ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover)).child(label).on_click((_e, cx) => { onClick(); cx.notify(); });
    const button = (id, label, onClick) => div().id(id).cursor_pointer().px(10).py(4).rounded(6).border_1()
      .border_color(t.border).bg(t.raised).text_size(12).text_color(t.foreground).hover(s => s.bg(t.hover))
      .child(label).on_click((_e, cx) => onClick(cx));
    const section = (label, body) => v_flex().gap(8)
      .child(div().text_size(12).text_color(t.dim).child(label))
      .child(h_flex().flex_wrap().gap(8).children(body));

    const title = h_flex().items_center().justify_between()
      .child(div().text_size(18).text_color(t.foreground).child(`New ${this.target?.label ?? "Omarchy"} session`))
      .child(h_flex().items_center().gap(5).text_size(11).text_color(t.dim)
        .when(this.phase === "ready", el => el.child(key("↵")).child("start"))
        .child(key("esc")).child("close"));

    const root = v_flex().id("remote-session").track_focus(this.handle).w_full().h_full().px(24).py(20).gap(18).bg(t.popover)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { this.close(); cx.stop_propagation(); }
        if (e.key === "enter" && this.phase === "ready") { this.start(cx); cx.stop_propagation(); }
      })
      .child(title);

    if (this.phase === "error") {
      return root
        .child(div().text_size(14).text_color(t.blocked).child(this.error))
        .child(h_flex().gap(8).child(button("retry", "Try again", cx => this.connect(cx))));
    }
    if (this.phase !== "ready") {
      return root
        .child(div().text_size(14).text_color(t.working).child(this.status))
        .when(Boolean(this.login), el => el
          .child(div().text_size(11).text_color(t.dim).child(this.login))
          .child(h_flex().gap(8).child(button("reopen", "Open sign-in again", () => openLink(this.login)))));
    }
    const agentKey = this.agent?.key;
    const choice = this.choices[agentKey];
    return root
      .child(section("Folder", this.folders.map(f =>
        chip(`folder-${f.folder}`, f.name, this.folder === f, () => { this.folder = f; }))))
      .child(section("Agent", this.agents.map(a =>
        chip(`agent-${a.key}`, a.name, this.agent === a, () => { this.agent = a; }))))
      .when(Boolean(choice), el => el
        .child(section("Model", this.modelLists[agentKey].map(m =>
          chip(`model-${m.id}`, m.name, choice.model.id === m.id, () => { this.pickModel(agentKey, m); }))))
        .child(section("Effort", effortsFor(agentKey, choice.model).map(e =>
          chip(`effort-${e}`, e, choice.effort === e, () => { this.choices[agentKey] = { ...choice, effort: e }; })))))
      .child(h_flex().items_center().gap(10).px(12).py(10).rounded(8).border_1().border_color(t.input).bg(t.background)
        .child(div().text_size(15).text_color(t.accent).child("❯"))
        .child(div().flex_1().text_size(15).child(Input.new(this.message))));
  }
}
