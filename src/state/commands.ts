import { agentName } from "./agentName";
import { binding, type ShortcutCommand, type ShortcutId } from "../lib/shortcuts";
import { nextWaiting, stepFork } from "../views/Sidebar";
import { deviceSpaces, state, taskById } from "./store";
import { switchSpace } from "./workspace";
import { splitSpaceId } from "./mirror";
import { macs, otherMacs, pickMac } from "../ui/MacBar";
import { canClosePane, closeFocused, hasAttention, nextAttention, splitNew } from "../views/PaneControls";
import { stepZoom } from "./zoom";
import { t } from "../i18n";
import { openExternal } from "../lib/native";
import { activeTab, browserPage, canReopenTab, canStep, openView, reopenTab, stepTab, workTabs, canSwapPane, equalizePanes, gotoPane, inPane, paneCount, resizePane, toggleZoom, closePanel, closePanelTab, goMain, newPanelTab, openBrowser, openChanges, openPanel, openTask, panelOpen, panelTab, ptabs, setActiveTab, setPaletteMode, setPaletteOpen, setView, stepView, swapPane, togglePanel, toggleSidebar, view, type View } from "./ui";

const exists = (v: View) => (v.name !== "task" && v.name !== "changes") || !!taskById(v.id);
const job = () => { const v = view(); return v.name === "task" ? taskById(v.id) : undefined; };
const changesJob = () => { const v = view(); return v.name === "task" || v.name === "changes" ? taskById(v.id) : undefined; };
function toggleChanges() {
  const v = view();
  if (v.name === "changes") openTask(v.id);
  else if (v.name === "task") openChanges(v.id);
}
const inChanges = () => view().name === "changes";
const changesKey = (id: string) => () => inPane(".cg-view")?.dispatchEvent(new CustomEvent("cg-command", { detail: id }));
const panelAvailable = () => view().name === "main" || view().name === "task" || view().name === "results";
const visiblePanel = () => panelAvailable() && panelOpen();
const inPanel = () => visiblePanel() && !!document.activeElement?.closest?.(".panel");
const many = () => paneCount() > 1 && view().name !== "settings";
const notSettings = () => view().name !== "settings";
const input = () => inPane<HTMLTextAreaElement>('.composer textarea:not(:disabled)');
const step = (dir: -1 | 1) => {
  if (!stepView(dir, exists)) return;
  setTimeout(() => {
    const v = view();
    const id = v.name === "task" ? "task-input" : v.name === "main" ? (inPane("#new-task-input") ? "new-task-input" : "main-input") : null;
    if (id) inPane<HTMLTextAreaElement>(`#${id}:not(:disabled)`)?.focus();
  }, 30);
};
const stepPanelTab = (dir: number) => {
  const tabs = ptabs();
  const i = tabs.findIndex((t) => t.id === activeTab());
  if (tabs.length) setActiveTab(tabs[(i + dir + tabs.length) % tabs.length].id);
};
function showBoard() {
  openView({ name: "board" });
  requestAnimationFrame(() => inPane<HTMLElement>('.cv-mode [role="tab"]:last-child:not([aria-selected="true"])')?.click());
}
function showCommands() {
  setPaletteMode("commands");
  setPaletteOpen(true);
}
const command = (id: ShortcutId, label: string, section: string, icon: string, run: () => void, enabled?: () => boolean, inInput = false): ShortcutCommand =>
  ({ id, label: t(label), section: t(section), icon, shortcut: binding(id), run, enabled, inInput });

