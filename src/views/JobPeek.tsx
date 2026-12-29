import { createEffect, createSignal, onCleanup, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { nowText } from "../engine/describe";
import { hostName } from "../engine/hosts";
import { t as tr } from "../i18n";
import { discarded, endTime, taskDiff } from "../state/progress";
import { decisionFor, projectById } from "../state/store";
import type { Project, Task } from "../state/types";
import { ago, compact, soon, taskTitle } from "../ui/bits";
import { Icon } from "../ui/Icon";
import { ctxFor } from "../ui/taskMenu";
import { placePeek, plainLine } from "./peek";
import { tilde } from "./memoryBits";
import { stateMeta } from "./Sidebar";
import { Mark } from "./WorkTabs";

const WAIT = 150;
const WARM = 300;
const LEAVE = 80;
const CROSS = 100;

interface Peek { row: HTMLElement; warm: boolean; touch: boolean; body: () => JSX.Element }

const [shown, setShown] = createSignal<Peek | null>(null);
let timer = 0;
let hiddenAt = -WARM;
let pressed = "";
const spot = (e: PointerEvent) => `${e.clientX},${e.clientY}`;

function hide() {
  clearTimeout(timer);
  if (!shown()) return;
  hiddenAt = performance.now();
  setShown(null);
}

const leave = () => {
  clearTimeout(timer);
  if (shown()) timer = window.setTimeout(hide, LEAVE);
};

function peek(body: () => JSX.Element, touch: boolean, off?: () => boolean) {
  let row: HTMLElement | undefined;
  onCleanup(() => row && shown()?.row === row && hide());
  return {
    onPointerEnter: (e: PointerEvent & { currentTarget: HTMLElement }) => {
      if (e.pointerType === "touch" || e.buttons || ctxFor() || off?.() || spot(e) === pressed) return;
      const el = (row = e.currentTarget);
      const show = (warm: boolean) => el.isConnected && setShown({ row: el, warm, touch, body });
      clearTimeout(timer);
      if (shown()?.touch && shown()!.row !== el) timer = window.setTimeout(() => show(true), CROSS);
      else if (shown() || performance.now() - hiddenAt < WARM) show(true);
      else timer = window.setTimeout(() => show(false), WAIT);
    },
    onPointerLeave: leave,
  };
}

export const peekJob = (job: () => Task, title: () => string = () => taskTitle(job())) => peek(() => <JobCard t={job()} title={title()} />, false);

export interface ProjectPeek { project: Project; jobs: number; waiting: number; reveal: () => void; rename?: () => void }
export const peekProject = (at: () => ProjectPeek, off: () => boolean) => peek(() => <ProjectCard {...at()} />, true, off);

function lastSaid(t: Task): string {
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind === "text" && e.text.trim()) return e.text;
  }
  return "";
}

function lineOf(t: Task): string {
  const ask = decisionFor(t.id)?.question;
  if (ask) return ask;
  if (t.status === "failed") return t.error ?? "";
  if (t.status === "running") return lastSaid(t) || nowText(t.now);
  return t.digest?.line || t.summary || lastSaid(t) || t.ask;
}

function JobCard(props: { t: Task; title: string }) {
  const time = () => (props.t.status === "running" && props.t.startedAt ? compact(soon() - props.t.startedAt) : ago(endTime(props.t)));
  const line = () => plainLine(lineOf(props.t));
  const meta = () => stateMeta(props.t);
  const calls = () => ["ask", "bad", "review"].includes(meta().tone);
  const diff = () => (meta().tone === "review" ? taskDiff(props.t) : { add: 0, del: 0 });
  const project = () => projectById(props.t.project)?.name;
  const branch = () => (props.t.worktree?.state === "open" && !discarded(props.t) ? props.t.worktree.branch : "");
  return (
    <>
      <div class="jp-main">
        <div class="jp-head">
          <b>{props.title}</b>
          <time>{time()}</time>
        </div>
        <Show when={line()}><p>{line()}</p></Show>
      </div>
      <Show when={calls() || project() || branch() || props.t.host}>
        <div class="jp-rows">
          <Show when={calls()}>
            <div>
              <span class="wtab-end"><Mark t={props.t} /></span>
              <span>{meta().text}</span>
              <Show when={diff().add}><span class="add">+{diff().add}</span></Show>
              <Show when={diff().del}><span class="del">−{diff().del}</span></Show>
            </div>
          </Show>
          <Show when={project()}><div><Icon name="folder" size={14} /><span>{project()}</span></div></Show>
          <Show when={branch()}><div><Icon name="branch" size={14} /><span>{branch()}</span></div></Show>
          <Show when={props.t.host}>{(h) => <div><Icon name="monitor" size={14} /><span>{hostName(h())}</span></div>}</Show>
        </div>
      </Show>
    </>
  );
}

