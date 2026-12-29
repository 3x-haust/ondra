import { createEffect, createMemo, createResource, createSignal, For, type JSX, lazy, Match, on, Show, Suspense, Switch } from "solid-js";
import type { Task } from "../state/types";
import { openChanges, panelFile, previewFile, previewPath, previewPlace, setPanelFile, setPanelTab, toast } from "../state/ui";
import { Markdown } from "./Markdown";
import { expand } from "../engine/rpc";
import { pdfSrc, type GitChanges } from "../lib/native";
import { changesIn, farError, grepFiles, HostCtx, listFiles, localCopy, pageSrcOf, pageTooBig, readText, srcOf, tooBig, writeText, type Cut, type Where } from "../engine/far";
import { taskById } from "../state/store";
import { splitProjectId } from "../state/mirror";
import { Fold } from "./Fold";
import { openImage } from "./Lightbox";
import { Icon } from "./Icon";
import { GlyphMark } from "../views/Sidebar";
import { langOf, tokenize } from "./highlight";
import { t as tr } from "../i18n";
import { chordLabel, primaryChord, withHint } from "../lib/shortcuts";
import { discarded, rememberDiff } from "../state/progress";

import { parsePatch, type DiffFile, type Line } from "./diffModel";
import { CodeText, useToks, Woven } from "./Woven";
import { openMenuAt, type MenuEntry } from "./taskMenu";
import { FileBar } from "./FileBar";
import { Empty, Seg } from "./kit";
export { parsePatch, type DiffFile, type Line };

const split = (p: string) => {
  const i = p.lastIndexOf("/");
  return i < 0 ? ["", p] : [p.slice(0, i + 1), p.slice(i + 1)];
};

export function useChanges(t: () => Task, enabled: () => boolean = () => true) {
  const [data, { refetch }] = createResource(
    () => enabled() && ([expand(t().cwd), t().worktree?.state === "open" ? t().worktree!.base : undefined, t().host] as const),
    ([cwd, base, host]): Promise<GitChanges & Cut> =>
      changesIn(host, cwd, base).catch((e) => {
        if (!host) throw e;
        return { isRepo: false, branch: null, files: [], patch: "", error: farError(e) };
      }),
  );
  createEffect(on(() => t().entries.filter((e) => e.kind === "tool" && e.tool.endedAt).length, () => refetch(), { defer: true }));
  createEffect(() => {
    const d = data();
    if (d?.isRepo) rememberDiff(t(), d.files);
  });
  return [data, refetch] as const;
}

export function DiffCard(props: { f: DiffFile; root: string; open: boolean; toggle: () => void; ref?: (el: HTMLElement) => void; annot?: (l: Line) => JSX.Element | undefined; pick?: (l: Line) => void; remote?: boolean; badge?: JSX.Element; big?: () => void }) {
  const [dir, name] = split(props.f.path);
  const big = () => props.f.add + props.f.del > 600;
  const [force, setForce] = createSignal(false);
  const toks = useToks(() => props.open && !props.f.binary && props.f.hunks.map((h) => h.lines), () => props.f.path);
  const fresh = () => props.f.status === "A";
  return (
    <section class="dv-file" classList={{ open: props.open, gone: props.f.status === "D" }} ref={props.ref}>
      <header class="dv-head" onClick={props.toggle}>
        <Icon name="chevron" size={12} class="chev" />
        <span class="dv-path" title={props.f.path}>
          <span class="dv-dir">{dir}</span>
          <span class="dv-name">{name}</span>
        </span>
        {props.badge}
        <span class="dv-count">
          <Show when={props.f.add}><span class="add">+{props.f.add}</span></Show>
          <Show when={props.f.del}><span class="del">−{props.f.del}</span></Show>
        </span>
        <span class="dv-acts">
          <Show when={props.big}>
            {(open) => (
              <button
                class="dv-open"
                title={tr("편집하기")}
                aria-label={tr("편집하기")}
                onClick={(e) => {
                  e.stopPropagation();
                  open()();
                }}
              >
                <Icon name="pencil" size={13} />
              </button>
            )}
          </Show>
          <Show when={!props.remote}>
            <button
              class="dv-open"
              title={tr("파일 보기")}
              onClick={(e) => {
                e.stopPropagation();
                setPanelTab("files");
                setPanelFile({ path: props.f.path, mode: "file", n: Date.now() });
              }}
            >
              <Icon name="file" size={14} />
            </button>
          </Show>
        </span>
      </header>
      <Fold open={props.open}>
        <div class="dv-body">
          <Show
            when={!props.f.binary}
            fallback={<div class="dv-note">{tr("바이너리 파일")}</div>}
          >
            <Show
              when={!big() || force()}
              fallback={
                <button class="dv-note link-btn" onClick={() => setForce(true)}>
                  {tr("{n}줄 변경 · 펼치기", { n: props.f.add + props.f.del })}
                </button>
              }
            >
              <For each={props.f.hunks}>
                {(h, i) => (
                  <>
                    <Show when={i()}><div class="dv-gap">⋯</div></Show>
                    <Woven lines={h.lines} toks={toks()?.[i()]} fresh={fresh()} annot={props.annot} pick={props.pick} />
                  </>
                )}
              </For>
            </Show>
          </Show>
        </div>
      </Fold>
    </section>
  );
}