export function appCommands(): ShortcutCommand[] {
  return [
    command("search", "검색", "일반", "search", () => { setPaletteMode("all"); setPaletteOpen(true); }, undefined, true),
    command("commands", "명령 보기", "일반", "list", showCommands, undefined, true),
    command("keys", "단축키 목록", "일반", "keyboard", () => void import("../views/ShortcutSheet").then((m) => m.setSheetOpen(true))),
    { id: "keybindings", label: t("단축키 설정"), section: t("일반"), icon: "keyboard", run: () => setView({ name: "settings", tab: "shortcuts" }) },
    command("sidebar", "사이드바 열기·닫기", "일반", "panelLeft", toggleSidebar),
    command("activity", "활동 보기", "일반", "filter", () => void import("../views/Sidebar").then((m) => m.toggleActivity()), notSettings, true),
    command("zoomIn", "화면 크게", "일반", "plus", () => stepZoom(1), undefined, true),
    command("zoomOut", "화면 작게", "일반", "minus", () => stepZoom(-1), undefined, true),
    command("main", "메인", "이동", "message", () => goMain(), undefined, true),
    command("new", "새 대화", "이동", "compose", () => void import("../views/MainView").then((m) => m.startNewTask()), undefined, true),
    command("board", "캔버스", "이동", "canvas", () => openView(view().name === "board" ? { name: "main" } : { name: "board" }), undefined, true),
    { id: "boardList", label: t("보드"), section: t("이동"), icon: "board", run: showBoard },
    command("memory", "메모리", "이동", "memory", () => openView({ name: "memory" }), undefined, true),
    command("results", "결과물", "이동", "inbox", () => openView({ name: "results" }), undefined, true),
    { id: "agentTab", label: agentName(), section: t("이동"), icon: "pet", run: () => openView({ name: "agent" }), enabled: () => !splitSpaceId(state.space) },
    command("devices", "디바이스", "이동", "phone", () => openView({ name: "devices" }), undefined, true),
    { id: "prs", label: t("PR과 이슈"), section: t("이동"), icon: "pr", run: () => openView({ name: "prs" }) },
    command("settings", "설정", "이동", "gear", () => setView({ name: "settings" }), undefined, true),
    command("back", "뒤로", "이동", "back", () => step(-1), () => canStep(-1), true),
    command("forward", "앞으로", "이동", "arrow", () => step(1), () => canStep(1), true),
    command("previousJob", "이전 작업", "이동", "back", () => { const t = stepFork(state.space, -1); if (t) openTask(t.id); }, () => !!stepFork(state.space, -1), true),
    command("nextJob", "다음 작업", "이동", "arrow", () => { const t = stepFork(state.space, 1); if (t) openTask(t.id); }, () => !!stepFork(state.space, 1), true),
    command("waiting", "다음 내 차례", "이동", "hand", () => { const t = nextWaiting(state.space); if (t) openTask(t.id); }, () => !!nextWaiting(state.space), true),
    ...(otherMacs() ? macs() : []).map((m, i): ShortcutCommand => ({ id: `mac-${m.id}`, label: t("{name} 기기로 전환", { name: m.name }), section: t("기기"), icon: "monitor", shortcut: i < 9 ? binding(`mac${i + 1}`) : undefined, inInput: true, run: () => pickMac(m.id) })),
    ...deviceSpaces().map((s, i): ShortcutCommand => ({ id: `sp-${s.id}`, label: t("{name} 워크스페이스로 전환", { name: t(s.label) }), section: t("워크스페이스"), icon: "arrow", shortcut: i < 9 ? binding(`ws${i + 1}`) : undefined, inInput: true, run: () => switchSpace(s.id) })),
    ...state.spaces.filter((s) => !deviceSpaces().includes(s)).map((s): ShortcutCommand => ({ id: `sp-${s.id}`, label: t("{name} 워크스페이스로 전환", { name: `${macs().find((m) => (s.host ? m.id === s.host : m.local))?.name ?? ""} · ${t(s.label)}` }), section: t("워크스페이스"), icon: "arrow", inInput: true, run: () => switchSpace(s.id) })),
    command("panel", "패널 열기·닫기", "패널", "panel", togglePanel, panelAvailable, true),
    command("flow", "작업 흐름", "패널", "branch", () => openPanel("flow"), panelAvailable, true),
    command("side", "사이드 채팅", "패널", "message", () => {
      if (panelOpen() && panelTab() === "side") void closePanel();
      else {
        openPanel("side");
        queueMicrotask(() => document.getElementById("side-input")?.focus());
      }
    }, panelAvailable),
    command("browser", "브라우저", "패널", "globe", () => openBrowser(), panelAvailable, true),
    { id: "browserOutside", label: t("이 페이지를 기본 브라우저에서 열기"), section: t("패널"), icon: "external", run: () => void openExternal(browserPage()), enabled: () => visiblePanel() && panelTab() === "browser" && !!browserPage() },
    command("changesEditor", "변경 사항 에디터", "이동", "diff", toggleChanges, () => !!changesJob(), true),
    command("nextChange", "다음 변경", "변경 사항", "arrowDown", changesKey("nextChange"), inChanges),
    command("previousChange", "이전 변경", "변경 사항", "arrowUp", changesKey("previousChange"), inChanges),
    command("nextFileChange", "다음 파일", "변경 사항", "arrow", changesKey("nextFileChange"), inChanges),
    command("previousFileChange", "이전 파일", "변경 사항", "back", changesKey("previousFileChange"), inChanges),
    ...([
      ["artifacts", "결과물 탭", "inbox"], ["changes", "변경 사항", "diff"], ["pr", "PR", "pr"],
      ["files", "파일", "file"], ["terminal", "터미널", "shell"], ["overview", "작업 정보", "list"],
    ] as const).map(([id, label, icon]) => command(id, label, "패널", icon, () => openPanel(id), () => !!job())),
    command("newTab", "새 탭", "이동", "plus", () => (inPanel() ? newPanelTab() : void import("../views/MainView").then((m) => m.startNewTask())), undefined, true),
    command("reopenTab", "닫은 탭 다시 열기", "이동", "history", reopenTab, canReopenTab, true),
    command("closeTab", "패널 탭 닫기", "패널", "x", () => closePanelTab(activeTab()), visiblePanel),
    command("previousTab", "이전 탭", "이동", "back", () => (inPanel() ? stepPanelTab(-1) : stepTab(-1)), () => (inPanel() ? ptabs().length > 1 : notSettings() && workTabs().length > 1), true),
    command("nextTab", "다음 탭", "이동", "arrow", () => (inPanel() ? stepPanelTab(1) : stepTab(1)), () => (inPanel() ? ptabs().length > 1 : notSettings() && workTabs().length > 1), true),
    command("focusInput", "메시지 입력", "대화|section", "message", () => input()?.focus(), () => !!input()),
    command("splitRight", "오른쪽으로 나누기", "창", "splitRight", () => splitNew("right"), notSettings, true),
    command("splitDown", "아래로 나누기", "창", "splitDown", () => splitNew("down"), notSettings, true),
    command("previousPane", "이전 창", "창", "back", () => gotoPane("previous"), many, true),
    command("nextPane", "다음 창", "창", "arrow", () => gotoPane("next"), many, true),
    ...([["Left", "left", "왼쪽 창"], ["Right", "right", "오른쪽 창"], ["Up", "up", "위 창"], ["Down", "down", "아래 창"]] as const).map(([k, dir, label]) =>
      command(`focusPane${k}`, label, "창", "arrow", () => gotoPane(dir), many, true)),
    command("zoomPane", "창 확대", "창", "zoom", toggleZoom, many, true),
    ...([["Left", "left", "왼쪽으로 크기 조절"], ["Right", "right", "오른쪽으로 크기 조절"], ["Up", "up", "위로 크기 조절"], ["Down", "down", "아래로 크기 조절"]] as const).map(([k, dir, label]) =>
      command(`resizePane${k}`, label, "창", "splitRight", () => resizePane(dir), many, true)),
    ...([["Left", "left", "왼쪽 창과 자리 바꾸기"], ["Right", "right", "오른쪽 창과 자리 바꾸기"], ["Up", "up", "위 창과 자리 바꾸기"], ["Down", "down", "아래 창과 자리 바꾸기"]] as const).map(([k, dir, label]) =>
      command(`swapPane${k}`, label, "창", "swap", () => swapPane(dir), () => many() && canSwapPane(dir), true)),
    command("equalizePanes", "창 크기 맞추기", "창", "equal", () => equalizePanes(), many, true),
    command("closePane", "창 닫기", "창", "x", closeFocused, canClosePane, true),
    command("attentionPane", "다음 내 차례 창으로", "창", "hand", nextAttention, hasAttention, true),
  ];
}
