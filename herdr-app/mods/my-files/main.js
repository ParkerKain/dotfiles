// A lazy file browser for the focused pane's folder, with bounded read-only previews:
// highlighted source that wraps long lines, and markdown shown as rendered text.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, themes, settings, window, props, nextCommand } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const PER_FOLDER = 500, TOTAL = 5000;
const PREVIEW_LIMIT = 400000, RENDER_LIMIT = 200000;

// Herdr's editor colors a fixed set of grammars (Sublime's defaults) and takes a file
// extension as the language. These send everything else to the closest grammar it has.
const EXTENSION = {
  ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js",
  jsonc: "json", jsonl: "json", json5: "json", webmanifest: "json", ipynb: "json",
  cs: "c#", csx: "c#", kt: "java", kts: "java", gradle: "groovy",
  hpp: "cpp", hh: "cpp", cc: "cpp", cxx: "cpp",
  toml: "properties", ini: "properties", cfg: "properties", conf: "properties", env: "properties", editorconfig: "properties",
  zsh: "sh", bash: "sh", fish: "sh", zshrc: "sh", bashrc: "sh", zshenv: "sh", zprofile: "sh", profile: "sh", bash_profile: "sh", envrc: "sh", dockerfile: "sh",
  rake: "rb", gemspec: "rb", ru: "rb", jbuilder: "rb", thor: "rb",
  pyi: "py", pyw: "py",
  scss: "css", sass: "css", less: "css",
  svelte: "html", vue: "html", cshtml: "html", razor: "html", htm: "html",
  svg: "xml", csproj: "xml", props: "xml", targets: "xml", xaml: "xml", plist: "xml", xsd: "xml",
  markdown: "md", mdx: "md",
};
// Whole file names, lower case, for files whose name says more than their extension.
const FILENAME = {
  makefile: "makefile", gnumakefile: "makefile", dockerfile: "sh", containerfile: "sh", justfile: "makefile",
  jenkinsfile: "groovy", gemfile: "rb", rakefile: "rb", brewfile: "rb", guardfile: "rb", vagrantfile: "rb", podfile: "rb", fastfile: "rb",
  procfile: "yaml", "gemfile.lock": "yaml", "yarn.lock": "yaml", "pnpm-lock.yaml": "yaml", "flake.lock": "json", "pipfile.lock": "json",
  "cargo.lock": "properties", "uv.lock": "properties", "poetry.lock": "properties", ".prettierrc": "json", ".babelrc": "json", ".eslintrc": "json",
  ".gitattributes": "properties", ".gitconfig": "properties", ".gitmodules": "properties",
  ".npmrc": "properties", ".tool-versions": "properties", ".ruby-version": "txt",
};

// The language to hand the editor for a path inside the shown folder.
function languageFor(path) {
  const own = (table, key) => Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
  const name = path.split(/[\\/]/).pop().toLowerCase();
  if (own(FILENAME, name)) return own(FILENAME, name);
  // "Dockerfile.dev" is named by its first part.
  if (name.startsWith("dockerfile.") || name.startsWith("makefile.")) return own(FILENAME, name.split(".")[0]);
  if (name === ".env" || name.startsWith(".env.") || name.endsWith("ignore")) return "properties";
  const parts = name.split("."), ext = parts.length > 1 ? parts.pop() : "";
  // ".zshrc.local" is a zshrc: a dot file whose ending EXTENSION lacks goes by its first part.
  return own(EXTENSION, ext) ?? (name.startsWith(".") ? own(EXTENSION, parts[1]) : undefined) ?? (ext || "txt");
}

function isMarkdown(path) {
  return languageFor(path) === "md";
}