export function ChangesPane(props: { t: Task; top?: any }) {
  const [data, refetch] = useChanges(() => props.t);
  const files = createMemo(() => parsePatch(data()?.patch ?? ""));
  const [closed, setClosed] = createSignal<Set<string>>(new Set());
  const isOpen = (p: string) => !closed().has(p);
  const toggle = (p: string) =>
    setClosed((s) => {
      const n = new Set(s);
      n.has(p) ? n.delete(p) : n.add(p);
      return n;
    });
  const allOpen = () => files().every((f) => isOpen(f.path));
  const refs = new Map<string, HTMLElement>();
  createEffect(
    on([panelFile, files, data], ([pf]) => {
      if (!pf || pf.mode !== "diff") return;
      const f = files().find((x) => x.path === pf.path || pf.path.endsWith(`/${x.path}`) || x.path.endsWith(pf.path));
      if (!f) return void (data() && pf.path.startsWith("/") && previewFile(pf.path));
      setClosed((s) => {
        const n = new Set(s);
        n.delete(f.path);
        return n;
      });
      queueMicrotask(() => refs.get(f.path)?.scrollIntoView({ block: "start", behavior: "smooth" }));
    }),
  );
  const barItems = (): MenuEntry[] => [
    ...(files().length ? [{ id: "fold", label: allOpen() ? tr("모두 접기") : tr("모두 펼치기"), icon: "fold", run: () => void setClosed(allOpen() ? new Set(files().map((f) => f.path)) : new Set<string>()) }] : []),
    { id: "again", label: tr("새로고침"), icon: "refresh", run: () => void refetch() },
  ];
  return (
    <div class="review">
      {props.top}
      <Show when={!discarded(props.t)}>
      <Show when={data()} fallback={<Empty />}>
        {(d) => (
          <Show when={d().isRepo} fallback={<WrittenFiles t={props.t} />}>
            <div class="rv-bar">
              <span class="rv-count">{tr("파일 {n}개", { n: d().files.length })}</span>
              <Show when={d().cut}><span class="rv-cut muted" title={tr("앞부분만 표시")}>{tr("일부만")}</span></Show>
              <span class="spacer" />
              <Show when={files().length}>
                <button class="btn ghost sm rv-edit" title={withHint(tr("편집하기"), "changesEditor")} onClick={() => openChanges(props.t.id)}><Icon name="pencil" size={14} />{tr("편집하기")}</button>
              </Show>
              <button class="icon-btn sm" title={tr("더 보기")} aria-label={tr("더 보기")} aria-haspopup="menu" onClick={(e) => openMenuAt("rv", barItems, e.currentTarget.getBoundingClientRect(), e.detail === 0)}><Icon name="more" size={14} /></button>
            </div>
            <Show when={files().length} fallback={<Empty>{tr("변경 없음")}</Empty>}>
              <div class="rv-files">
                <For each={files()}>
                  {(f) => <DiffCard f={f} root={expand(props.t.cwd)} open={isOpen(f.path)} toggle={() => toggle(f.path)} ref={(el) => refs.set(f.path, el)} big={() => openChanges(props.t.id, f.path)} />}
                </For>
              </div>
            </Show>
          </Show>
        )}
      </Show>
      </Show>
    </div>
  );
}

