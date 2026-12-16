// Spaces with their agents nested underneath (and sub-agents under those): one sidebar list.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { agents, terminals, spaces, panes, run, theme, shared, setShared, setAgentOrder, openOverlay, layout, updates, nextCommand, focused, exec, home, watchFolder, checking, settings, window } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// "bookmark\tchanges past it\tconflict\tdescription" for the jj repo in cwd; nothing outside one.
const JJ_INFO = String.raw`
j() { jj --ignore-working-copy --no-pager --color never log --no-graph "$@" 2>/dev/null; }
jj --ignore-working-copy root >/dev/null 2>&1 || exit 0
b=$(j -r 'heads(::@ & bookmarks())' -T 'local_bookmarks.map(|b| b.name()).join(" ") ++ "\n"' | head -n1)
n=0
[ -n "$b" ] && n=$(j -r 'heads(::@ & bookmarks())..@ ~ empty()' -T '"x\n"' | wc -l)
c=$(j -r @ -T 'if(conflict, "1", "0")')
d=$(j -r 'coalesce(@ ~ (empty() & description(exact:"")), @-)' -T 'description.first_line()' | head -n1)
printf '%s\t%s\t%s\t%s\n' "$b" "$n" "$c" "$d"`;

const LASER = "#ff3b6b", BOLT = 11, LANE = 12;

const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

