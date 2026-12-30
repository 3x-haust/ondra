import { isDark } from "../lib/theme";
import { whenStill } from "./glide";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { createEffect, createRoot, on } from "solid-js";
import { onEvent, ptyClose, ptyOpen, ptyResize, ptyWrite, spaceEnv } from "../lib/native";
import { splitProjectId, splitSpaceId } from "../state/mirror";
import { farError, farTerm, type TermIO } from "../engine/far";
import { spaceById, state } from "../state/store";
import type { SpaceId } from "../state/types";
import { ptabs } from "../state/ui";
import { t } from "../i18n";

export interface ShellPlace {
  dir: string;
  space: SpaceId;
  host?: string;
  task?: string;
  project?: string;
}
interface Live {
  space: SpaceId;
  tab: number;
  box: HTMLDivElement;
  term: Terminal;
  fit: () => void;
  close: () => void;
}

const DARK = ["#3a3a3a", "#ef6a62", "#7fbf7f", "#d9b466", "#6ea8e6", "#c08fdc", "#69bcc0", "#cfcfcf", "#6b6b6b", "#ff8a80", "#9ad69a", "#ecca82", "#8dc0f5", "#d4a9ec", "#88d3d6", "#f2f2f2"];
const LIGHT = ["#2b2b2b", "#c0362c", "#2f7d32", "#8a6100", "#1f63b5", "#8a3fb0", "#157a80", "#6e6e6e", "#8a8a8a", "#d5483d", "#3b9440", "#a87700", "#2f78d1", "#a352cb", "#1c9299", "#1a1a1a"];
const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;
const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const theme = (): ITheme => ({
  background: css("--shelf"),
  foreground: css("--ink"),
  cursor: css("--ink"),
  cursorAccent: css("--shelf"),
  selectionBackground: "rgba(127,127,127,.35)",
  ...Object.fromEntries(NAMES.map((n, i) => [n, (isDark() ? DARK : LIGHT)[i]])),
});

const lives = new Map<string, Live>();
let seq = 0;

export const shellName = (dir: string) => dir.replace(/\/+$/, "").split("/").pop() || "~";
const keyOf = (tab: number, p: ShellPlace) => `${p.space}|${tab}|${p.host ?? ""}|${p.dir}`;

function start(tab: number, p: ShellPlace): Live {
  const id = `shell-${Date.now().toString(36)}-${++seq}`;
  const box = document.createElement("div");
  box.className = "term-live";
  const term = new Terminal({
    fontFamily: '"SF Mono", ui-monospace, Menlo, monospace',
    fontSize: 12.5,
    lineHeight: 1.3,
    cursorBlink: true,
    allowProposedApi: true,
    macOptionIsMeta: true,
    scrollback: 5000,
    theme: theme(),
  });
  const addon = new FitAddon();
  term.loadAddon(addon);
  const io: TermIO | undefined = p.host ? farTerm(p.host, p.task ?? { space: splitSpaceId(p.space)?.id, project: splitProjectId(p.project)?.id }, id) : undefined;
  let opened = false;
  let closed = false;
  let offs: (() => void)[] = [];
  const say = (code: string, text: string): void => term.write(`\r\n\x1b[${code}m${text}\x1b[0m\r\n`);
  const run = async () => {
    const ended = () => {
      opened = false;
      say("2", t("끝났어요. 엔터를 누르면 다시 열려요"));
    };
    offs.forEach((f) => f());
    offs = io
      ? [io.listen((d) => term.write(d), ended)]
      : [
          await onEvent<{ id: string; data: string }>("pty:data", (e) => e.id === id && term.write(e.data)),
          await onEvent<{ id: string }>("pty:exit", (e) => e.id === id && ended()),
        ];
    if (closed) return offs.forEach((f) => f());
    try {
      if (io) await io.open(term.cols, term.rows);
      else await ptyOpen(id, p.dir, null, [], await spaceEnv(spaceById(p.space)).catch(() => []), term.cols, term.rows);
      opened = true;
    } catch (e) {
      say("31", io ? farError(e) : e instanceof Error ? e.message : String(e));
    }
  };
  term.onData((d) => {
    if (opened) return void (io ? io.write(d) : ptyWrite(id, d));
    if (d === "\r") void run();
  });
  term.onResize(({ cols, rows }) => opened && void (io ? io.resize(cols, rows) : ptyResize(id, cols, rows)));
  let begun = false;
  return {
    space: p.space,
    tab,
    box,
    term,
    fit: () => {
      if (!box.isConnected || !box.clientWidth || !box.clientHeight) return;
      if (!term.element) term.open(box);
      addon.fit();
      if (!begun) ((begun = true), void run());
    },
    close: () => {
      closed = true;
      offs.forEach((f) => f());
      term.dispose();
      box.remove();
      io ? io.close() : void ptyClose(id);
    },
  };
}

export function holdShell(host: HTMLElement, tab: number, p: ShellPlace) {
  const key = keyOf(tab, p);
  const live = lives.get(key) ?? start(tab, p);
  lives.set(key, live);
  live.term.options.theme = theme();
  host.append(live.box);
  const ro = new ResizeObserver(() => whenStill(() => host.isConnected && live.fit()));
  ro.observe(host);
  return {
    focus: () => requestAnimationFrame(() => (live.fit(), live.term.focus())),
    release: () => (ro.disconnect(), live.box.parentElement === host && live.box.remove()),
  };
}

createRoot(() => {
  createEffect(on(ptabs, (tabs) => {
    for (const [key, live] of lives) {
      if (live.space !== state.space || tabs.some((x) => x.id === live.tab && x.kind === "terminal")) continue;
      live.close();
      lives.delete(key);
    }
  }));
  createEffect(on(() => state.settings.theme, () => requestAnimationFrame(() => lives.forEach((l) => (l.term.options.theme = theme()))), { defer: true }));
});
