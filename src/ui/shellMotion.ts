import { createEffect, untrack } from "solid-js";
import { panelLeaving, panelShown, panelWide, sidebarAway, view, workTab } from "../state/ui";
import { state } from "../state/store";
import { fitAll, moving, noMotion, play, settle } from "./glide";

let leaving: Promise<unknown> = Promise.resolve();
export const panelGone = () => new Promise<void>((r) => queueMicrotask(() => void leaving.then(() => r())));

export function shellMotion() {
  const now = () => ({ away: sidebarAway(), panel: panelShown() && !panelLeaving(), wide: panelWide() && panelShown() && !panelLeaving(), at: `${state.space} ${workTab()} ${JSON.stringify(view())}` });
  let was = untrack(now);
  let queued = false;
  createEffect(() => {
    const n = now();
    if (n.at !== was.at) queueMicrotask(fitAll);
    if (n.away === was.away && n.panel === was.panel && n.wide === was.wide) return void (was = n);
    if (queued) return;
    queued = true;
    const from = was;
    queueMicrotask(() => {
      queued = false;
      const to = untrack(now);
      was = to;
      if (from.at === to.at) move(from, to);
    });
  });
}

let leadRoom = 68;
let tailRoom = 32;
type State = { away: boolean; panel: boolean; wide: boolean };
const leadLeft = (main: HTMLElement) => [...main.querySelectorAll<HTMLElement>(":scope > .wtabs > :is(.wtabs-up, .wtabs-title, .wtabs-end)")].map((x) => x.getBoundingClientRect()).find((r) => r.width > 0)?.left;
const px = (n: number) => `${n}px`;

function move(from: State, to: State) {
  const app = document.querySelector<HTMLElement>(".app");
  const main = app?.querySelector<HTMLElement>(":scope > .main");
  const panel = app?.querySelector<HTMLElement>(":scope > .panel");
  if (!app || !main) return;
  const bar = main.querySelector<HTMLElement>(":scope > .wtabs");
  const wear = (s: State) => {
    app.classList.toggle("sb-hidden", s.away);
    app.classList.toggle("panel-wide", s.wide);
  };
  if (noMotion()) {
    if (to.wide) app.style.setProperty("--main-was", px(main.offsetWidth));
    return void wear(to);
  }
  const midPanel = !!panel && moving(panel);
  wear(from);
  const was = { main: main.getBoundingClientRect(), panel: panel?.getBoundingClientRect(), lead: leadLeft(main) };
  if (!from.wide && to.wide) app.style.setProperty("--main-was", px(main.offsetWidth));
  for (const el of [main, bar, bar?.querySelector<HTMLElement>(":scope > .wtabs-end"), panel]) if (el) settle(el);
  wear(to);

  const now = main.getBoundingClientRect();
  const lead = leadLeft(main);
  const pad = bar ? parseFloat(getComputedStyle(bar).paddingLeft) || 0 : 0;
  if (bar && to.away && lead !== undefined) leadRoom = Math.max(0, lead - bar.getBoundingClientRect().left - pad);
  const dx = was.main.left - now.left;
  const gap = parseFloat(getComputedStyle(app).getPropertyValue("--top-gap")) || 0;
  const dy = was.main.top - now.top;
  const flat = Math.abs(dy) < 0.5;
  const rise: Keyframe = flat ? {} : { marginTop: px(dy), paddingTop: px(gap - was.main.top) };
  const risen: Keyframe = flat ? {} : { marginTop: "0px", paddingTop: px(gap - now.top) };
  if (Math.abs(dx) > 0.5 || !flat) {
    void play(main, { marginLeft: px(dx), ...rise }, { marginLeft: "0px", ...risen });
    if (bar && was.lead !== undefined && lead !== undefined) {
      const by = was.lead + (to.away ? -leadRoom : leadRoom) - lead - dx;
      if (by < -0.5) void play(bar, { marginLeft: px(by) }, { marginLeft: "0px" });
      else if (by > 0.5) void play(bar, { paddingLeft: px(pad + by) }, { paddingLeft: px(pad) });
    }
  }
  if (!panel || !was.panel) return;
  const end = bar?.querySelector<HTMLElement>(":scope > .wtabs-end");
  if (end && from.panel !== to.panel && !main.classList.contains("split")) {
    const btn = end.querySelector<HTMLElement>(".panel-btn");
    if (btn) tailRoom = btn.offsetWidth + (parseFloat(getComputedStyle(btn.parentElement!).columnGap) || 0);
    if (!to.panel && btn) void play(end, { marginRight: px(-tailRoom) }, { marginRight: "0px" });
    if (to.panel) void play(end, { paddingRight: px(tailRoom) }, { paddingRight: "0px" });
  }
  const at = panel.getBoundingClientRect();
  if (from.panel !== to.panel) {
    if (to.panel) return void play(panel, { marginRight: px(midPanel ? Math.min(0, innerWidth - was.panel.right) : -at.width), ...rise }, { marginRight: "0px", ...risen });
    if (from.wide) {
      const w = px(was.panel.width);
      const held = { marginRight: px(-at.width), marginLeft: px(-was.panel.width), width: w, maxWidth: w };
      return void (leaving = play(panel, { ...held, ...rise, transform: "none" }, { ...held, ...risen, transform: `translateX(${w})` }, true));
    }
    return void (leaving = play(panel, { marginRight: px(Math.min(0, innerWidth - was.panel.right)), ...rise }, { marginRight: px(-at.width), ...risen }, true));
  }
  if (from.wide === to.wide) return void (flat || play(panel, rise, risen));
  if (to.wide) return void play(panel, { marginLeft: px(was.panel.left - at.left), ...rise }, { marginLeft: "0px", ...risen });
  const more = at.left - was.panel.left;
  const cap = px(at.width + more);
  void play(panel, { marginLeft: px(-more), width: cap, maxWidth: cap, ...rise }, { marginLeft: "0px", width: px(at.width), maxWidth: cap, ...risen });
}
