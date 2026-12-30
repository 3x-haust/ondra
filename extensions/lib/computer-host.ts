import { directions, meterFromGoal, runLive, unsafeLiveLabel, type LiveHost, type LiveModel, type FrameModel, type LiveOptions } from "./computer-live";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { finalKind, messengerApp, searchLike, sendKey } from "./computer-final";
import { renderTree, screenDelta, screenQuery, screenText, type ScreenLine } from "./computer-screen";

export type HostNode = {
  id: string;
  role: string;
  [key: string]: unknown;
  children?: HostNode[];
};
export type HostEnv = {
  frontmostApp: string | null;
  frontmostPid: number;
  frontmostKeyWindow?: string;
  frontmostWindowId?: number;
  mouse: { x: number; y: number };
};
export type HostResult = Record<string, unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function envelope(value: unknown): { id: unknown; result: HostResult } {
  if (!isRecord(value) || value.version !== 1 || typeof value.ok !== "boolean") throw new Error("Malformed host envelope");
  if (!value.ok) {
    const error = value.error;
    if (!isRecord(error) || typeof error.code !== "string") throw new Error("Malformed host error");
    throw new HostHelperError(String(error.code), typeof error.message === "string" ? error.message : "");
  }
  if (!isRecord(value.result)) throw new Error("Malformed host result");
  return { id: value.id, result: value.result };
}

export class HostHelperError extends Error {
  constructor(readonly code: string, message: string) { super(`${code}: ${message}`); this.name = "HostHelperError"; }
}

export function backgroundPreserved(before: HostEnv | undefined, after: HostEnv | undefined): boolean {
  if (!before || !after) return false;
  const keySame = before.frontmostWindowId !== undefined && after.frontmostWindowId !== undefined
    ? before.frontmostWindowId === after.frontmostWindowId
    : (before.frontmostKeyWindow ?? null) === (after.frontmostKeyWindow ?? null);
  return before.frontmostPid === after.frontmostPid && keySame &&
    before.mouse.x === after.mouse.x && before.mouse.y === after.mouse.y;
}

export type HostFrame = { x: number; y: number; width: number; height: number };
export type HostImage = {
  mimeType: "image/png"; data: string; width: number; height: number;
  frame?: HostFrame;
  staged?: boolean;
  liveFrames?: number;
};

type Point = { x: number; y: number };
const pixel = (v: unknown, name: string): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw new Error(`${name} must be a non-negative integer pixel`);
  return v;
};

function validateNode(node: unknown, depth: number): HostNode {
  if (depth > 200) throw new Error("Host tree too deep");
  if (!isRecord(node) || typeof node.id !== "string" || typeof node.role !== "string") throw new Error("Malformed host node");
  if (node.children !== undefined) {
    if (!Array.isArray(node.children)) throw new Error("Malformed host children");
    for (const child of node.children) validateNode(child, depth + 1);
  }
  return node as HostNode;
}

export type HostSnapshot = {
  epoch: string;
  kind: "full" | "delta" | "unchanged" | "query";
  base_epoch?: string;
  text: string;
  matches?: number;
};

const encoder = new TextEncoder();
const MAX_SCREEN = 40 * 1024;

function cap(text: string): string {
  if (encoder.encode(text).length <= MAX_SCREEN) return text;
  const lines = text.split("\n");
  let used = 0, n = 0;
  while (n < lines.length && used + encoder.encode(lines[n]).length + 1 <= MAX_SCREEN) used += encoder.encode(lines[n++]).length + 1;
  return `${lines.slice(0, n).join("\n")}\n… ${lines.length - n} more lines not shown: observe {query} for what you need, or scroll`;
}

export class HostObservation {
  private revision = 0;
  private epoch = "";
  private tree?: HostNode;
  private raw = "";
  private ids = new Set<string>();
  private numbers = new Map<string, number>();
  private byNumber = new Map<number, string>();
  private lines: ScreenLine[] = [];
  private shown?: { epoch: string; lines: ScreenLine[] };
  private looks = new Map<string, string>();
  private seen = new Map<string, string>();

  private number(id: string): number {
    let n = this.numbers.get(id);
    if (n === undefined) { n = this.numbers.size + 1; this.numbers.set(id, n); this.byNumber.set(n, id); }
    return n;
  }

  accept(rawTree: unknown, options: boolean | { full?: boolean; show?: boolean; query?: string } = {}): HostSnapshot & { changed: boolean } {
    const o = typeof options === "boolean" ? { full: options } : options;
    const tree = validateNode(rawTree, 0);
    const raw = JSON.stringify(tree);
    const changed = raw !== this.raw;
    this.tree = tree;
    if (!changed && o.show === false && o.query === undefined && this.ids.size > 0) {
      this.epoch = `h${++this.revision}`;
      return { epoch: this.epoch, kind: "unchanged", base_epoch: this.shown?.epoch, text: "", changed };
    }
    this.raw = raw;
    const ids = new Set<string>();
    const looks = new Map<string, string>();
    const walk = (n: HostNode) => { ids.add(n.id); looks.set(n.id, lookOf(n)); for (const c of n.children ?? []) walk(c); };
    walk(tree);
    this.ids = ids;
    this.looks = looks;
    this.lines = renderTree(tree, (id) => this.number(id));
    const epoch = `h${++this.revision}`;
    this.epoch = epoch;
    if (o.query !== undefined) {
      const found = screenQuery(this.lines, o.query);
      for (const m of found.text.matchAll(/\[(\d+)\]/g)) {
        const id = this.byNumber.get(Number(m[1]));
        if (id && looks.has(id)) this.seen.set(id, looks.get(id)!);
      }
      return { epoch, kind: "query", text: cap(found.text), matches: found.matches, changed };
    }
    if (o.show === false) return { epoch, kind: "unchanged", base_epoch: this.shown?.epoch, text: "", changed };
    this.seen = new Map(looks);
    const whole = screenText(this.lines);
    let out: HostSnapshot = { epoch, kind: "full", text: cap(whole) };
    if (!o.full && this.shown) {
      const delta = screenDelta(this.shown.lines, this.lines);
      if (delta === undefined) out = { epoch, kind: "unchanged", base_epoch: this.shown.epoch, text: "" };
      else if (delta.length < whole.length * 0.7) out = { epoch, kind: "delta", base_epoch: this.shown.epoch, text: cap(delta) };
    }
    this.shown = { epoch, lines: this.lines };
    return { ...out, changed };
  }

  resolve(ref: unknown): string {
    if (!this.tree || !this.ids.size) throw new Error("No current screen; observe first");
    const s = String(ref ?? "").trim().replace(/^\[|\]$/g, "");
    const id = /^\d+$/.test(s) ? this.byNumber.get(Number(s)) : s;
    if (!id || !this.ids.has(id)) throw new Error(`Element [${s}] is not on the current screen; observe again and use a ref from it`);
    return id;
  }