// Markdown split for the rendered view. YAML front matter comes off the top to be shown
// on its own, since the renderer would read its closing "---" as a heading underline.
// It has to start with a "key:" line (after any # comments), so a document that opens
// with a rule is left whole.
function rendering(text) {
  const whole = text.replace(/^\uFEFF/, "");
  const clipped = whole.length > RENDER_LIMIT ? whole.slice(0, RENDER_LIMIT) + "\n\n… (file truncated)" : whole;
  const front = /^---[ \t]*\r?\n((?:#.*\r?\n)*["']?[\w.-]+["']?[ \t]*:[\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(clipped);
  return front ? { front: front[1].split(/\r?\n/), body: clipped.slice(front[0].length) } : { front: null, body: clipped };
}

// Editor colors from the theme's terminal colors. Most themes name them by hue (ansi2 is
// green, ansi5 magenta). Rosé Pine puts its own palette in those slots (ansi2 is pine,
// ansi5 iris, ansi6 rose), so it gets an arrangement close to its editor themes: pine
// keywords, gold strings, rose functions and literals, iris types, plain variables.
function syntaxColors(t, themeName) {
  const quiet = { comment: t.dim, operator: t.muted, punctuation: t.muted };
  if (/^rose-pine/.test(themeName ?? "")) return { ...quiet, keyword: t.ansi2, string: t.ansi3, function: t.ansi6, type: t.ansi5,
    number: t.ansi6, boolean: t.ansi6, constant: t.ansi3, variable: t.foreground, "string.escape": t.ansi2 };
  return { ...quiet, keyword: t.ansi5, string: t.ansi2, function: t.ansi4, type: t.ansi3,
    number: t.ansi1, boolean: t.ansi1, constant: t.ansi6, variable: t.ansi6, "string.escape": t.ansi3 };
}

// The name of the theme that is showing. The theme picker overrides the layout's and the
// settings' theme, so the colors on screen are matched against the themes first.
function themeName() {
  const t = theme(), slots = ["ansi1", "ansi2", "ansi3", "ansi4", "ansi5", "ansi6"];
  try {
    const shown = themes().find(th => slots.every(slot => th.colors?.[slot] === t[slot]));
    if (shown) return shown.name;
  } catch {}
  const s = settings(), name = s?.theme;
  return typeof name === "string" ? name : name?.[s?.dark ? "dark" : "light"] ?? "";
}

// What an editor's look depends on, to notice a theme or font change.
function look() {
  return JSON.stringify([syntaxColors(theme(), themeName()), settings().font_family]);
}

// An on/off choice kept for this copy of the panel; on unless turned off.
function preference(name) {
  try { return localStorage.getItem(name) !== "off"; } catch { return true; }
}
function remember(name, on) {
  try { localStorage.setItem(name, on ? "on" : "off"); } catch {}
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        // A failed command must not end the loop: the panel would stop taking focus and keys.
        try { this.command(command); } catch (e) { console.log(e); }
        cx.notify();
      }
    });
    this.saved = new Map();
    this.wrap = preference("wrap"); this.rendered = preference("rendered");
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => {
      this.refreshIfDue(cx);
      // An open source view keeps the colors it was made with; make it again after a theme change.
      if (this.code && this.look !== look()) { this.rebuild(); cx.notify(); }
    });
  }

  // Keys act only on what the header offers: Wrap for a source view, Rendered and Source for markdown.
  command(command) {
    if (command === "focus") this.handle.focus();
    if (command === "toggle-wrap" && this.code) this.setWrap(!this.wrap);
    if (command === "toggle-rendered" && this.text !== null && isMarkdown(this.file)) this.setRendered(!this.rendered);
  }

  close() {
    this.code?.release(); this.code = null;
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.markdown = null; this.file = path; this.fileError = null; this.text = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        this.text = text;
        this.rebuild();
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  // Markdown shows as rendered text unless Source is picked; every other file is source.
  showsRendered() {
    return Boolean(this.file) && this.rendered && isMarkdown(this.file);
  }

  // Makes the view for the loaded file: the split markdown, or a source editor. Wrapping is
  // fixed when an editor is made, so a change to it makes a new one. Called from tasks and
  // clicks, never from render.
  build() {
    this.code?.release(); this.code = null; this.markdown = null; this.fileError = null;
    if (this.text === null) return;
    if (this.showsRendered()) { this.markdown = rendering(this.text); return; }
    const text = this.text;
    this.look = look();
    this.code = EditorState.new({ language: languageFor(this.file), readonly: true, soft_wrap: this.wrap,
      value: text.length > PREVIEW_LIMIT ? text.slice(0, PREVIEW_LIMIT) + "\n… (file truncated)" : text,
      font_family: settings().font_family, font_size: 12, syntax: syntaxColors(theme(), themeName()) });
  }

  // build() for a click, a key or the timer: a failure shows in the preview's place.
  rebuild() {
    try { this.build(); } catch { this.fileError = "Cannot preview this file"; }
  }

  setWrap(on) {
    if (on === this.wrap && !this.fileError) return;
    this.wrap = on; remember("wrap", on); this.rebuild();
  }

  // Picking the view that already shows keeps its editor, and with it the scroll position.
  setRendered(on) {
    if (on === this.rendered && !this.fileError) return;
    this.rendered = on; remember("rendered", on); this.rebuild();
  }

  // A header button; `on` marks the choice in effect.
  pill(id, label, on, tip, t, click) {
    return h_flex().id(id).h(22).px(8).flex_none().items_center().rounded(6).text_size(11).cursor_pointer()
      .text_color(on ? t.foreground : t.dim).when(on, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).tooltip(tip)
      .on_click((_e, cx) => { click(); cx.notify(); }).child(label);
  }

  // What the open file's preview shows, below the header.
  preview(t) {
    if (this.fileError || this.text === null) return div().p(12).text_color(t.dim).child(this.fileError || "Loading file…");
    if (this.showsRendered() && this.markdown) {
      const { front, body } = this.markdown;
      return v_flex().id(`files-rendered-${this.root}/${this.file}`).flex_1().min_h(0).overflow_y_scrollbar().px(16).py(12).gap(12).text_size(13)
        // Front matter keeps its lines, set apart from the document and wrapping like it.
        .when(Boolean(front), el => el.child(v_flex().flex_none().px(10).py(8).gap(2).rounded(8).border_1().border_color(t.border).bg(t.surface).text_size(12).text_color(t.muted)
          .children(front.map(line => div().child(line || " ")))))
        .child(TextView.markdown(`files-markdown-${this.root}/${this.file}`, body).selectable(true));
    }
    return this.code ? Editor.new(this.code).flex_1().min_h(0) : div().p(12).text_color(t.dim).child("Loading file…");
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .child(entry.dir ? svg(`mods/files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    return v_flex().id("files").track_focus(this.handle).size_full().min_h(0).rounded(9).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        // An open file's name takes the title's place and stays whole while its folder gives way,
        // so a narrow panel still says which file this is.
        .when(!this.file, el => el.child(div().font_semibold().child("Files"))
          .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.root?.split(/[\\/]/).pop() ?? "")))
        .when(Boolean(this.file), el => el.child(div().min_w(0).truncate().font_semibold().child(this.file.split("/").pop()))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(this.file.split("/").slice(0, -1).join("/"))))
        .when(Boolean(this.file) && this.text !== null, el => el
          // Rendered and Source are one choice, so they share a track; Wrap is a switch of its own.
          .when(isMarkdown(this.file), el => el.child(h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.surface)
            .child(this.pill("files-rendered", "Rendered", this.rendered, "Show the formatted text", t, () => this.setRendered(true)))
            .child(this.pill("files-source", "Source", !this.rendered, "Show the markdown source", t, () => this.setRendered(false)))))
          .when(!this.showsRendered() && !this.fileError, el => el.child(this.pill("files-wrap", "Wrap", this.wrap, this.wrap ? "Long lines wrap. Click to scroll sideways instead" : "Long lines scroll sideways. Click to wrap them", t, () => this.setWrap(!this.wrap))
            .border_1().border_color(this.wrap ? t.selected : t.border)))))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.preview(t)));
  }
}
