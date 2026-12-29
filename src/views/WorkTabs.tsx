import { unseen } from "../state/needs";
import { pullTitle } from "../state/pulls";
import { issueRow, isIssue } from "../state/issues";
import { createMemo, createRoot, createSignal, onCleanup, Show } from "solid-js";
import { blankPane, goMain, sidebarAway, openTask, openView, setView, stepView, workTab, workTabs, type PaneState, type View, type WorkTab } from "../state/ui";
import * as L from "../state/layout";
import { agentName } from "../state/agentName";
import { devices } from "../state/devices";
import { projectById, state, taskById } from "../state/store";
import type { Task } from "../state/types";
import { taskTitle } from "../ui/bits";
import { withHint } from "../lib/shortcuts";
import { Icon } from "../ui/Icon";
import { setTabsEnd } from "../state/panes";
import { startNewTask } from "./MainView";
import { SidebarToggle, stateMeta } from "./Sidebar";
import { t } from "../i18n";

const PLACE = { board: ["canvas", "캔버스"], memory: ["memory", "메모리"], results: ["inbox", "결과물"], devices: ["phone", "디바이스"], agent: ["pet", "에이전트"], settings: ["gear", "설정"], main: ["message", "메인"] } as const;
const deviceName = (id: string) => devices().find((d) => d.id === id && d.booted)?.name;
const jobOf = (p: PaneState): Task | undefined => (!p.draft && (p.view.name === "task" || p.view.name === "changes") ? taskById(p.view.id) : undefined);
const leadOf = (x: WorkTab): PaneState => {
  const p = x.layout.panes[x.layout.focus];
  return (p.draft && L.leaves(x.layout.root).map((id) => x.layout.panes[id]).find((y) => !y.draft)) || p;
};
function faceOf(p: PaneState): { title: string; icon?: string } {
  if (p.draft) return { title: t("새 대화"), icon: "compose" };
  const job = jobOf(p);
  if (job) return { title: taskTitle(job) };
  if (p.view.name === "main" && p.view.project) return { title: projectById(p.view.project)?.name ?? t("메인"), icon: "folder" };
  const place = PLACE[p.view.name as keyof typeof PLACE];
  if (p.view.name === "prs") return { title: p.view.url ? (isIssue(p.view.url) ? (issueRow(p.view.url)?.title ?? t("이슈")) : pullTitle(p.view.url)) : t("PR과 이슈"), icon: "pr" };
  if (p.view.name === "agent") return { title: agentName(), icon: "pet" };
  if (p.view.name === "devices" && p.view.device) return { title: deviceName(p.view.device) ?? t("디바이스"), icon: "phone" };
  return place ? { title: t(place[1]), icon: place[0] } : { title: t("메인"), icon: "message" };
}

export const openJobs = createRoot(() => createMemo(() => new Set(workTabs().flatMap((x) => Object.values(x.layout.panes).flatMap((p) => jobOf(p)?.id ?? [])))));

export const Working = () => <span class="wtab-live" role="img" aria-label={t("진행 중")} title={t("진행 중")}><i /><i /><i /></span>;

export function Mark(props: { t: Task }) {
  const tone = () => (unseen(props.t) && stateMeta(props.t).tone === "done" ? "new" : stateMeta(props.t).tone);
  return (
    <Show when={tone() === "live"} fallback={<Show when={tone() === "ask" || tone() === "bad" || tone() === "review" || tone() === "new"}><i class="wtab-dot" data-tone={tone()} title={tone() === "new" ? t("새 결과") : stateMeta(props.t).text} /></Show>}>
      <Working />
    </Show>
  );
}

export function upFrom(job: Task | undefined): { title: string; go: () => void } | undefined {
  const parent = job?.parentId ? taskById(job.parentId) : undefined;
  if (parent) return { title: taskTitle(parent), go: () => openTask(parent.id) };
  if (job?.agent) return { title: agentName(), go: () => openView({ name: "agent" }) };
  const project = job?.project ? projectById(job.project) : undefined;
  return project && project.space === state.space ? { title: project.name, go: () => goMain(project.id) } : undefined;
}

const here = (v: View) => (v.name === "task" || v.name === "changes" ? !!taskById(v.id) : v.name === "main" && v.project ? !!projectById(v.project) : v.name !== "settings");
function goBack(p: PaneState) {
  const to = p.past[p.past.length - 1];
  const same = JSON.stringify(to);
  const open = workTabs().some((x) => Object.values(x.layout.panes).some((q) => q !== p && !q.draft && JSON.stringify(q.view) === same));
  if (p.draft || open) openView(to);
  else stepView(-1);
}

export function TopRow() {
  const pane = () => leadOf(workTabs().find((x) => x.id === workTab())!);
  const lead = () => faceOf(pane());
  const up = createMemo(() => {
    const p = pane();
    const from = p.depth ? p.past[p.past.length - 1] : undefined;
    if (from && here(from)) return { title: faceOf(blankPane(from)).title, go: () => goBack(p) };
    const v = p.view;
    if (p.draft) return undefined;
    const job = jobOf(p);
    if (v.name === "changes" && job) return { title: faceOf(p).title, go: () => openTask(job.id) };
    return v.name === "devices" && v.device && deviceName(v.device) ? { title: t("디바이스"), go: () => setView({ name: "devices" }) } : upFrom(jobOf(pane()));
  });
  const busy = () => {
    const job = jobOf(pane());
    return !!job && stateMeta(job).tone === "live";
  };
  const [tight, setTight] = createSignal(false);
  const size = new ResizeObserver(([e]) => setTight(e.contentRect.width < 400));
  onCleanup(() => size.disconnect());
  return (
    <div class="wtabs" classList={{ tight: tight() }} ref={(el) => size.observe(el)} data-tauri-drag-region>
      <SidebarToggle />
      <Show when={sidebarAway()}>
        <button class="icon-btn wtabs-new" data-shortcut="newTab" title={withHint(t("새 대화"), "newTab")} aria-label={t("새 대화")} onClick={() => startNewTask()}>
          <Icon name="compose" size={16} />
        </button>
      </Show>
      <Show when={up()}>
        {(u) => (
          <button class="wtabs-up" title={t("{name}(으)로 돌아가기", { name: u().title })} aria-label={t("{name}(으)로 돌아가기", { name: u().title })} onClick={() => u().go()}>
            <Icon name="back" size={14} />
            <span>{u().title}</span>
          </button>
        )}
      </Show>
      <Show when={up()}><span class="wtabs-sep" aria-hidden="true">/</span></Show>
      <span class="wtabs-title" data-tauri-drag-region>{!pane().draft && pane().view.name === "changes" ? t("변경 사항") : lead().title}</span>
      <Show when={busy()}><Working /></Show>
      <div class="wtabs-end" data-tauri-drag-region ref={setTabsEnd} />
    </div>
  );
}