  currentEpoch(): string { return this.epoch; }

  expect(ref: unknown, located = false): { role: string; name: string } {
    const id = this.resolve(ref);
    const now = this.looks.get(id) ?? "";
    const was = located ? undefined : this.seen.get(id);
    if (was !== undefined && was !== now) {
      const say = (look: string) => { const [role, ...name] = look.split("|"); const n = name.join("|"); return `${role.replace(/^AX/, "").toLowerCase()}${n ? ` “${n}”` : ""}`; };
      throw new Error(`REF_CHANGED: [${this.number(id)}] was ${say(was)} when you saw it and is ${say(now)} now; observe and use the ref on screen now`);
    }
    const look = was ?? now;
    const bar = look.indexOf("|");
    return { role: look.slice(0, bar), name: look.slice(bar + 1) };
  }

  private find(ref: string): HostNode | undefined {
    const id = /^\[?\d+\]?$/.test(ref) ? this.byNumber.get(Number(ref.replace(/[[\]]/g, ""))) : ref;
    const find = (n: HostNode): HostNode | undefined => n.id === id ? n : (n.children ?? []).reduce<HostNode | undefined>((hit, c) => hit ?? find(c), undefined);
    return id && this.tree ? find(this.tree) : undefined;
  }

  label(ref: string): string | undefined {
    const node = this.find(ref);
    return node && nodeName(node);
  }

  screen(): string | undefined {
    const say = (v: unknown) => typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim() : undefined;
    const first = (n: HostNode, role: string): HostNode | undefined =>
      n.role === role ? n : (n.children ?? []).reduce<HostNode | undefined>((hit, c) => hit ?? first(c, role), undefined);
    const textIn = (n: HostNode, depth = 0): string | undefined =>
      say(n.title) ?? say(n.desc) ?? say(n.value) ?? (depth < 3 ? (n.children ?? []).reduce<string | undefined>((hit, c) => hit ?? textIn(c, depth + 1), undefined) : undefined);
    if (!this.tree) return undefined;
    const win = first(this.tree, "AXWindow");
    const title = win && say(win.title);
    const head = first(win ?? this.tree, "AXHeading");
    const heading = head && textIn(head);
    const parts = [title, heading && !title?.includes(heading) ? heading : undefined].filter((v): v is string => !!v);
    return parts.length ? parts.join(" · ").slice(0, 80) : undefined;
  }

  windowId(): string | undefined { return this.tree?.role === "AXWindow" ? this.tree.id : undefined; }

  refOf(id: string): number { return this.number(id); }

  has(phrase: string): boolean {
    const p = squash(phrase);
    return !!p && this.lines.some((l) => squash(l.text).includes(p));
  }

  locate(phrase: string, typing = false): { id?: string; tied: string[] } {
    const p = squash(phrase);
    if (!this.tree || !p) return { tied: [] };
    type Hit = { n: HostNode; score: number; acts: boolean; up: HostNode[] };
    const hits: Hit[] = [];
    const walk = (n: HostNode, up: HostNode[]) => {
      if (n.role !== "AXWindow") {
        const own = [n.title, n.desc, n.placeholder, n.role === "AXStaticText" || TEXT_ROLES.has(n.role) ? n.value : undefined,
          n.help]
          .filter((v): v is string => typeof v === "string").map(squash);
        const acts = ACTING.has(n.role) || Array.isArray(n.actions);
        let score = own.includes(p) ? 4 : own.some((v) => v.includes(p)) ? 2 : 0;
        if (!score && acts) {
          const inner = squash(this.label(n.id) ?? "");
          score = inner === p ? 3 : inner.includes(p) ? 1 : 0;
        }
        if (score) hits.push({ n, score: score + (acts ? 0.5 : 0) + (typing && TEXT_ROLES.has(n.role) ? 1 : 0) - (n.enabled === false ? 1 : 0), acts, up });
      }
      for (const c of n.children ?? []) walk(c, [...up, n]);
    };
    walk(this.tree, []);
    const acting = new Set(hits.filter((h) => h.acts).map((h) => h.n));
    const kept = hits.filter((h) => !h.up.some((a) => acting.has(a)));
    if (!kept.length) return { tied: [] };
    const best = Math.max(...kept.map((h) => h.score));
    const top = kept.filter((h) => h.score === best);
    return top.length === 1 ? { id: top[0].n.id, tied: [] } : { tied: top.map((h) => h.n.id) };
  }

  lineOf(id: string): string {
    const ref = this.number(id);
    const l = this.lines.find((x) => x.ref === ref);
    return l ? `[${ref}] ${l.text}` : `[${ref}]`;
  }

  isButton(ref: string): boolean { return this.find(ref)?.role === "AXButton"; }

  liveButton(label: string): number | undefined {
    const hits: HostNode[] = [];
    const walk = (node: HostNode) => {
      if (node.enabled === false || node.offscreen === true) return;
      if ((node.role === "AXButton" || node.role === "AXRadioButton") && nodeName(node) === label && Array.isArray(node.actions) && node.actions.includes("AXPress")) hits.push(node);
      for (const child of node.children ?? []) walk(child);
    };
    if (this.tree) walk(this.tree);
    if (hits.length > 1) throw new Error("Ambiguous live button");
    return hits.length ? this.number(hits[0].id) : undefined;
  }

  hasButton(name: string): boolean {
    const walk = (n: HostNode): boolean =>
      (n.role === "AXButton" && [n.title, n.desc].some((v) => typeof v === "string" && v.replace(/\s+/g, " ").trim() === name)) ||
      (n.children ?? []).some(walk);
    return !!this.tree && walk(this.tree);
  }

  node(ref: string): HostNode | undefined { return this.find(ref); }

  focused(): HostNode | undefined {
    let hit: HostNode | undefined;
    const walk = (n: HostNode) => { if (n.focused === true) hit = n; for (const c of n.children ?? []) walk(c); };
    if (this.tree) walk(this.tree);
    return hit;
  }

  pressName(ref: string): string | undefined {
    if (!this.tree) return undefined;
    const target = this.find(ref);
    if (!target) return undefined;
    const pressable = (n: HostNode) => !ROWISH.has(n.role) && (PRESSABLE.has(n.role) || (Array.isArray(n.actions) && n.actions.includes("AXPress")));
    if (pressable(target)) return this.label(target.id);
    if (target.role !== "AXStaticText" && target.role !== "AXImage") return undefined;
    const up: HostNode[] = [];
    const path = (n: HostNode): boolean => n === target || (n.children ?? []).some((c) => path(c) && (up.push(n), true));
    path(this.tree);
    const owner = up.slice(0, 2).find(pressable);
    return owner ? this.label(owner.id) : undefined;
  }