function WrittenFiles(props: { t: Task }) {
  const files = createMemo(() => {
    const m = new Map<string, { path: string; add: number; del: number; note?: boolean }>();
    for (const e of props.t.entries) {
      if (e.kind !== "tool" || (e.tool.kind !== "edit" && e.tool.kind !== "write") || e.tool.ok === false || e.tool.note) continue;
      const path = (e.tool.detail ?? "").split("\n")[0];
      const cur = m.get(path) ?? { path, add: 0, del: 0, note: e.tool.note };
      cur.add += e.tool.add ?? 0;
      cur.del += e.tool.del ?? 0;
      m.set(path, cur);
    }
    return [...m.values()];
  });
  return (
    <Show when={files().length} fallback={<Empty>{tr("변경 없음")}</Empty>}>
      <div class="rv-bar"><span class="rv-count">{tr("작업이 쓴 파일 {n}개", { n: files().length })}</span></div>
      <div class="written">
        <For each={files()}>
          {(f) => (
            <button class="written-row" onClick={() => previewFile(f.path)} title={f.path}>
              <Icon name={f.note ? "memory" : "file"} size={14} class="muted" />
              <span class="written-name">{f.path.split("/").pop()}</span>
              <span class="written-dir">{f.path.split("/").slice(-3, -1).join("/")}</span>
              <span class="spacer" />
              <span class="add">+{f.add}</span>
              <Show when={f.del}><span class="del">−{f.del}</span></Show>
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}

function previewHost(): Where {
  if (!previewPath()) return undefined;
  const at = previewPlace() ?? "";
  return at.startsWith("main~") ? splitProjectId(at.slice(5))?.host : taskById(at)?.host;
}

export function PreviewPane() {
  const path = () => previewPath();
  const host = () => previewHost();
  const full = () => expand(path() ?? "");
  const kind = () => {
    const p = full().toLowerCase();
    return /\.(html?|pdf)$/.test(p) ? "page" : IMG.test(p) ? "image" : /\.(mp4|mov|webm)$/.test(p) ? "video" : /\.(md|markdown)$/.test(p) ? "md" : "code";
  };
  const [md] = createResource(() => (kind() === "md" ? ([full(), host()] as const) : false), ([p, h]) => readText(h, p).then((r) => r.text ?? "").catch(() => ""));
  const here = () => (host() ? localCopy(full(), host()) : full());
  const pdf = () => /\.pdf$/i.test(full());
  const dir = () => full().split("/").slice(0, -1).join("/");
  const name = () => full().split("/").pop() ?? "";
  const root = createMemo(() => {
    const cwd = expand(taskById(previewPlace() ?? "")?.cwd ?? "");
    return cwd && full().startsWith(`${cwd}/`) ? cwd : dir();
  });
  const rel = () => full().slice(root().length + 1);
  const [around, { refetch }] = createResource(() => treeOn() && !!path() && ([root(), host()] as const), ([r, h]) => listFiles(h, r).catch(() => [] as string[]));
  return (
    <Show when={path()} fallback={<Empty>{tr("미리 볼 파일 없음")}</Empty>}>
      <Beside list={<FileList root={root()} host={host()} list={around()} at={rel()} pick={(p) => previewFile(`${root()}/${p}`)} refetch={() => void refetch()} />}>
      <div class="pv">
        <Show when={kind() !== "code"}>
          <FileBar root={root()} path={rel()} host={host()} tree={treeButton}>
            <Show when={kind() === "image"}>
              <button class="icon-btn sm" title={tr("크게 보기")} aria-label={tr("크게 보기")} onClick={() => openImage(full(), [full()], host())}><Icon name="zoom" size={16} /></button>
            </Show>
          </FileBar>
        </Show>
        <div class="pv-body">
          <Switch>
            <Match when={kind() !== "code" && kind() !== "md" && (tooBig(full(), host()) || (kind() === "page" && pageTooBig(full(), host())))}><Empty>{tr("파일이 너무 커서 그 기기에서 가져오지 않았어요")}</Empty></Match>
            <Match when={kind() === "page"}>
              <Show when={pdf()} fallback={
                <Show when={pageSrcOf(full(), host())} fallback={<Empty />}>
                  {(src) => <iframe class="aframe" sandbox="allow-scripts allow-popups allow-forms" src={src()} />}
                </Show>
              }>
                <Show when={here()} fallback={<Empty />}>
                  <iframe class="aframe" src={pdfSrc(here())} title={name()} />
                </Show>
              </Show>
            </Match>
            <Match when={kind() === "image"}><div class="fv-img"><img src={srcOf(full(), host())} alt={name()} onClick={() => openImage(full(), [full()], host())} /></div></Match>
            <Match when={kind() === "video"}><video class="pv-video" src={srcOf(full(), host())} controls /></Match>
            <Match when={kind() === "md"}><div class="pv-md"><HostCtx.Provider value={host}><Markdown text={md() ?? ""} /></HostCtx.Provider></div></Match>
            <Match when={kind() === "code"}><Show when={full()} keyed>{(_) => <Viewer root={root()} path={rel()} host={host()} startDiff={false} tree={treeButton} />}</Show></Match>
          </Switch>
        </div>
      </div>
      </Beside>
    </Show>
  );
}

type Node = { name: string; path: string; dir: boolean; kids: Node[] };
function tree(paths: string[]): Node {
  const root: Node = { name: "", path: "", dir: true, kids: [] };
  for (const p of paths) {
    let cur = root;
    const parts = p.split("/");
    parts.forEach((part, i) => {
      const leaf = i === parts.length - 1;
      let k = cur.kids.find((x) => x.name === part && x.dir === !leaf);
      if (!k) {
        k = { name: part, path: parts.slice(0, i + 1).join("/"), dir: !leaf, kids: [] };
        cur.kids.push(k);
      }
      cur = k;
    });
  }
  const sort = (n: Node) => {
    n.kids.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    n.kids.forEach(sort);
  };
  sort(root);
  return root;
}

const IMG = /\.(png|jpe?g|gif|webp|svg|avif|ico)$/i;
const Editor = lazy(() => import("./Editor").then((m) => ({ default: m.Editor })));

function Viewer(props: { root: string; path: string; host?: Where; changed?: DiffFile; startDiff: boolean; line?: number; tree?: { on: boolean; toggle: () => void } }) {
  const full = () => `${props.root}/${props.path}`;
  const [mode, setMode] = createSignal<"file" | "diff" | "edit">(props.startDiff && props.changed ? "diff" : "file");
  const [dirty, setDirty] = createSignal(false);
  let editor: { save: () => void } | undefined;
  const [text, { refetch }] = createResource(
    () => (IMG.test(props.path) ? null : full()),
    async (p) => {
      try {
        return await readText(props.host, p);
      } catch (e) {
        return { text: null, size: 0, binary: false, error: props.host ? farError(e) : String(e) };
      }
    },
  );
  const lines = () => (text()?.text ?? "").replace(/\n$/, "").split("\n");
  const [fileToks] = createResource(
    () => (text()?.text ? [text()!.text!.replace(/\n$/, ""), props.path] as const : false),
    ([code, path]) => tokenize(code, langOf(path)),
  );
  const name = split(props.path)[1];
  let seen = 0;
  createEffect(() => {
    const m = (text() as { modified?: number } | undefined)?.modified;
    if (m && mode() !== "edit") seen = m;
  });
  const write = async (body: string, force = false): Promise<boolean> => {
    try {
      seen = await writeText(props.host, full(), body, force ? undefined : seen);
      toast(tr("저장했어요"));
      return true;
    } catch (e) {
      if (String(e).includes("CHANGED")) {
        toast(tr("그사이 파일이 바뀌었어요"), "bad", { label: tr("덮어쓰기"), run: () => void write(body, true).then((ok) => ok && setDirty(false)) });
      } else toast(tr("저장하지 못했어요 · {err}", { err: String(e) }), "bad");
      return false;
    }
  };
  const close = () => {
    setDirty(false);
    setMode("file");
    void refetch();
  };
  const leave = () => (dirty() ? toast(tr("저장하지 않은 변경이 있어요"), "info", { label: tr("버리고 닫기"), run: close }) : close());
  return (
    <div class="fv">
      <FileBar root={props.root} path={props.path} host={props.host} dirty={dirty()} tree={props.tree}>
        <Show
          when={mode() === "edit"}
          fallback={
            <>
              <Show when={props.changed}>
                <Seg sm value={mode()} options={[["file", tr("파일")], ["diff", tr("변경|diff")]]} pick={setMode} />
              </Show>
              <Show when={text()?.text != null}>
                <button class="icon-btn sm" title={tr("편집")} aria-label={tr("편집")} onClick={() => setMode("edit")}><Icon name="pencil" size={16} /></button>
              </Show>
            </>
          }
        >
          <button class="btn sm primary" disabled={!dirty()} title={chordLabel(primaryChord("KeyS"))} onClick={() => editor?.save()}>{tr("저장")}</button>
          <button class="btn sm ghost" onClick={leave}>{tr("닫기")}</button>
        </Show>
      </FileBar>
      <div class="fv-body" classList={{ editing: mode() === "edit" }}>
        <Show when={mode() !== "edit"} fallback={
          <Suspense fallback={<Empty />}>
            <Editor path={props.path} text={text()?.text ?? ""} onSave={(b) => write(b)} onDirty={setDirty} ref={(api) => (editor = api)} />
          </Suspense>
        }>
        <Show
          when={mode() === "file"}
          fallback={<DiffCard f={props.changed!} root={props.root} open toggle={() => setMode("file")} />}
        >
          <Show when={!IMG.test(props.path)} fallback={<div class="fv-img"><img src={srcOf(full(), props.host)} alt={name} onClick={() => openImage(full(), [full()], props.host)} /></div>}>
            <Show when={text()} fallback={<Empty />}>
              {(t) => (
                <Show
                  when={t().text !== null}
                  fallback={<Empty>{(t() as any).error ?? (t().binary ? tr("바이너리 파일") : props.host ? tr("파일이 너무 커서 그 기기에서 가져오지 않았어요") : tr("파일이 너무 커요"))}</Empty>}
                >
                  <div class="code" ref={(el) => props.line && queueMicrotask(() => el.querySelector(".code-row.hit")?.scrollIntoView({ block: "center" }))}>
                    <For each={lines()}>
                      {(l, i) => (
                        <div class="code-row" classList={{ hit: props.line === i() + 1 }}>
                          <span class="dv-num">{i() + 1}</span>
                          <CodeText text={l} toks={fileToks()?.[i()]} />
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              )}
            </Show>
          </Show>
        </Show>
        </Show>
      </div>
    </div>
  );
}

function mark(text: string, needle: string): JSX.Element {
  const low = text.toLowerCase();
  const n = needle.toLowerCase();
  const out: JSX.Element[] = [];
  let at = 0;
  for (let i = low.indexOf(n); i >= 0 && n; i = low.indexOf(n, i + n.length)) {
    out.push(text.slice(at, i), <mark>{text.slice(i, i + n.length)}</mark>);
    at = i + n.length;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}

const EMPTY = new Map<string, DiffFile>();
function FileList(props: { root: string; host?: Where; list: string[] | undefined; err?: string; changed?: Map<string, DiffFile>; at?: string; pick: (path: string, line?: number) => void; refetch: () => void }) {
  const list = () => props.list;
  const changed = () => props.changed ?? EMPTY;
  const [q, setQ] = createSignal("");
  const [open, setOpen] = createSignal(new Set((props.at ?? "").split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
  const [inside, setInside] = createSignal(false);
  const [needle, setNeedle] = createSignal("");
  let wait: ReturnType<typeof setTimeout> | undefined;
  const [found] = createResource(
    () => (inside() && needle().trim().length >= 2 ? ([props.root, needle().trim(), props.host] as const) : false),
    ([r, n, h]) => grepFiles(h, r, n).catch(() => []),
  );
  const foundByFile = createMemo(() => {
    const m = new Map<string, { line: number; text: string }[]>();
    for (const h of found() ?? []) m.set(h.path, [...(m.get(h.path) ?? []), h]);
    return [...m];
  });
  const t = createMemo(() => tree(list() ?? []));
  const hits = createMemo(() => {
    const s = q().trim().toLowerCase();
    if (!s) return [];
    return (list() ?? []).filter((p) => p.toLowerCase().includes(s)).slice(0, 300);
  });
  const touched = createMemo(() => {
    const set = new Set<string>();
    for (const p of changed().keys()) {
      const parts = p.split("/");
      for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join("/"));
    }
    return set;
  });
  const toggle = (p: string) =>
    setOpen((s) => {
      const n = new Set(s);
      n.has(p) ? n.delete(p) : n.add(p);
      return n;
    });

  const Row = (rp: { n: Node; depth: number }) => (
    <>
      <button
        class="ft-row"
        classList={{ dir: rp.n.dir, touched: touched().has(rp.n.path), sel: !rp.n.dir && props.at === rp.n.path }}
        style={{ "padding-left": `calc(var(--s-8) + ${rp.depth} * var(--s-16))` }}
        onClick={() => (rp.n.dir ? toggle(rp.n.path) : props.pick(rp.n.path))}
        title={rp.n.path}
      >
        <Show when={rp.n.dir} fallback={<Icon name="file" size={14} class="ft-ic" />}>
          <Icon name="chevron" size={12} class={`ft-ic chev ${open().has(rp.n.path) ? "on" : ""}`} />
        </Show>
        <span class="ft-name">{rp.n.name}</span>
        <Show when={changed().get(rp.n.path)}>{(f) => <span class={`ft-st ${f().status}`}>{f().status}</span>}</Show>
      </button>
      <Show when={rp.n.dir && open().has(rp.n.path)}>
        <For each={rp.n.kids}>{(k) => <Row n={k} depth={rp.depth + 1} />}</For>
      </Show>
    </>
  );

  return (
    <>
      <div class="ft-search">
        <Icon name="search" size={14} />
        <input
          placeholder={inside() ? tr("내용 검색") : tr("파일 검색")}
          value={inside() ? needle() : q()}
          onInput={(e) => {
            const v = e.currentTarget.value;
            if (!inside()) return setQ(v);
            clearTimeout(wait);
            wait = setTimeout(() => setNeedle(v), 250);
          }}
          onKeyDown={(e) => inside() && e.key === "Enter" && (clearTimeout(wait), setNeedle(e.currentTarget.value))}
        />
        <Seg sm class="ft-mode" value={inside()} options={[[false, tr("이름")], [true, tr("내용")]]} pick={setInside} />
        <button class="icon-btn sm" title={tr("새로고침")} onClick={() => props.refetch()}><Icon name="refresh" size={14} /></button>
      </div>
      <Show when={inside()}>
        <div class="ft grep">
          <Show when={needle().trim().length >= 2} fallback={<Empty>{tr("두 글자 이상")}</Empty>}>
            <Show when={!found.loading} fallback={<Empty />}>
              <Show when={foundByFile().length} fallback={<Empty>{tr("결과 없음")}</Empty>}>
                <div class="grep-count">{(found() ?? []).length >= 500 ? tr("500곳 이상") : tr("{n}곳", { n: (found() ?? []).length })} · {tr("파일 {n}개", { n: foundByFile().length })}</div>
                <For each={foundByFile()}>
                  {([path, hits]) => {
                    const [dir, name] = split(path);
                    return (
                      <div class="grep-file">
                        <div class="grep-head" title={path}>
                          <Icon name="file" size={14} class="ft-ic" />
                          <span class="ft-name">{name}</span>
                          <span class="ft-dir">{dir}</span>
                          <span class="grep-n">{hits.length}</span>
                        </div>
                        <For each={hits}>
                          {(h) => (
                            <button class="grep-row" onClick={() => props.pick(path, h.line)}>
                              <span class="dv-num">{h.line}</span>
                              <span class="grep-text">{mark(h.text, needle().trim())}</span>
                            </button>
                          )}
                        </For>
                      </div>
                    );
                  }}
                </For>
              </Show>
            </Show>
          </Show>
        </div>
      </Show>
      <Show when={!inside() && list()} fallback={<Show when={!inside()}><Empty /></Show>}>
        <div class="ft">
          <Show
            when={q().trim()}
            fallback={
              <Show when={t().kids.length} fallback={<Empty>{props.err || tr("파일 없음")}</Empty>}>
                <For each={t().kids}>{(k) => <Row n={k} depth={0} />}</For>
              </Show>
            }
          >
            <Show when={hits().length} fallback={<Empty>{tr("결과 없음")}</Empty>}>
              <For each={hits()}>
                {(p) => {
                  const [dir, name] = split(p);
                  return (
                    <button class="ft-row" classList={{ sel: props.at === p }} onClick={() => props.pick(p)} title={p}>
                      <Icon name="file" size={14} class="ft-ic" />
                      <span class="ft-name">{name}</span>
                      <span class="ft-dir">{dir}</span>
                      <Show when={changed().get(p)}>{(f) => <span class={`ft-st ${f().status}`}>{f().status}</span>}</Show>
                    </button>
                  );
                }}
              </For>
            </Show>
          </Show>
        </div>
      </Show>
    </>
  );
}

const [treeOn, setTreeOn] = createSignal(false);
const treeButton = { get on() { return treeOn(); }, toggle: () => setTreeOn(!treeOn()) };
const Beside = (props: { list: JSX.Element; children: JSX.Element }) => (
  <div class="fs" classList={{ tree: treeOn() }}>
    <div class="fs-main">{props.children}</div>
    <Show when={treeOn()}><aside class="fs-side files">{props.list}</aside></Show>
  </div>
);

export function FilesPane(props: { t: Task }) {
  const root = () => expand(props.t.cwd);
  const host = () => props.t.host;
  const [err, setErr] = createSignal("");
  const [list, { refetch }] = createResource(
    () => [root(), host()] as const,
    ([r, h]) => (setErr(""), listFiles(h, r).catch((e) => (setErr(farError(e)), [] as string[]))),
  );
  const [changes] = useChanges(() => props.t);
  const changed = createMemo(() => new Map(parsePatch(changes()?.patch ?? "").map((f) => [f.path, f])));
  const [sel, setSel] = createSignal<{ path: string; line?: number } | null>(null);
  createEffect(
    on(panelFile, (pf) => {
      if (!pf || pf.mode !== "file") return;
      const all = list() ?? [];
      const path = all.find((p) => p === pf.path || pf.path.endsWith(`/${p}`)) ?? pf.path.replace(`${root()}/`, "");
      setSel({ path });
    }),
  );
  const files = () => <FileList root={root()} host={host()} list={list()} err={err()} changed={changed()} at={sel()?.path} pick={(path, line) => setSel({ path, line })} refetch={() => void refetch()} />;
  return (
    <Show when={sel()} fallback={<div class="files">{files()}</div>}>
      <Beside list={files()}>
        <Show when={sel()} keyed>
          {(s) => <Viewer root={root()} path={s.path} host={host()} changed={changed().get(s.path)} startDiff={false} line={s.line} tree={treeButton} />}
        </Show>
      </Beside>
    </Show>
  );
}

export type { GitChanges };

export function DiscardGlyph(props: { class?: string }) {
  return <GlyphMark g="discarded" class={props.class} />;
}