function ProjectCard(props: ProjectPeek) {
  const act = (run: () => void) => () => (hide(), run());
  return (
    <div class="jp-proj">
      <div class="jp-item jp-name"><Icon name="folder" size={16} /><b>{props.project.name}</b></div>
      <div class="jp-item"><Icon name="message" size={16} /><span>{tr("작업 {n}개", { n: props.jobs })}</span></div>
      <Show when={props.waiting}>
        <div class="jp-item"><span class="wtab-end"><i class="wtab-dot" data-tone="ask" /></span><span>{tr("확인할 일 {n}", { n: props.waiting })}</span></div>
      </Show>
      <Show when={props.project.host}>{(h) => <div class="jp-item"><Icon name="monitor" size={16} /><span>{props.project.hostName ?? hostName(h())}</span></div>}</Show>
      <hr />
      <button class="jp-item" tabindex="-1" onClick={act(props.reveal)}><Icon name="folderOpen" size={16} /><span>{tilde(props.project.folder)}</span></button>
      <Show when={props.rename}>
        {(run) => (
          <>
            <hr />
            <button class="jp-item" tabindex="-1" onClick={act(run())}><Icon name="pencil" size={16} /><span>{tr("이름 바꾸기")}</span></button>
          </>
        )}
      </Show>
    </div>
  );
}

function Frame(props: { at: Peek }) {
  let el!: HTMLDivElement;
  const place = () => {
    const row = props.at.row.getBoundingClientRect();
    const side = props.at.row.closest(".sidebar")?.getBoundingClientRect() ?? row;
    const p = placePeek({ top: row.top, height: row.height, right: side.right }, el.offsetHeight, window.innerHeight);
    el.style.left = `${p.left}px`;
    el.style.top = `${p.top}px`;
  };
  const watch = new ResizeObserver(place);
  onCleanup(() => watch.disconnect());
  createEffect(() => (place(), watch.observe(el)));
  return (
    <div ref={el} class="job-peek" classList={{ warm: props.at.warm, touch: props.at.touch }} role={props.at.touch ? undefined : "tooltip"} onPointerEnter={() => clearTimeout(timer)} onPointerLeave={leave}>
      {props.at.body()}
    </div>
  );
}

export function JobPeek() {
  const opts = { capture: true, passive: true } as const;
  const press = (e: PointerEvent) => {
    if (e.target instanceof Element && e.target.closest(".job-peek")) return;
    pressed = spot(e);
    hide();
  };
  document.addEventListener("pointerdown", press, opts);
  for (const ev of ["keydown", "wheel"]) document.addEventListener(ev, hide, opts);
  window.addEventListener("scroll", hide, opts);
  window.addEventListener("blur", hide);
  onCleanup(() => {
    document.removeEventListener("pointerdown", press, opts);
    for (const ev of ["keydown", "wheel"]) document.removeEventListener(ev, hide, opts);
    window.removeEventListener("scroll", hide, opts);
    window.removeEventListener("blur", hide);
    hide();
  });
  return (
    <Portal>
      <Show when={shown()}>{(at) => <Frame at={at()} />}</Show>
    </Portal>
  );
}