  invalidate(): void { this.ids = new Set(); this.shown = undefined; this.seen = new Map(); }
  reset(): void {
    this.epoch = ""; this.tree = undefined; this.raw = ""; this.ids = new Set(); this.lines = []; this.shown = undefined;
    this.numbers = new Map(); this.byNumber = new Map(); this.looks = new Map(); this.seen = new Map();
  }
}

function nodeName(node: HostNode): string | undefined {
  const text = (n: HostNode) => [n.title, n.desc, n.placeholder].find((v): v is string => typeof v === "string" && !!v.trim());
  const inner = (n: HostNode, depth: number): string | undefined => {
    if (depth > 3) return undefined;
    for (const c of n.children ?? []) {
      const v = text(c) ?? (c.role === "AXStaticText" && typeof c.value === "string" && c.value.trim() ? c.value : undefined) ?? inner(c, depth + 1);
      if (v) return v;
    }
    return undefined;
  };
  const name = text(node) ?? (node.role === "AXStaticText" && typeof node.value === "string" && node.value.trim() ? node.value : undefined) ?? inner(node, 0);
  return name ? Array.from(name.replace(/\s+/g, " ").trim().normalize("NFC")).slice(0, 80).join("") : undefined;
}

const lookOf = (n: HostNode) => `${n.role}|${nodeName(n) ?? ""}`;

const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase().normalize("NFC");
const TEXT_ROLES = new Set(["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"]);
const PRESSABLE = new Set(["AXButton", "AXLink", "AXMenuItem", "AXMenuButton"]);
const ROWISH = new Set(["AXRow", "AXCell", "AXOutline", "AXTable", "AXList"]);
const messageField = (n: HostNode | undefined) => !!n && TEXT_ROLES.has(n.role) && n.role !== "AXComboBox" && !searchLike(n);
const ACTING = new Set(["AXButton", "AXLink", "AXMenuItem", "AXMenuBarItem", "AXCheckBox", "AXRadioButton", "AXPopUpButton",
  "AXMenuButton", "AXComboBox", "AXTextField", "AXTextArea", "AXSearchField", "AXCell", "AXRow", "AXTab", "AXDisclosureTriangle", "AXSlider", "AXIncrementor"]);

export const FIND_MS = 3000;
export const WAIT_MS = 5000;
export const WAIT_MAX_MS = 15000;
const POLL_MS = 120;
const CHANGE_MS = 500;

type Pending = { id: string; watch?: AbortController; resolve: (r: HostResult) => void; reject: (e: Error) => void };

export interface HostHelper {
  start(): void;
  request(op: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<HostResult>;
  takeSecret(name: string, signal?: AbortSignal): Promise<void>;
  stop(): void;
}

export class ComputerHostHelper implements HostHelper {
  private child?: ChildProcessWithoutNullStreams;
  private buffer = "";
  private pending?: Pending;
  private watched?: { id: string; controller: AbortController };
  private draining?: Promise<void>;
  private seq = 0;
  private closed = false;
  private readonly secrets = new Map<string, string>();
  onHand?: (hand: Record<string, unknown>) => void;

  constructor(private readonly command: string, private readonly args: string[] = []) {}

  start(): void {
    if (this.child) return;
    for (const n of savedNames()) if (process.env[n]) this.secrets.set(n, process.env[n]!);
    const child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    child.stderr.resume();
    child.stdin.on("error", () => this.disconnect(new Error("Host helper input closed")));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onData(chunk));
    child.on("close", () => this.disconnect(new Error("Host helper exited")));
    child.on("error", e => this.disconnect(e));
  }