const PALETTE = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
// Sub-agents without a pane report raw states; they're never "done" on their own.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class SpaceTree extends View {
  init(_props, cx) {
    this.folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]"));
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.nav = [];
    this.cur = null;
    this.names = new Map();
    this.zapSeen = null;
    this.zap = null;
    this.jj = new Map();
    if (!checking()) { this.watchNames(cx); this.watchJj(cx); }
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c !== "focus") continue;
        const f = focused();
        const here = [`pn-${f?.pane}`, `space-${f?.space}`].find((id) => this.nav.some((n) => n.id === id));
        if (!this.nav.some((n) => n.id === this.cur)) this.cur = here ?? this.nav[0]?.id ?? null;
        else if (here) this.cur = here;
        this.handle.focus();
        this.reveal();
        cx.notify();
      }
    });
  }


  // Claude session id -> peer messaging name (e.g. "wes-38"), from ~/.claude/sessions/<pid>.json.
  watchNames(cx) {
    const dir = `${home()}/.claude/sessions`;
    const load = async () => {
      const r = await exec("sh", ["-c", 'for f in "$1"/*.json; do cat "$f"; echo; done', "sh", dir]).catch(() => null);
      const m = new Map();
      for (const line of r?.stdout.split("\n") ?? []) {
        try { const j = JSON.parse(line); if (j.sessionId && j.name) m.set(j.sessionId, j.name); } catch {}
      }
      const same = m.size === this.names.size && [...m].every(([k, v]) => this.names.get(k) === v);
      this.names = m;
      return !same;
    };
    cx.spawn(async (cx) => {
      for (;;) {
        const w = watchFolder(dir);
        if (await load()) cx.notify();
        await w;
      }
    });
  }

  // Per space folder: nearest jj bookmark, changes past it, conflict on @, and what @ is about.
  watchJj(cx) {
    const poll = async () => {
      const next = new Map();
      const seen = new Set();
      for (const sp of spaces()) {
        const key = this.jjKey(sp), dir = key.slice(key.indexOf(":") + 1);
        if (!dir || seen.has(key)) continue;
        seen.add(key);
        const r = await exec("sh", ["-c", JJ_INFO], { cwd: dir, on: sp.machine, timeout: 10000 }).catch(() => null);
        const line = r?.stdout.replace(/\n+$/, "");
        if (!line) continue;
        const [bookmark, n, conflict, desc] = line.split("\t");
        next.set(key, { bookmark, past: Number(n) || 0, conflict: conflict === "1", desc });
      }
      const same = next.size === this.jj.size && [...next].every(([k, v]) => JSON.stringify(this.jj.get(k)) === JSON.stringify(v));
      this.jj = next;
      return !same;
    };
    cx.timer.every(5000, (cx) => {
      if (window()?.visible === false || Date.now() - (this.polledAt ?? 0) < 4000) return;
      this.polledAt = Date.now();
      cx.spawn(async (cx) => { if (await poll()) cx.notify(); });
    });
    cx.spawn(async (cx) => { if (await poll()) cx.notify(); });
  }

  // The space's first terminal's live folder, as Herdr names spaces; space.folder follows focus.
  jjKey(s) {
    const ps = panes();
    const dir = s.tabs.map((tab) => ps.find((p) => p.tab === tab.id && p.cwd)?.cwd).find(Boolean) ?? s.folder;
    return `${s.machine ?? ""}:${(dir ?? "").replace(/ \(deleted\)$/, "")}`;
  }

  jjLabel(s, t) {
    const j = this.jj.get(this.jjKey(s));
    if (!j) return null;
    const text = j.bookmark ? (j.past ? `${j.bookmark} +${j.past}` : j.bookmark) : j.desc;
    if (!text && !j.conflict) return null;
    return h_flex().min_w(0).gap(3).items_center().text_size(11).text_color(t.dim)
      .when(j.conflict, (el) => el.child(div().size(6).flex_none().rounded_full().bg(t.blocked)))
      .when(Boolean(j.bookmark), (el) => el.child(svg("mods/workspace-chrome/git-branch.svg").size(10).flex_none()))
      .when(Boolean(text), (el) => el.child(div().min_w(0).truncate().when(!j.bookmark, (d) => d.italic()).child(text)));
  }

  // Short handle for a terminal's session: the shortest unique start (2+ chars) of its session id; `peer <tag>` resolves it.
  tag(term) {
    const id = this.labels.get(term)?.["claude.session"];
    if (!id) return null;
    const ids = [...this.names.keys()].filter((k) => k !== id);
    let n = 2;
    while (n < id.length && ids.some((k) => k.startsWith(id.slice(0, n)))) n++;
    return id.slice(0, n);
  }

  // A SendMessage from one session to another (label claude.zap="<to>|<ms>", set by zap-hook.sh) plays once.
  detectZap(all, cx) {
    const fresh = this.zapSeen === null;
    this.zapSeen ??= new Map();
    for (const x of all) {
      const v = x.labels?.["claude.zap"];
      if (!v || this.zapSeen.get(x.address) === v) continue;
      this.zapSeen.set(x.address, v);
      const [to, ms] = v.split("|");
      if (fresh || Date.now() - Number(ms) > 10000) continue;
      const sid = [...this.names].find(([, n]) => n === to)?.[0];
      const dest = all.find((y) => sid && y.labels?.["claude.session"] === sid);
      const a = this.rowAt(x), b = dest && this.rowAt(dest);
      if (!a || !b || a.y === b.y) continue;
      this.playZap(a, b, cx);
    }
  }

  rowAt(term) {
    const id = this.rowOf.get(term.address) ?? `space-${term.labels?.["herdr.space"]}`;
    let y = 10;
    for (const n of this.nav) {
      if (n.id === id) return { y };
      y += n.h + 1;
    }
    return null;
  }

  playZap(from, to, cx) {
    const key = (this.zap?.key ?? 0) + 1;
    const travel = Math.max(400, Math.min(1000, Math.abs(to.y - from.y) * 2.6));
    this.zap = { key, from, to, travel, phase: 0 };
    const step = (ms, phase) => cx.timer.after(ms, (cx) => {
      if (this.zap?.key !== key) return;
      if (phase === null) this.zap = null; else this.zap.phase = phase;
      cx.notify();
    });
    const fire = 1550, hit = fire + travel, jump = hit + 650;
    [30, 450, 700, 950, 1200, fire, hit, jump, jump + 200].forEach((ms, i) => step(ms, i + 1));
    step(jump + 900, null);
  }

  zapLayer(t) {
    const { key, from, to, travel, phase } = this.zap;
    const up = to.y < from.y;
    const clipTop = from.y - 6, clipH = 28, stand = 12;
    const ease = (duration, easing = "ease-out") => ({ duration, easing });
    const [pose, local, motion] = [
      ["grab", stand + 4, 1], ["grab", stand, ease(160)], ["pull", stand + 1.5, ease(200)], ["push", stand, ease(220)],
      ["knee", stand, ease(200)], ["climb", stand, 1], [up ? "up" : "down", stand, 1], [up ? "up" : "down", stand, 1],
      ["climb", stand - 7, ease(200)], ["climb", clipH + 1, ease(300, "ease-in")],
    ][phase];
    const handY = clipTop + stand + (up ? 2 : 11.5);
    const hit = to.y + 14, fired = phase >= 6;
    const bolt = (w, color) => div().id(`zap-bolt-${w}-${key}`).absolute().left(LANE - w / 2).w(w).rounded(w).bg(color)
      .top(fired ? hit - BOLT / 2 : up ? handY - BOLT : handY).transition("top", { duration: travel, easing: "linear" })
      .h(fired ? 0 : BOLT).transition("height", { duration: 120, delay: travel, easing: "linear" })
      .opacity(fired ? 1 : 0).transition("opacity", { duration: 1 });
    return [
      div().id(`zap-flash-${key}`).absolute().left(8).right(8).top(to.y).h(28).bg(LASER)
        .opacity(phase === 7 ? 0.3 : 0).transition("opacity", { duration: phase === 7 ? 120 : 700, easing: "ease-out" }),
      bolt(6, LASER + "55"), bolt(2.5, "#ffd6de"),
      div().id(`zap-clip-${key}`).absolute().left(LANE - 8).w(20).top(clipTop).h(clipH).overflow_hidden()
        .child(svg(`mods/space-tree/stick-${pose}.svg`).id(`zap-man-${key}`).absolute().w(14).h(24).text_color(t.foreground)
          .left(phase === 6 ? 7 : 5).spring("left", { response: 260, damping: 0.4 })
          .top(local).transition("top", motion)),
      div().id(`zap-wall-${key}`).absolute().left(LANE - 7).w(16).h(1.5).rounded(1).bg(t.muted).top(clipTop + clipH)
        .opacity(phase >= 1 && phase <= 8 ? 1 : 0).transition("opacity", { duration: 250, delay: phase === 9 ? 300 : 0, easing: "ease-out" }),
    ];
  }

  // One entry per direct child of the tree, in order, so its index is the child index.
  item(id, act, fold, h = 28) {
    this.nav.push({ id, act, fold, h, space: this.space });
    return id;
  }

  mark(el, id, t) {
    const on = id === this.cur && this.handle.is_focused();
    return el.border(1).border_color(on ? t.accent : "#00000000");
  }

  reveal() {
    const i = this.nav.findIndex((n) => n.id === this.cur);
    if (i >= 0) this.scroll.scroll_to_item(i);
  }

  key(e, cx) {
    const k = e.keystroke;
    let i = this.nav.findIndex((n) => n.id === this.cur);
    const n = this.nav[i];
    const go = (j) => { const c = this.nav[Math.max(0, Math.min(this.nav.length - 1, j))]; if (c) this.cur = c.id; };
    if (k === "j" || k === "down") go(i + 1);
    else if (k === "k" || k === "up") go(i - 1);
    else if (k === "g" || k === "home") go(0);
    else if (k === "shift-g" || k === "end") go(this.nav.length - 1);
    else if (k === "enter" || k === "space") { n?.act(); return; }
    else if (k === "l" || k === "right") { if (n?.fold && this.folded.has(n.space)) this.toggle(n.space, cx); else go(i + 1); }
    else if (k === "h" || k === "left") {
      if (n?.fold && !this.folded.has(n.space)) this.toggle(n.space, cx);
      else if (n?.space && !n.fold) this.cur = `space-${n.space}`;
    }
    else if (k === "?" || k === "shift-?" || k === "shift-/") { run("mod.open", { name: "nav-keys" }); return; }
    else if (k === "escape") { run("pane.go", { direction: "right" }); return; }
    else return;
    cx.stop_propagation();
    this.reveal();
    cx.notify();
  }

  toggle(id, cx) {
    this.folded.has(id) ? this.folded.delete(id) : this.folded.add(id);
    localStorage.setItem("folded", JSON.stringify([...this.folded]));
    cx.notify();
  }

  // Keeps shared("space.colors") filled, since the spaces mod (which normally does it) isn't shown.
  colors(sp) {
    const old = shared("space.colors") ?? {};
    const ids = new Set(sp.map((s) => s.id));
    const kept = Object.fromEntries(Object.entries(old).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(old).length;
    for (const s of sp) {
      if (kept[s.id] || s.name === "~") continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[s.id] = PALETTE.reduce((best, c) => (uses(c) < uses(best) ? c : best));
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    return kept;
  }

  // Live sub-agents of `addr`, depth first, with their tree lines.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [{ t: k, lines: [...lead, last ? "└" : "├"] }, ...this.tree(all, k.address, [...lead, last ? "" : "│"])];
    });
  }

  status(t, st, small = false) {
    if (st === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (st === "blocked" && small) return div().size(14).flex_none().bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (st === "blocked") return div().flex_none().px(6).h(18).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    if (st === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    if (st === "done") return div().size(7).mx(3).flex_none().rounded(4).bg(t.done);
    return div().size(7).mx(3).flex_none();
  }

  spaceRow(s, t, mine, cx) {
    const open = !this.folded.has(s.id);
    const jj = this.jjLabel(s, t);
    const id = this.item(`space-${s.id}`, () => run("space.select", { id: s.id }), mine.length > 0, 30);
    return this.mark(h_flex(), id, t)
      .id(id)
      .pl(14)
      .pr(8)
      .h(30)
      .flex_none()
      .gap(9)
      .items_center()
      
      .when(s.active, (el) => el.bg(t.selected))
      .when(!s.active, (el) => el.hover((st) => st.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => run("space.select", { id: s.id }))
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: s.id } } }))
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().flex_none().text_size(13.5).font_family("Inter").font_bold().text_color(t.foreground).child(s.name.length > 14 ? `${s.name.slice(0, 13).trimEnd()}…` : s.name))
        .when(Boolean(jj), (el) => el.child(jj))
        .when(!jj && Boolean(s.branch), (el) => el.child(
          h_flex().min_w(0).gap(3).items_center().text_size(11).text_color(t.dim)
            .child(svg("mods/workspace-chrome/git-branch.svg").size(10).flex_none())
            .child(div().min_w(0).truncate().child(s.branch)))))
      .when(Boolean(s.machine), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(s.machine)))
      .when(!open && Boolean(s.status) && s.status !== "idle", (el) => el.child(this.status(t, s.status, true)))
      .when(mine.length > 0, (el) => el.child(
        div().id(`fold-${s.id}`).flex_none().h(18).px(3).gap(3).flex().items_center().text_size(11).text_color(t.dim)
          .hover((st) => st.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(s.id, cx); })
          .when(!open, (el) => el.child(String(mine.length)))
          .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())));
  }

  subRow(s, t, depth = 1) {
    const k = s.t;
    const pic = icon(k.program, 13, t.foreground);
    const open = () => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : run("terminal.peek", { terminal: k.address }));
    const id = this.item(`sub-${k.address}`, open, false, 26);
    this.rowOf.set(k.address, id);
    return this.mark(h_flex(), id, t)
      .id(id)
      .pl(22 + depth * 16)
      .pr(8)
      .h(26)
      .flex_none()
      .items_center()
      
      .text_size(12)
      .hover((st) => st.bg(t.hover))
      .on_click(open)
      .children(s.lines.map((l) => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", (el) => el.border_b(1.5))))
      .when(Boolean(pic), (el) => el.child(div().mr(7).child(pic)))
      .child(div().flex_1().truncate().text_color(t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, kidStatus(k, this.listed), true));
  }

  // An agent's own title, else its program; a shell's title, else program and folder.
  paneLabel(p) {
    if (!p.terminal) return p.title || p.mod;
    const title = clean(p.title);
    const useful = title && title !== p.program?.name && title !== p.terminal && !/^[~/]/.test(title) && !title.includes("@");
    if (useful) return title;
    const dir = p.cwd ? p.cwd.replace(/\/+$/, "").split("/").pop() || "/" : "";
    return p.program?.agent || !dir ? p.program?.name ?? "terminal" : `${p.program?.name ?? "terminal"} · ${dir}`;
  }

  // Label herdr.progress="<0..1>|<text>|<failed>", set by the progress script or gtest-progress.py.
  progress(term) {
    const [share, text, failed] = (this.labels.get(term)?.["herdr.progress"] ?? "").split("|");
    return text ? { share: Math.max(0, Math.min(1, Number(share) || 0)), text, failed: Number(failed) > 0 } : null;
  }

  progressBar(id, p, inset, t) {
    return div().absolute().left(inset).right(8).bottom(0).h(3).rounded(2).overflow_hidden().bg(t.input)
      .child(div().id(`bar-${id}`).h(3).rounded(2).bg(p.failed ? t.blocked : t.done)
        .w(`${p.share * 100}%`).transition("width", { duration: 400, easing: "ease-out" }));
  }

  row(id, depth, t, { on, pic, label, st, dim, click, right, dbl, tag, progress }) {
    this.item(id, click);
    return this.mark(h_flex(), id, t).id(id).relative().pl(14 + depth * 16).pr(8).h(28).flex_none().gap(8).items_center().text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); if (dbl && e.click_count === 2) dbl(); })
      .on_click(click)
      .when(Boolean(right), (el) => el.on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); right(); }))
      .child(h_flex().w(15).flex_none().justify_center().when(Boolean(pic), (el) => el.child(pic)))
      .when(Boolean(tag), (el) => el.child(div().flex_none().text_size(11).font_family(settings().font_family ?? "JetBrains Mono").text_color(t.dim).child(`[${tag}]`)))
      .child(div().flex_1().min_w(0).truncate().text_color(dim ? t.muted : t.foreground).child(label))
      .when(Boolean(progress), (el) => el.child(div().flex_none().text_size(11).text_color(progress.failed ? t.blocked : t.dim).child(progress.text)))
      .child(this.status(t, st))
      .when(Boolean(progress), (el) => el.child(this.progressBar(id, progress, 37 + depth * 16, t)));
  }

  tabRows(s, tab, t, all, order) {
    const mine = panes().filter((p) => p.tab === tab.id);
    const shown = s.active && tab.active;
    const menu = () => openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: tab.id, space: s.id } } });
    const rename = () => run("tab.rename", { id: tab.id });
    const paneRow = (p, depth, extra) => {
      if (p.status) order.push(p.terminal);
      if (p.terminal) this.rowOf.set(p.terminal, `pn-${p.pane}`);
      return [
        this.row(`pn-${p.pane}`, depth, t, {
          on: shown && (mine.length === 1 || p.focused), pic: icon(p.program, 15, t.foreground),
          label: p.zoomed ? `${this.paneLabel(p)}  Z` : this.paneLabel(p), st: p.status,
          dim: !shown && (!p.status || p.status === "idle"), tag: p.terminal && this.tag(p.terminal),
          progress: p.terminal && this.progress(p.terminal),
          click: () => run("pane.focus", { pane: p.pane }), ...extra,
        }),
        ...(p.terminal ? this.tree(all, p.terminal).map((k) => this.subRow(k, t, depth)) : []),
      ];
    };
    if (mine.length === 1) return paneRow(mine[0], 1, { on: shown, right: menu, dbl: rename, ...(tab.named ? { label: tab.name } : {}) });
    return [
      this.row(`tb-${tab.id}`, 1, t, {
        on: false, pic: svg("mods/workspace-chrome/layers.svg").size(13).text_color(t.dim),
        label: tab.named ? tab.name : `Tab ${tab.index}`, st: null, dim: !shown,
        click: () => run("pane.focus", { pane: (mine.find((p) => p.focused) ?? mine[0])?.pane }), right: menu, dbl: rename,
      }),
      ...mine.flatMap((p) => paneRow(p, 2, {})),
    ];
  }

  compact(s, i, t) {
    const id = this.item(`space-${s.id}`, () => run("space.select", { id: s.id }));
    return h_flex().flex_none().justify_center().child(this.mark(h_flex(), id, t)
      .id(id)
      .relative()
      .w(32)
      .h(26)
      
      .justify_center()
      .items_center()
      .when(s.active, (el) => el.bg(t.selected))
      .when(!s.active, (el) => el.hover((st) => st.bg(t.hover)))
      .on_click(() => run("space.select", { id: s.id }))
      .child(div().text_color(s.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(t[s.status] ?? t.dim).child(s.status === "blocked" || s.status === "done" ? "●" : "·")));
  }

  render(cx) {
    const t = theme();
    const sp = spaces();
    this.colors(sp);
    const collapsed = narrow();
    const list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.labels = new Map(all.map((x) => [x.address, x.labels ?? {}]));
    // Sub-agents that also have a pane would otherwise appear twice.
    const nested = new Set(list.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));
    const top = list.filter((a) => !nested.has(a.address));

    const order = [];
    this.nav = [];
    this.rowOf = new Map();
    this.space = null;
    const rows = collapsed
      ? sp.map((s, i) => this.compact(s, i, t))
      : sp.flatMap((s) => {
          this.space = s.id;
          const head = this.spaceRow(s, t, s.tabs, cx);
          if (this.folded.has(s.id)) return [head];
          return [head, ...s.tabs.flatMap((tab) => this.tabRows(s, tab, t, all, order)),
            ...(s.active ? [this.row(`tab-new-${s.id}`, 1, t, {
              pic: svg("mods/workspace-chrome/plus.svg").size(12).text_color(t.dim), label: "New tab", dim: true,
              click: () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }),
            })] : [])];
        });
    this.space = null;
    const newSpace = this.item("space-new", () => run("space.new"));
    if (this.cur && !this.nav.some((n) => n.id === this.cur)) this.cur = this.nav[0]?.id ?? null;
    if (!collapsed) this.detectZap(all, cx);
    setAgentOrder([...order, ...top.filter((a) => !order.includes(a.address)).map((a) => a.address)]);

    return v_flex().id("space-tree").size_full().min_h(0).bg(t.chrome).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .child(v_flex().id("tree").relative().track_scroll(this.scroll).flex_1().min_h(0).px(collapsed ? 0 : 8).pt(10).pb(14).gap(1).overflow_y_scrollbar().mode("always").children(rows)
        .child(this.mark(h_flex(), newSpace, t).id(newSpace).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).h(28).mt(4).px(collapsed ? 0 : 8).gap(9).items_center().text_color(t.dim)
          .when(collapsed, (el) => el.w(32).justify_center())
          .hover((st) => st.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new"))
          .child(h_flex().size(18).flex_none().items_center().justify_center().child(svg("mods/workspace-chrome/plus.svg").size(13)))
          .when(!collapsed, (el) => el.child("New space")))
        .when(Boolean(this.zap) && !collapsed, (el) => el.children(this.zapLayer(t))))
      .child(h_flex().flex_none().h(34).px(collapsed ? 0 : 10).items_center().when(collapsed, (el) => el.justify_center()).when(!collapsed, (el) => el.justify_end())
        .child(h_flex().id("more").size(26).items_center().justify_center().text_color(t.dim).relative()
          .hover((st) => st.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => openOverlay({ mod: "more-menu", kind: "popup" }))
          .child("⋯")
          .when(Boolean(updates().app.ready), (el) => el.child(div().absolute().top(4).right(4).size(5).rounded_full().bg(t.accent)))));
  }
}