  private disconnect(error: Error) {
    this.closed = true;
    this.watched?.controller.abort();
    this.watched = undefined;
    this.pending?.reject(error);
    this.pending = undefined;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      if (!line.trim()) continue;
      const pending = this.pending;
      try {
        const message: unknown = JSON.parse(line);
        if (isRecord(message) && message.event === "live-change" && typeof message.id === "string") {
          if (this.watched?.id === message.id) this.watched.controller.abort();
          if (pending?.id === message.id) pending.watch?.abort();
          continue;
        }
        if (isRecord(message) && message.event === "hand") {
          const { event: _, ...hand } = message;
          this.onHand?.(hand);
          continue;
        }
        if (!pending) continue;
        const { id, result } = envelope(message);
        if (String(id) !== pending.id) { pending.reject(new Error("Mismatched host response id")); }
        else pending.resolve(result);
      } catch (e) { pending?.reject(e as Error); }
      this.pending = undefined;
    }
  }

  request(op: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<HostResult> {
    if (!this.child || this.closed) return Promise.reject(new Error("Host helper not running"));
    if (this.draining && op === "end-feed") return this.draining.then(() => this.request(op, params, signal));
    if (this.pending) return Promise.reject(new Error("Host helper busy"));
    if (signal?.aborted) return Promise.reject(new Error("Aborted"));
    const id = String(++this.seq);
    const watch = op === "live-frame" && params.watch === true ? new AbortController() : undefined;
    if (!watch) this.watched = undefined;
    return new Promise<HostResult>((resolve, reject) => {
      let drained: (() => void) | undefined;
      const onAbort = () => {
        if (this.pending?.id !== id) return;
        this.draining = new Promise<void>(done => {
          const limit = setTimeout(() => { this.draining = undefined; done(); }, 500);
          drained = () => { clearTimeout(limit); done(); };
        });
        reject(new Error("Aborted"));
        try { this.child?.stdin.write(JSON.stringify({ op: "cancel", target: id }) + "\n"); } catch {  }
      };
      const clean = () => {
        signal?.removeEventListener("abort", onAbort);
        this.draining = undefined;
        drained?.();
      };
      this.pending = {
        id, watch,
        resolve: r => {
          clean();
          if (watch && r.watching === true) {
            this.watched = { id, controller: watch };
            r.stale = watch.signal;
          }
          resolve(r);
        },
        reject: e => { clean(); reject(e); },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.child!.stdin.write(JSON.stringify({ id, op, ...params }) + "\n");
    });
  }

  async takeSecret(name: string, signal?: AbortSignal): Promise<void> {
    const value = process.env[name];
    if (!value || this.secrets.get(name) === value || !savedNames().includes(name)) return;
    await this.request("secrets", { values: { [name]: value } }, signal);
    this.secrets.set(name, value);
  }

  stop(): void {
    this.disconnect(new Error("Host helper stopped"));
    try { this.child?.stdin.end(); } catch {  }
    this.child?.kill();
    this.child = undefined;
  }
}

const savedNames = () => (process.env.ONDRA_SECRET_NAMES ?? "").split(",").filter(Boolean);

export const RELEASE_WAIT_MS = 8000;

export type HostAction = { kind: string; ref?: unknown; epoch?: string } & Record<string, unknown>;
export type HostConfirm = (summary: string, signal?: AbortSignal, title?: string) => Promise<boolean>;
export const FINAL_TITLE = "보내거나 결제할까요?";
const clip = (s: string, n = 300) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

export type HostMark = { kind: string; ref?: number; x?: number; y?: number; width?: number; height?: number; text?: string };

export class ComputerHostSession {
  private target?: { kind: "app"; pid: number } | { kind: "approval"; pid: number; home: number };
  private readonly obs = new HostObservation();
  private started = false;
  private stopped = false;
  private busy = false;
  private liveOnly = false;
  private shownLive = false;
  private preferred = false;

  get strict() { return this.liveOnly; }
  get liveReady() { return this.liveOnly || this.preferred || this.shownLive; }
  private pressedAway?: string;
  private apps: string[] = [];
  private box?: { id?: string; text: string };

  constructor(private readonly helper: HostHelper) {}

  private asEnv(result: HostResult): HostEnv | undefined {
    const e = result.env;
    return isRecord(e) ? (e as unknown as HostEnv) : undefined;
  }

  async start(app: string, signal?: AbortSignal, liveOnly = false, preferLive = false, pet: { hands?: boolean; show?: boolean; job?: { title: string; color: number }; beside?: number[] } = {}): Promise<HostResult> {
    if (this.started) throw new Error("Host session already started; use another session for another app");
    this.started = true;
    const launched = await this.helper.request(liveOnly ? "launch-live" : "launch", { app, ...(preferLive ? { preferLive: true } : {}), ...(pet.hands ? { hands: true } : {}), ...(pet.show ? { show: true } : {}), ...(pet.job ? { job: pet.job } : {}), ...(pet.beside?.length ? { beside: pet.beside } : {}) }, signal);
    if (liveOnly && launched.liveOnly !== true) throw new Error("Cannot verify an isolated live session");
    if (launched.shown !== true && launched.backgroundPreserved === false && launched.userInput !== true) throw new Error("The active window or pointer changed during launch. No input was sent. Once the desktop is steady, try starting the app at most once more.");
    const pid = launched.pid;
    if (typeof pid !== "number") throw new Error("Host launch returned no pid");
    this.target = { kind: "app", pid };
    this.liveOnly = liveOnly;
    const ready = !liveOnly && preferLive && launched.liveReady === true;
    this.shownLive = ready && launched.shown === true;
    this.preferred = ready && launched.shown !== true;
    this.apps = [app, ...(typeof launched.path === "string" ? [launched.path] : [])];
    const observed = await this.observe(true, signal).catch(e => ({ observationError: (e as Error).message }));
    const menus = Array.isArray(launched.menus) ? launched.menus.filter((m): m is string => typeof m === "string").slice(0, 14) : [];
    return { pid, ...(typeof launched.path === "string" ? { path: launched.path } : {}), ...(typeof launched.mode === "string" ? { mode: launched.mode } : {}), ...(menus.length ? { menus } : {}),
      ...("kind" in (observed as object) ? { observation: observed } : observed) };
  }

  private requireStandard() {
    if (this.liveOnly) throw new Error("This isolated session only allows live, observe, look and stop");
  }

  async targets(app: string, signal?: AbortSignal): Promise<HostResult> {
    this.requireStandard();
    return this.guard(() => this.helper.request("targets", { app }, signal));
  }

  async selectTarget(ref: string, signal?: AbortSignal): Promise<HostResult> {
    this.requireStandard();
    return this.guard(async () => {
      const home = this.target?.kind === "approval" ? this.target.home : this.requirePid();
      const r = await this.helper.request("target", { ref }, signal);
      if (typeof r.pid !== "number") throw new Error("Host target returned no pid");
      this.target = { kind: "approval", pid: r.pid, home };
      this.pressedAway = undefined;
      this.box = undefined;
      this.obs.reset();
      const { changed: _, ...observation } = this.obs.accept(r.tree, true);
      return { observation };
    });
  }

  async resume(signal?: AbortSignal): Promise<HostResult> {
    this.requireStandard();
    return this.guard(async () => {
      const home = this.target?.kind === "approval" ? this.target.home : this.requirePid();
      await this.helper.request("resume", {}, signal);
      this.target = { kind: "app", pid: home };
      this.pressedAway = undefined;
      this.box = undefined;
      this.obs.reset();
      const r = await this.helper.request("observe", { pid: home, full: true }, signal);
      const { changed: _, ...observation } = this.obs.accept(r.tree, true);
      return { observation };
    });
  }

  screen(): string | undefined { return this.obs.screen(); }

  async say(text: string): Promise<void> {
    if (this.started && !this.stopped && !this.busy) await this.guard(() => this.helper.request("say", { text })).catch(() => undefined);
  }

  async mark(marks: HostMark[], seconds: number, signal?: AbortSignal): Promise<HostResult> {
    return this.guard(() => this.helper.request("mark", {
      pid: this.requirePid(), seconds,
      marks: marks.map((m) => ({
        kind: m.kind, ...(m.text ? { text: m.text } : {}),
        ...(m.ref !== undefined ? { ref: this.obs.resolve(m.ref) }
          : { x: pixel(m.x, "x"), y: pixel(m.y, "y"), ...(m.width && m.height ? { width: pixel(m.width, "width"), height: pixel(m.height, "height") } : {}) }),
      })),
    }, signal));
  }

  async observe(full: boolean, signal?: AbortSignal, query?: string): Promise<HostSnapshot> {
    return this.guard(async () => {
      const r = await this.helper.request("observe", { pid: this.requirePid(), full }, signal);
      const { changed: _, ...snap } = this.obs.accept(r.tree, { full, ...(query !== undefined ? { query } : {}) });
      return snap;
    });
  }

  async live(input: LiveOptions, signal?: AbortSignal, selector?: LiveModel | FrameModel) {
    return this.guard(async () => {
      const thresholds = selector && "start" in selector ? undefined : meterFromGoal(input);
      const options = thresholds?.options ?? input;
      const model = thresholds ? undefined : selector;
      const meter = thresholds ? { ...options.meter, equalBelow: thresholds.equalBelow } : options.meter;
      if (this.target?.kind !== "app") throw new Error("Live control requires an ordinary app window");
      const pid = this.requirePid();
      const dispatchMs: number[] = [];
      let received = 0, readAhead = 0, delivered = 0;
      const allowed = options.buttons ?? [];
      const frameModel = model && "predict" in model ? model : undefined;
      const detail = frameModel?.detail?.(options);
      const row = options.numbered ? { ...options.numbered, labels: allowed, numbered: true }
        : options.row ? { ...options.row, labels: allowed } : undefined;
      const sample: LiveHost["sample"] = async (previous, pixels, stop, wait) => {
        for (;;) {
          if (this.stopped) throw new Error("Computer operation cancelled");
          stop.throwIfAborted();
          const r = await this.helper.request("live-frame", { pid, pixels, previous, wait, row, ...((options.limit ?? 1) > delivered + 1 && { ahead: true }), ...(frameModel?.source === "connected" && { watch: true }), cues: options.cues, meter, region: options.region, compact: !!frameModel && frameModel.source !== "connected", ...(detail && { detail }) }, stop);
          if (typeof r.received === "number" && Number.isSafeInteger(r.received)) received = Math.max(received, r.received);
          if (r.retry === true) continue;
          if (r.unchanged === true && previous) return;
          if (typeof r.ticket !== "string" || !r.ticket || typeof r.revision !== "number" || !Number.isSafeInteger(r.revision) || r.revision < 1 || r.tree === undefined) {
            throw new Error("Missing live frame. Update the Mac helper or observe manually.");
          }
          if (r.readAhead === true) readAhead++;
          this.obs.accept(r.tree, { show: false });
          const allPresent = !options.numbered || allowed.every(label => this.obs.liveButton(label) !== undefined);
          const available = !allPresent ? [] : (options.arrows ? directions : allowed).filter((label, index) =>
            (!(options.cues || options.meter || row) || r.cue === index) && (options.arrows || this.obs.liveButton(label) !== undefined));
          return { ticket: r.ticket, revision: r.revision, available, data: typeof r.data === "string" ? r.data : undefined,
            ...(typeof r.sourceWindow === "number" && Number.isSafeInteger(r.sourceWindow) && r.sourceWindow > 0 && { sourceWindow: r.sourceWindow }),
            ...(r.stale instanceof AbortSignal && { stale: r.stale }) };
        }
      };
      const act: LiveHost["act"] = async (frame, choice, arrows, stop) => {
        const ref = arrows ? undefined : this.obs.liveButton(choice);
        if ((!arrows && !ref) || this.stopped) throw new Error("Live target disappeared");
        const action = arrows ? { kind: "press", key: choice } : { kind: "action", ref, name: "Press", located: true };
        const r = await this.once(action, false, stop, undefined, false, frame.ticket);
        delivered++;
        if (typeof r.dispatchMs === "number") dispatchMs.push(r.dispatchMs);
        return r.liveFocusChanged === true || !!r.observationError || (isRecord(r.action) && Array.isArray(r.action.opened) && r.action.opened.length > 0);
      };
      const warm = options.cues || options.meter || row ? async (stop: AbortSignal) => {
        const korean = /[가-힣]/.test(row ? JSON.stringify(row) : options.cues?.join("") ?? options.meter?.unit ?? "");
        await this.helper.request("warm-reading", { korean, overlap: true }, stop);
      } : undefined;
      const report = await runLive(options, { warm, sample, waitOnFrame: true, act, end: () => this.endFeed() }, model, signal);
      return { ...report, ...(thresholds && { rule: "thresholds" }), ...(dispatchMs.length ? { dispatchMs } : {}), ...(received ? { receivedFrames: received } : {}), ...(readAhead && { readAhead }) };
    });
  }

  async endFeed(): Promise<void> {
    if (!this.stopped) await this.helper.request("end-feed").catch(() => undefined);
  }

  async look(signal?: AbortSignal): Promise<HostImage> {
    return this.guard(async () => {
      const r = await this.helper.request("look", { pid: this.requirePid() }, signal);
      if (r.matchedTree !== true) throw new HostHelperError("SECURE_CAPTURE_REFUSED", "capture did not match the inspected window; no image was saved");
      const image = r.image;
      if (!isRecord(image) || image.mimeType !== "image/png" || typeof image.data !== "string") throw new Error("Malformed host image");
      const frame = isRecord(r.frame) && ["x", "y", "width", "height"].every(k => typeof (r.frame as Record<string, unknown>)[k] === "number")
        ? r.frame as HostFrame : undefined;
      return { mimeType: "image/png", data: image.data, width: Number(image.width) || 0, height: Number(image.height) || 0,
        ...(typeof r.liveFrames === "number" && r.liveFrames > 0 ? { liveFrames: r.liveFrames } : {}),
        ...(frame ? { frame } : {}), ...(r.staged === true ? { staged: true } : {}) };
    });
  }

  async act(action: HostAction, signal?: AbortSignal, confirm?: HostConfirm, visual = false): Promise<HostResult> {
    this.requireStandard();
    return this.guard(() => this.dispatch(action, true, signal, confirm, visual));
  }

  async steps(actions: HostAction[], signal?: AbortSignal, confirm?: HostConfirm, visual = false): Promise<HostResult> {
    this.requireStandard();
    return this.guard(async () => {
      const done: Record<string, unknown>[] = [];
      let granted = false;
      for (let i = 0; i < actions.length; i++) {
        if (signal?.aborted || this.stopped) throw new Error("Computer operation cancelled");
        const ask: HostConfirm | undefined = confirm && (async (summary, sig, title) => {
          if (granted) return true;
          const later = actions.slice(i + 1).map((a) => this.describe(a));
          granted = await confirm(later.length ? `${summary} (then: ${later.join(", ")})` : summary, sig, title);
          return granted;
        });
        try {
          const last = i === actions.length - 1;
          if (actions[i].kind === "wait") {
            done.push(await this.waitFor(actions[i], signal));
            if (last) return { steps: done, observation: await this.showNow(signal) };
            continue;
          }
          const r = await this.dispatch(await this.locate(actions[i], signal), last, signal, ask, visual);
          const { observation, observationError, ...step } = r;
          done.push(step);
          if (i === actions.length - 1) return { steps: done, ...(observation ? { observation } : { observationError }) };
          const opened = isRecord(step.action) && Array.isArray(step.action.opened) ? step.action.opened as { title?: string; kind: string }[] : [];
          if (opened.length && actions.slice(i + 1).some((a) => a.ref !== undefined || (isRecord(a.from) && a.from.ref !== undefined))) {
            const what = opened.map((w) => `${w.kind}${w.title ? ` “${w.title}”` : ""}`).join(", ");
            return { steps: done, halted: { step: i + 1, why: `a ${what} came up, and the steps after it named elements of the screen before it` },
              skipped: actions.length - i - 1, observation: await this.showNow(signal) };
          }
        } catch (e) {
          if (signal?.aborted || this.stopped) throw e;
          const error = (e as Error).message;
          const r = await this.helper.request("observe", { pid: this.requirePid(), full: false }, signal).catch(() => undefined);
          const observation = r?.tree !== undefined ? (({ changed: _, ...snap }) => snap)(this.obs.accept(r.tree, {})) : undefined;
          return { steps: done, failed: { step: i + 1, error }, skipped: actions.length - i - 1, ...(observation ? { observation } : {}) };
        }
      }
      return { steps: done };
    });
  }

  private describe(a: HostAction): string {
    const name = a.ref !== undefined ? this.obs.label(String(a.ref)) : typeof a.find === "string" ? a.find.trim() : undefined;
    return [a.kind, name ? `「${name}」` : "", typeof a.secret === "string" ? a.secret : ""].filter(Boolean).join(" ");
  }

  private async refresh(signal?: AbortSignal): Promise<void> {
    const r = await this.helper.request("observe", { pid: this.requirePid(), full: false }, signal);
    if (r.tree !== undefined) this.obs.accept(r.tree, { show: false });
  }

  private async showNow(signal?: AbortSignal): Promise<HostSnapshot> {
    const r = await this.helper.request("observe", { pid: this.requirePid(), full: false }, signal);
    const { changed: _, ...snap } = this.obs.accept(r.tree, {});
    return snap;
  }

  private async until<T>(test: () => T | undefined, ms: number, signal?: AbortSignal): Promise<T | undefined> {
    const end = Date.now() + ms;
    let interval = POLL_MS;
    for (;;) {
      if (signal?.aborted || this.stopped) throw new Error("Computer operation cancelled");
      const v = test();
      if (v !== undefined || Date.now() >= end) return v;
      await this.nextChange(Math.min(interval, end - Date.now()), signal);
      interval = Math.min(CHANGE_MS, interval * 2);
      await this.refresh(signal);
    }
  }

  private noChanges = false;

  private async nextChange(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error("Computer operation cancelled");
    if (!this.noChanges) {
      const r = await this.helper.request("changes", { pid: this.requirePid(), ms: Math.max(10, Math.round(ms)) }, signal).catch(() => undefined);
      if (signal?.aborted || this.stopped) throw new Error("Computer operation cancelled");
      if (typeof r?.changed === "boolean") return;
      this.noChanges = true;
    }
    await new Promise<void>((done, fail) => {
      const onAbort = () => { clearTimeout(t); fail(new Error("Computer operation cancelled")); };
      const t = setTimeout(() => { signal?.removeEventListener("abort", onAbort); done(); }, Math.min(ms, POLL_MS));
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async locate(action: HostAction, signal?: AbortSignal): Promise<HostAction> {
    if (action.find === undefined) return action;
    if (action.ref !== undefined) throw new Error("a step takes ref or find, not both");
    const phrase = typeof action.find === "string" ? action.find.trim() : "";
    if (!phrase || phrase.length > 120) throw new Error("find is the element's name as on screen (a short phrase)");
    const typing = action.kind === "type" || action.kind === "set-value";
    const got = await this.until(() => { const r = this.obs.locate(phrase, typing); return r.id || r.tied.length ? r : undefined; }, FIND_MS, signal);
    if (!got) throw new Error(`FIND_NOT_FOUND: nothing called “${phrase}” on screen after ${FIND_MS / 1000} s`);
    if (!got.id) throw new Error(`FIND_AMBIGUOUS: “${phrase}” fits ${got.tied.length}: ${got.tied.slice(0, 6).map((id) => this.obs.lineOf(id)).join("; ")}; use the ref of the one you mean`);
    const { find: _, ...rest } = action;
    return { ...rest, ref: this.obs.refOf(got.id), located: true };
  }

  private async waitFor(action: HostAction, signal?: AbortSignal): Promise<HostResult> {
    const phrase = typeof action.for === "string" ? action.for.trim() : "";
    const ms = Math.min(WAIT_MAX_MS, Math.max(200, typeof action.seconds === "number" ? action.seconds * 1000 : WAIT_MS));
    const t0 = Date.now();
    if (!phrase && action.for === undefined && typeof action.seconds === "number") {
      await this.until(() => undefined, ms, signal);
      return { kind: "wait", wait: { paused: true, after: Math.round((Date.now() - t0) / 100) / 10 } };
    }
    if (!phrase || phrase.length > 120) throw new Error("wait needs for (a short text to wait for on screen), or seconds alone to pause");
    const gone = action.gone === true;
    await this.refresh(signal);
    const ok = await this.until(() => (this.obs.has(phrase) !== gone ? true : undefined), ms, signal);
    if (!ok) throw new Error(`WAIT_TIMEOUT: “${phrase}” ${gone ? "still on screen" : "not on screen"} after ${Math.round(ms / 100) / 10} s`);
    return { kind: "wait", wait: { for: phrase, gone, after: Math.round((Date.now() - t0) / 100) / 10 } };
  }

  private async dispatch(action: HostAction, show: boolean, signal?: AbortSignal, confirm?: HostConfirm, visual = false) {
    const ordinary = () => this.once(action, show, signal, confirm, visual);
    if (!this.preferred || this.target?.kind !== "app" || action.kind !== "click" || action.ref === undefined ||
        action.pointer || action.button === "right" || action.count === 2 || this.finalStep(action)) return ordinary();
    const ref = this.obs.resolve(action.ref);
    const expected = this.obs.expect(action.ref, action.located === true);
    if (!expected.name || !["AXButton", "AXRadioButton"].includes(expected.role) || unsafeLiveLabel(expected.name)) return ordinary();
    let button;
    try { button = this.obs.liveButton(expected.name); } catch { return ordinary(); }
    if (button === undefined || this.obs.resolve(button) !== ref) return ordinary();
    let frame;
    try {
      frame = await this.helper.request("live-frame", { pid: this.target.pid, pixels: false, buttonOnly: true }, signal);
    } catch (error) {
      if (!(error instanceof HostHelperError) || error.code !== "LIVE_UNAVAILABLE" || signal?.aborted || this.stopped) throw error;
      this.preferred = false;
      return ordinary();
    }
    try {
      if (!frame.tree || typeof frame.ticket !== "string" || !frame.ticket || !Number.isSafeInteger(frame.revision)) {
        throw new Error("Live window changed. Observe before continuing.");
      }
      this.obs.accept(frame.tree, { show: false });
      const current = this.obs.liveButton(expected.name);
      if (current !== button || this.obs.resolve(current) !== ref || this.obs.expect(current, true).role !== expected.role) {
        throw new Error("Live button changed. Observe before continuing.");
      }
      const result = await this.once(action, show, signal, confirm, false, frame.ticket);
      if (result.liveFocusChanged || result.observationError) throw new Error("Live click delivered but the window changed. Observe before continuing. Do not repeat the click.");
      return result;
    } finally {
      await this.endFeed();
    }
  }

  private async once(action: HostAction, show: boolean, signal?: AbortSignal, confirm?: HostConfirm, visual = false, liveTicket?: string): Promise<HostResult> {
    const translated = this.translate(action);
    if (liveTicket) translated.liveTicket = liveTicket;
    const ref = action.ref ?? (isRecord(action.from) ? action.from.ref : undefined);
    const label = ref !== undefined ? this.obs.label(String(ref)) : undefined;
    const button = action.kind === "click" && ref !== undefined && this.obs.isButton(String(ref)) ? label : undefined;
    const final = this.finalStep(action);
    if (final) {
      if (visual) await this.endFeed();
      if (!confirm) throw new Error("APPROVAL_UNAVAILABLE: this step sends or pays, and only the user's yes on a card lets it; no card can be shown here, so nothing was sent. Ask the user to do this step");
      if (await confirm(final, signal, FINAL_TITLE) !== true) throw new Error("APPROVAL_DENIED: the user did not allow this send or payment; nothing was sent. Don't send it another way: tell the user, or ask what to change");
      if (signal?.aborted || this.stopped) throw new Error("Computer operation cancelled");
    }
    const typedInto = this.typedInto(action);
    if (action.kind === "fill-secret") await this.helper.takeSecret(String(action.secret), signal);
    const prepared = await this.helper.request("prepare", { pid: this.requirePid(), action: translated, ...(visual ? { visual: true } : {}) }, signal);
    let r: HostResult;
    if (prepared.required === true || action.kind === "fill-secret") {
      try {
        if (signal?.aborted || this.stopped) throw new Error("Computer operation cancelled");
        if (typeof prepared.approval !== "string" || typeof prepared.summary !== "string") throw new Error("Missing secure confirmation target");
        if (!confirm) throw new Error("APPROVAL_UNAVAILABLE: confirm this action in the app; nothing was sent");
        if (await confirm(prepared.summary, signal) !== true) throw new Error("APPROVAL_DENIED: nothing was sent");
        if (signal?.aborted || this.stopped) throw new Error("Computer operation cancelled");
        r = await this.helper.request("commit-approval", { approval: prepared.approval }, signal);
      } finally {
        await this.helper.request("cancel-approval").catch(() => undefined);
      }
    } else {
      if (signal?.aborted || this.stopped) throw new Error("Computer operation cancelled");
      r = await this.helper.request("act", { pid: this.requirePid(), action: translated, ...(visual ? { visual: true } : {}) }, signal);
    }
    if (!liveTicket && r.backgroundPreserved === false && r.userInput !== true) {
      this.obs.invalidate();
      throw new Error(r.selfActivated
        ? "The app brought itself to the front and the user's app could not be put back in front; observe, and tell the user if they need to switch back"
        : "Action changed the foreground or cursor; this cannot be done in the background");
    }
    if (final) this.box = undefined;
    else if (typedInto) {
      const text = String(action.kind === "type" ? action.text ?? "" : action.value ?? "");
      this.box = !text ? undefined : action.kind === "type" && this.box && this.box.id === typedInto.id ? { ...this.box, text: this.box.text + text } : { id: typedInto.id, text };
    }
    const seen = r.tree !== undefined ? this.obs.accept(r.tree, { show }) : undefined;
    let pressAgain: string | undefined;
    if (seen) {
      if (this.pressedAway && this.pressedAway !== button && this.obs.hasButton(this.pressedAway)) {
        pressAgain = this.pressedAway;
        this.pressedAway = undefined;
      }
      if (button && seen.changed && !this.obs.hasButton(button)) this.pressedAway = button;
    }
    const opened = Array.isArray(r.openedWindows) ? r.openedWindows.filter(isRecord).slice(0, 4).map((w) => ({
      kind: typeof w.kind === "string" ? w.kind : "window", ...(typeof w.title === "string" ? { title: w.title } : {}),
      buttons: Array.isArray(w.buttons) ? w.buttons.filter((b): b is string => typeof b === "string").slice(0, 8) : [],
    })) : [];
    const effect = action.kind === "fill-secret" ? "delivered" : seen ? (seen.changed ? "changed" : "no_change") : "unknown";
    const observation = seen && show ? (({ changed: _, ...snap }) => snap)(seen) : undefined;
    return {
      kind: action.kind, ...(ref !== undefined ? { ref: String(ref).replace(/^\[|\]$/g, "") } : {}),
      action: { ok: true, effect, ...(typeof r.via === "string" ? { via: r.via } : {}),
        ...(typeof r.typed === "string" ? { typed: r.typed } : {}),
        ...(Array.isArray(r.keys) && r.keys.length ? { keys: r.keys.filter((k): k is string => typeof k === "string") } : {}),
        ...(r.verified === false ? { verified: false, ...(typeof r.valueNow === "string" ? { valueNow: r.valueNow } : {}) } : {}),
        ...(opened.length ? { opened } : {}),
        ...(typeof r.menuItem === "string" ? { menuItem: r.menuItem } : {}),
        ...(r.clipboardRestored === false ? { clipboardKept: true } : {}),
        ...(r.selfActivated ? { selfActivated: true, restored: r.restored === true } : {}),
        ...(r.dropInApp === false ? { dropOutside: true } : {}),
        ...(r.raisedOverUser === true ? { raisedOverUser: true, orderRestored: r.orderRestored === true } : {}),
        ...(pressAgain ? { pressAgain } : {}) },
      ...(typeof r.dispatchMs === "number" ? { dispatchMs: r.dispatchMs } : {}),
      ...(r.liveFocusChanged === true || (liveTicket && r.backgroundPreserved === false && r.userInput !== true) ? { liveFocusChanged: true } : {}),
      ...(typeof r.dragMs === "number" ? { dragMs: r.dragMs } : {}), ...(label ? { label } : {}),
      ...(observation ? { observation } : seen ? {} : { observationError: "NO_WINDOW" }),
    };
  }

  private typedInto(action: HostAction): { id?: string } | undefined {
    if (action.kind !== "type" && action.kind !== "set-value") return undefined;
    const node = action.ref !== undefined ? this.obs.node(String(action.ref)) : this.obs.focused();
    if (!node) return action.ref === undefined && messengerApp(...this.apps) ? {} : undefined;
    return messageField(node) ? { id: node.id } : undefined;
  }

  private finalStep(action: HostAction): string | undefined {
    if (this.target?.kind !== "app") return undefined;
    const where = [this.apps[0], this.obs.screen()].filter(Boolean).join(" · ");
    const chat = messengerApp(...this.apps);
    const focused = this.obs.focused();
    const shown = (n: HostNode | undefined) => (messageField(n) && typeof n!.value === "string" && n!.value.trim() ? n!.value : undefined);
    const text = (this.box?.id ? shown(this.obs.node(this.box.id)) : undefined) ?? this.box?.text ?? (chat ? shown(focused) : undefined);
    const words = text ? `\n보낼 글: “${clip(text)}”` : "";
    const ref = action.ref !== undefined ? String(action.ref) : undefined;
    const press = (name: string | undefined) => {
      const kind = finalKind(name);
      return kind ? `${where}: 「${clip(name!, 60)}」 누르기${kind === "send" ? words : ""}` : undefined;
    };
    switch (action.kind) {
      case "click":
        return action.button === "right" || ref === undefined ? undefined : press(this.obs.pressName(ref));
      case "action": {
        const name = String(action.name ?? "").replace(/^AX/, "");
        return ref !== undefined && ["Press", "Confirm", "Pick", "Open"].includes(name) ? press(this.obs.pressName(ref)) : undefined;
      }
      case "menu": {
        const path = Array.isArray(action.path) ? action.path.map((p) => String(p).trim()).filter(Boolean) : [];
        const kind = finalKind(path[path.length - 1]);
        return kind ? `${where}: 메뉴 ${path.join(" › ")}${kind === "send" ? words : ""}` : undefined;
      }
      case "press": {
        const key = String(action.key ?? "").toLowerCase();
        const onIt = (sendKey(key, action.modifiers) || key === "space") && focused ? press(this.obs.pressName(focused.id)) : undefined;
        if (onIt || !chat || !sendKey(key, action.modifiers)) return onIt;
        const inBox = focused ? messageField(focused) && (!!shown(focused) || (!!this.box && (!this.box.id || this.box.id === focused.id))) : !!this.box;
        return inBox ? `${where}: 메시지 칸에서 ${key === "enter" ? "Enter" : "Return"} — 칸의 글이 보내져요${words}` : undefined;
      }
      case "type": {
        if (!chat || !/[\r\n]/.test(String(action.text ?? "")) || !this.typedInto(action)) return undefined;
        return `${where}: 메시지 칸에 줄바꿈이 든 글 입력 — 줄바꿈에서 보내질 수 있어요\n글: “${clip((this.box?.text ?? "") + String(action.text))}”`;
      }
      case "click-at":
        return chat && this.box ? `${where}: 화면의 한 점 (${action.x}, ${action.y}) 누르기 — 보내기 버튼이면 입력한 글이 보내져요${words}` : undefined;
      default:
        return undefined;
    }
  }

  private translate(action: HostAction): Record<string, unknown> {
    const located = action.located === true;
    const at = (r: unknown) => ({ ref: this.obs.resolve(r), expect: this.obs.expect(r, located) });
    switch (action.kind) {
      case "click": return {
        kind: "press-action", ...at(action.ref), action: "AXPress", fallbackClick: true,
        count: action.count === 2 ? 2 : 1, button: action.button === "right" ? "right" : "left",
        ...(action.pointer === true ? { pointer: true } : {}),
      };
      case "action": {
        const name = String(action.name ?? "").trim();
        if (!/^(AX)?[A-Za-z]{2,40}$/.test(name)) throw new Error("action needs the name of an action the element lists");
        const ax = name.startsWith("AX") ? name : `AX${name}`;
        if (ax === "AXRaise") throw new Error("Raise would bring the window in front of the user's; act on it where it is (click, set-value, action)");
        return { kind: "press-action", ...at(action.ref), action: ax };
      }
      case "fill-secret": {
        if (Object.keys(action).some(k => !["kind", "ref", "secret", "located"].includes(k)) ||
            typeof action.secret !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(action.secret)) {
          throw new Error("fill-secret takes only ref and a saved secret name, never text or value");
        }
        return { kind: "fill-secret", ...at(action.ref), secret: action.secret };
      }
      case "set-value": return { kind: "set-value", ...at(action.ref), value: String(action.value ?? "") };
      case "menu": {
        const path = Array.isArray(action.path) ? action.path.map((p) => String(p).trim()).filter(Boolean) : [];
        if (!path.length || path.length > 6) throw new Error("menu needs path: 1–6 titles from the menu bar down");
        const window = this.obs.windowId();
        return { kind: "menu", path, ...(window ? { window } : {}) };
      }
      case "type": {
        const paste = action.paste === true ? { paste: true } : {};
        return action.ref !== undefined ? { kind: "type", ...at(action.ref), text: String(action.text ?? ""), ...paste } : { kind: "type", text: String(action.text ?? ""), ...paste };
      }
      case "press": {
        const window = this.obs.windowId();
        return { kind: "press", key: String(action.key), modifiers: action.modifiers ?? [], ...(window ? { window } : {}) };
      }
      case "click-at": return { kind: "click-at", x: pixel(action.x, "x"), y: pixel(action.y, "y"), button: action.button ?? "left", count: action.count ?? 1 };
      case "scroll": {
        const where = action.ref !== undefined ? at(action.ref) : { x: pixel(action.x, "x"), y: pixel(action.y, "y") };
        return { kind: "scroll", ...where, direction: String(action.direction ?? "down"), amount: Number(action.amount ?? 3) };
      }
      case "drag": {
        const end = (value: unknown, name: string): { ref: string } | Point => {
          if (!isRecord(value)) throw new Error(`drag ${name} must be {ref} or {x, y}`);
          if (value.ref !== undefined) {
            if (value.x !== undefined || value.y !== undefined) throw new Error(`drag ${name} takes either ref or x/y`);
            return at(value.ref);
          }
          return { x: pixel(value.x, `${name}.x`), y: pixel(value.y, `${name}.y`) };
        };
        const from = end(action.from, "from"), to = end(action.to, "to");
        if (("ref" in from) !== ("ref" in to)) throw new Error("drag ends must be the same kind: both refs or both pixels");
        return { kind: "drag", from, to };
      }
      default: throw new Error(`Action ${action.kind} is not supported in background host mode`);
    }
  }

  async stop(): Promise<HostResult> {
    if (this.stopped) return { stopped: true };
    this.stopped = true;
    this.obs.reset();
    if (this.target !== undefined) {
      const pid = this.target.kind === "approval" ? this.target.home : this.target.pid;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.helper.request("release", { pid }).catch(() => undefined),
        new Promise((r) => { timer = setTimeout(r, RELEASE_WAIT_MS); }),
      ]);
      clearTimeout(timer);
    }
    this.helper.stop();
    return { stopped: true };
  }

  resetObservations(): void { this.obs.invalidate(); }

  private requirePid(): number {
    if (!this.target || this.stopped) throw new Error("No active host session");
    return this.target.pid;
  }
  private async guard<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error("Host session operation already in progress");
    this.busy = true;
    try { return await work(); } finally { this.busy = false; }
  }
}
