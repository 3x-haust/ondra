// Windows computer use: the `computer` tool's host ops (computer-host.ts) answered by cua-driver
// (trycua/cua, MIT; cua-driver-install.ts fetches the pinned build) over MCP on stdio.
//
// CuaHostHelper speaks the same ops as the Mac helper (launch, observe, look, prepare, act,
// release), so ComputerHostSession's refs, deltas, find, wait and steps work unchanged. Rules
// of its own:
//   - Every op but release first asks the consent gate (windows-consent.ts): the app must have
//     been approved at this PC, in this session, for this very process.
//   - Input is only ever sent with delivery_mode "background". When the driver says an action
//     cannot be done without bringing the app forward, that is reported as a refusal; Ondra
//     never escalates to foreground delivery on Windows.
//   - Terminals, shells, system tools, password managers, uninstallers and Ondra itself are
//     refused by name before anything is launched, and again by the name the driver reports.
//   - Password fields are read redacted by the driver and are never typed or set here.
//   - Pixels are refreshed before each pixel action and the model's point is mapped from the
//     picture it saw to the one just taken (exact, inset by the window frame, or evenly
//     shrunk); a resized window or any other mismatch is refused, never guessed.
//   - cmd in a shortcut means ctrl (cua-driver reads cmd as the Windows key: cmd+s would
//     open Search).

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { HostHelperError, type HostHelper, type HostNode, type HostResult } from "./computer-host";
import type { WindowsConsentGate } from "./windows-consent";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// ── MCP over stdio ──────────────────────────────────────────────────────────

export type ToolResult = { content: Record<string, unknown>[]; structured: Record<string, unknown>; isError: boolean; text: string };
export interface DriverClient {
  /** tool name → the argument names its input schema takes */
  readonly tools: Map<string, Set<string>>;
  call(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<ToolResult>;
  stop(): void;
}

const MAX_LINE = 64 * 1024 * 1024;
const CALL_MS = 60_000;

/** One `cua-driver mcp` process: newline-delimited JSON-RPC 2.0, legacy MCP initialize. */
export class McpStdioClient implements DriverClient {
  readonly tools = new Map<string, Set<string>>();
  private child?: ChildProcessWithoutNullStreams;
  private buffer = "";
  private seq = 0;
  private closed = false;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly command: string, private readonly args: string[] = ["mcp"], private readonly env: Record<string, string | undefined> = driverEnv(process.env)) {}

  async start(signal?: AbortSignal): Promise<void> {
    const child = spawn(this.command, this.args, { stdio: ["pipe", "pipe", "pipe"], env: this.env, windowsHide: true });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c: string) => this.onData(c));
    child.stderr.resume();
    child.stdin.on("error", (e) => this.fail(e));
    child.on("close", () => this.fail(new Error("cua-driver exited")));
    child.on("error", (e) => this.fail(e));
    await this.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ondra", version: "1" } }, signal);
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await this.rpc("tools/list", cursor ? { cursor } : {}, signal) as { tools?: unknown[]; nextCursor?: string };
      for (const t of r?.tools ?? []) {
        if (!isRecord(t) || typeof t.name !== "string") continue;
        const props = isRecord(t.inputSchema) && isRecord(t.inputSchema.properties) ? Object.keys(t.inputSchema.properties) : [];
        this.tools.set(t.name, new Set(props));
      }
      cursor = typeof r?.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
  }

  async call(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs = CALL_MS): Promise<ToolResult> {
    const r = await this.rpc("tools/call", { name, arguments: args }, signal, timeoutMs);
    if (!isRecord(r)) throw new Error(`cua-driver ${name}: malformed result`);
    const content = Array.isArray(r.content) ? r.content.filter(isRecord) : [];
    const text = content.filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text as string).join("\n");
    return { content, structured: isRecord(r.structuredContent) ? r.structuredContent : {}, isError: r.isError === true, text };
  }

  stop(): void {
    this.fail(new Error("cua-driver stopped"));
    try { this.child?.stdin.end(); } catch { /* closing */ }
    this.child?.kill();
    this.child = undefined;
  }

  private send(msg: unknown): void {
    if (!this.child || this.closed) throw new Error("cua-driver is not running");
    this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  private rpc(method: string, params: unknown, signal?: AbortSignal, timeoutMs = CALL_MS): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("cua-driver is not running"));
    if (signal?.aborted) return Promise.reject(new Error("Computer operation cancelled"));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`cua-driver ${method} timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      signal?.addEventListener("abort", () => { if (this.pending.delete(id)) { clearTimeout(timer); reject(new Error("Computer operation cancelled")); } }, { once: true });
      try { this.send({ jsonrpc: "2.0", id, method, params }); }
      catch (e) { this.pending.delete(id); clearTimeout(timer); reject(e as Error); }
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE) { this.stop(); return; }
    let nl: number;
    while ((nl = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      let msg: unknown;
      try { msg = JSON.parse(line); } catch { continue; }
      if (!isRecord(msg)) continue;
      // a request from the driver (ping, sampling, roots): answer, granting nothing
      if (typeof msg.method === "string") {
        if (msg.id !== undefined) this.send(msg.method === "ping" ? { jsonrpc: "2.0", id: msg.id, result: {} } : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not supported" } });
        continue;
      }
      const p = typeof msg.id === "number" ? this.pending.get(msg.id) : undefined;
      if (!p) continue;
      this.pending.delete(msg.id as number);
      clearTimeout(p.timer);
      if (isRecord(msg.error)) p.reject(new Error(`cua-driver: ${String(msg.error.message ?? "error")}`));
      else p.resolve(msg.result);
    }
  }

  private fail(e: Error): void {
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(e); }
    this.pending.clear();
  }
}

/** The driver's environment: the engine's, with cua-driver's telemetry off. */
export function driverEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  return { ...env, CUA_DRIVER_RS_TELEMETRY_ENABLED: "0", CUA_TELEMETRY_ENABLED: "0", DO_NOT_TRACK: "1" };
}

// ── Pure rules ──────────────────────────────────────────────────────────────

/** A shortcut as cua-driver takes it on Windows: cmd → ctrl, Mac key names → Windows ones. */
export function windowsKeys(key: string, modifiers: readonly string[] = []): { key: string; modifiers: string[] } {
  const mods: string[] = [];
  for (const m of modifiers) {
    const w = ({ cmd: "ctrl", command: "ctrl", meta: "ctrl", ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", shift: "shift" } as Record<string, string>)[String(m).toLowerCase()];
    if (!w) throw new Error(`Unknown modifier ${m}: use cmd/ctrl, alt or shift`);
    if (!mods.includes(w)) mods.push(w);
  }
  mods.sort((a, b) => ["ctrl", "alt", "shift"].indexOf(a) - ["ctrl", "alt", "shift"].indexOf(b));
  const k = String(key ?? "").trim();
  const lower = k.toLowerCase();
  const named: Record<string, string> = {
    // a Mac's delete is backspace; its forward delete is Windows' Delete
    delete: "backspace", backspace: "backspace", forwarddelete: "delete",
    return: "return", enter: "return", escape: "escape", esc: "escape", tab: "tab", space: "space",
    home: "home", end: "end", pageup: "pageup", pagedown: "pagedown",
    up: "up", down: "down", left: "left", right: "right", uparrow: "up", downarrow: "down", leftarrow: "left", rightarrow: "right",
    plus: "+", equal: "=", minus: "-",
  };
  let out: string | undefined = named[lower];
  if (!out && /^f([1-9]|1[0-2])$/.test(lower)) out = lower;
  if (!out && [...k].length === 1 && /^[\x21-\x7e]$/.test(k)) out = lower;
  if (!out) throw new Error(`Unknown key ${JSON.stringify(key)}`);
  return { key: out, modifiers: mods };
}

// Apps whose control hands over the PC itself (a shell runs anything; the others change the
// system, hold passwords, remove programs, or are Ondra and its driver).
const DENIED_EXACT = new Set(["cmd", "command prompt", "wt", "bash", "sh", "zsh", "wsl", "wslhost", "conhost", "openconsole", "mintty", "explorer", "file explorer",
  "control", "control panel", "settings", "systemsettings", "mmc", "msconfig", "services", "eventvwr", "gpedit", "secpol", "consent", "credentialuibroker",
  "logonui", "lockapp", "ondra", "cua-driver", "cua-driver-uia", "keeper", "enpass", "roboform", "sudo", "runas", "msiexec", "certmgr", "lusrmgr",
  // script hosts and interpreters run whatever they are given
  "node", "bun", "deno", "python", "python3", "py", "pythonw", "ruby", "perl", "wscript", "cscript", "mshta", "rundll32", "regsvr32"]);
const DENIED_PART = ["powershell", "pwsh", "terminal", "windowsterminal", "git-bash", "alacritty", "wezterm", "putty", "regedit", "regedt32", "registry editor",
  "taskmgr", "task manager", "immersivecontrolpanel", "1password", "bitwarden", "keepass", "lastpass", "dashlane", "nordpass", "proton pass", "uninstall", "dev.3xhaust.ondra"];

/** Why this app may not be used, or undefined. Takes a name, an exe path or an AUMID. */
export function deniedApp(app: string): string | undefined {
  const raw = app.trim().toLowerCase();
  const base = raw.split(/[\\/]/).pop() ?? raw;
  const name = base.replace(/\.(exe|lnk|bat|cmd|ps1)$/, "").replace(/!.*$/, "").trim();
  const family = name.replace(/_[a-z0-9]{13}$/, "");
  const hit = DENIED_EXACT.has(name) || DENIED_EXACT.has(family) || DENIED_PART.some((p) => raw.includes(p)) || /^unins\d*$/.test(name) || /\.(bat|cmd|ps1|vbs|js|msi)$/.test(base);
  return hit ? `${app} is not allowed for computer use on Windows (shells, terminals, system tools, password managers, uninstallers and Ondra itself are off limits); ask the user to do this step` : undefined;
}

export type Size = { width: number; height: number };

/**
 * A point the model read off the picture it saw, in the picture just taken of the same window.
 * exact: the same size · inset: the same window with or without its 1-px frame · evenly
 * shrunk or grown: the same aspect (within 2 px), scaled at the pixel's centre. Anything else
 * is refused rather than guessed.
 */
export function mapPoint(p: { x: number; y: number }, seen: Size, now: Size): { x: number; y: number } {
  if (!Number.isInteger(p.x) || !Number.isInteger(p.y) || p.x < 0 || p.y < 0 || p.x >= seen.width || p.y >= seen.height) {
    throw new Error(`(${p.x}, ${p.y}) is outside the latest look (${seen.width}×${seen.height})`);
  }
  if (now.width === seen.width && now.height === seen.height) return { x: p.x, y: p.y };
  const dw = now.width - seen.width, dh = now.height - seen.height;
  if (Math.abs(dw) === 2 && dw === dh) {
    const d = dw / 2;
    return { x: Math.min(now.width - 1, Math.max(0, p.x + d)), y: Math.min(now.height - 1, Math.max(0, p.y + d)) };
  }
  const sx = now.width / seen.width, sy = now.height / seen.height;
  // the same aspect: the other side scaled by one side's ratio is off by at most 2 px
  if (Math.abs(seen.height * sx - now.height) <= 2 && Math.abs(seen.width * sy - now.width) <= 2) {
    return { x: Math.min(now.width - 1, Math.floor((p.x + 0.5) * sx)), y: Math.min(now.height - 1, Math.floor((p.y + 0.5) * sy)) };
  }
  throw new Error(`the window's picture changed shape since the look (${seen.width}×${seen.height} → ${now.width}×${now.height}); look again`);
}

// UI Automation control types, as the Mac screen renderer names them.
const ROLES: Record<string, string> = {
  Button: "AXButton", SplitButton: "AXMenuButton", CheckBox: "AXCheckBox", RadioButton: "AXRadioButton", ComboBox: "AXComboBox",
  Edit: "AXTextField", Document: "AXTextArea", Hyperlink: "AXLink", Text: "AXStaticText", Image: "AXImage", List: "AXList",
  ListItem: "AXRow", Menu: "AXMenu", MenuBar: "AXMenuBar", MenuItem: "AXMenuItem", Tab: "AXTabGroup", TabItem: "AXTab",
  Tree: "AXOutline", TreeItem: "AXRow", DataGrid: "AXTable", Table: "AXTable", DataItem: "AXCell", Header: "AXGroup",
  HeaderItem: "AXHeaderItem", Slider: "AXSlider", Spinner: "AXIncrementor", ProgressBar: "AXProgressIndicator",
  ScrollBar: "AXScrollBar", ToolBar: "AXToolbar", AppBar: "AXToolbar", StatusBar: "AXGroup", TitleBar: "AXGroup", Group: "AXGroup",
  Pane: "AXGroup", Custom: "AXGroup", Calendar: "AXGroup", SemanticZoom: "AXGroup", Window: "AXWindow", Thumb: "AXValueIndicator",
  ToolTip: "AXHelpTag", Separator: "AXSplitter", Unknown: "AXUnknown",
};
const EDITABLE = new Set(["Edit", "Document", "ComboBox"]);
const TOGGLE = new Set(["CheckBox", "RadioButton"]);

/** Where an element on the screen can be acted on: its token in the latest read of its window. */
export type Target = { token: string; windowId: number; pid: number; password: boolean; frame?: { x: number; y: number; w: number; h: number } };

type Row = { index?: number; parent?: number; role: string; label?: string; value?: string; enabled?: boolean; selected?: boolean;
  password?: boolean; actions: string[]; token?: string; frame?: { x: number; y: number; w: number; h: number } };

const frameOf = (v: unknown) => isRecord(v) && ["x", "y", "w", "h"].every((k) => typeof v[k] === "number") ? v as { x: number; y: number; w: number; h: number } : undefined;

/**
 * One window's read (get_window_state, tree_format elements) as a host tree. Ids are built from
 * the path of roles and names, not from the driver's numbers, so an element keeps its ref when
 * rows are inserted before it; a field whose only name is its text is keyed by its place.
 */
export function windowTree(win: { windowId: number; pid: number; title?: string }, s: Record<string, unknown>): { node: HostNode; targets: Map<string, Target> } {
  const rows: Row[] = [];
  for (const e of Array.isArray(s.elements) ? s.elements : []) {
    if (!isRecord(e) || typeof e.element_index !== "number" || typeof e.role !== "string") continue;
    rows.push({ index: e.element_index, parent: typeof e.parent_index === "number" ? e.parent_index : undefined, role: e.role,
      label: typeof e.label === "string" ? e.label : undefined, value: typeof e.value === "string" ? e.value : undefined,
      enabled: typeof e.enabled === "boolean" ? e.enabled : undefined, selected: typeof e.selected === "boolean" ? e.selected : undefined,
      password: e.is_password === true, actions: Array.isArray(e.actions) ? e.actions.filter((a): a is string => typeof a === "string") : [],
      token: typeof e.element_token === "string" ? e.element_token : undefined, frame: frameOf(e.frame) });
  }
  for (const o of Array.isArray(s.observations) ? s.observations : []) {
    if (!isRecord(o) || typeof o.role !== "string") continue;
    rows.push({ parent: typeof o.parent_index === "number" ? o.parent_index : undefined, role: o.role,
      label: typeof o.label === "string" ? o.label : undefined, value: typeof o.value === "string" ? o.value : undefined, actions: [], frame: frameOf(o.frame) });
  }
  const indexed = new Map(rows.filter((r) => r.index !== undefined).map((r) => [r.index!, r]));
  const kids = new Map<number | undefined, Row[]>();
  for (const r of rows) {
    const p = r.parent !== undefined && indexed.has(r.parent) && r.parent !== r.index ? r.parent : undefined;
    kids.set(p, [...(kids.get(p) ?? []), r]);
  }
  const targets = new Map<string, Target>();
  const rootId = `w${win.windowId}`;
  const seen = new Set<number>();
  const build = (r: Row, parentId: string, ordinal: Map<string, number>, depth: number): HostNode => {
    const named = r.label !== undefined && !(EDITABLE.has(r.role) && r.label === r.value) ? r.label : undefined;
    const stem = `${r.role}:${(named ?? "").replace(/\s+/g, " ").slice(0, 40)}`;
    const n = ordinal.get(stem) ?? 0;
    ordinal.set(stem, n + 1);
    const id = `${parentId}/${stem}#${n}`;
    const node: HostNode = { id, role: ROLES[r.role] ?? `AX${r.role.replace(/[^A-Za-z]/g, "") || "Unknown"}` };
    if (r.role === "Text") node.value = r.label ?? r.value;
    else {
      if (named) node.title = named;
      if (TOGGLE.has(r.role) && r.selected !== undefined) node.value = r.selected ? "1" : "0";
      else if (r.value !== undefined && !r.password) node.value = r.value;
    }
    if (r.enabled === false) node.enabled = false;
    if (r.password) node.secure = true;
    if (r.actions.includes("set_value") && !EDITABLE.has(r.role) && r.role !== "Text") node.settable = true;
    if (r.actions.some((a) => ["invoke", "toggle", "select"].includes(a))) node.actions = ["AXPress"];
    if (r.token) targets.set(id, { token: r.token, windowId: win.windowId, pid: win.pid, password: r.password === true, ...(r.frame ? { frame: r.frame } : {}) });
    if (r.index !== undefined && depth < 60 && !seen.has(r.index)) {
      seen.add(r.index);
      const inner = new Map<string, number>();
      const children = ordered(kids.get(r.index) ?? []).map((c) => build(c, id, inner, depth + 1));
      if (children.length) node.children = children;
    }
    return node;
  };
  const top = new Map<string, number>();
  const children = ordered(kids.get(undefined) ?? []).map((r) => build(r, rootId, top, 0));
  const title = typeof s.window_title === "string" ? s.window_title : win.title;
  return { node: { id: rootId, role: "AXWindow", ...(title ? { title } : {}), ...(children.length ? { children } : {}) }, targets };
}

/** Siblings in reading order: top to bottom, then left to right, when every one has a place on screen. */
function ordered(rows: Row[]): Row[] {
  if (rows.length < 2 || !rows.every((r) => r.frame && r.frame.w > 0 && r.frame.h > 0)) return rows;
  return [...rows].sort((a, b) => (a.frame!.y - b.frame!.y) || (a.frame!.x - b.frame!.x));
}

// ── The host ops over cua-driver ────────────────────────────────────────────

type WindowRec = { windowId: number; pid: number; title?: string; z?: number; onScreen: boolean; minimized: boolean; bounds?: { x: number; y: number; width: number; height: number }; app?: string };
type Look = { windowId: number; pid: number; size: Size; bounds?: WindowRec["bounds"] };

/** The long edge of a look: fits the image limits of the models Ondra uses, so no one scales it again. */
export const LOOK_MAX = 1280;
const SETTLE_MS = 200;
const WINDOW_WAIT_MS = 5000;
const MAX_WINDOWS = 4;

export type CuaHostOptions = {
  gate: WindowsConsentGate;
  /** cua-driver.exe, installed and checked (cua-driver-install.ts) */
  driver: (signal?: AbortSignal) => Promise<string>;
  /** a started client for that executable */
  connect?: (exe: string, signal?: AbortSignal) => Promise<DriverClient>;
  sleep?: (ms: number) => Promise<void>;
};

const defaultConnect = async (exe: string, signal?: AbortSignal): Promise<DriverClient> => {
  const c = new McpStdioClient(exe);
  try { await c.start(signal); } catch (e) { c.stop(); throw e; }
  return c;
};

export class CuaHostHelper implements HostHelper {
  private client?: DriverClient;
  private app?: string;
  private pid?: number;
  private targets = new Map<string, Target>();
  private windows: WindowRec[] = [];
  private lastLook?: Look;
  /** what start found worth saying: the app came over the user's window */
  launchNote?: string;

  constructor(private readonly opts: CuaHostOptions) {}

  start(): void { /* the driver starts with the first launch, after the app is approved */ }

  async takeSecret(): Promise<void> {
    throw new HostHelperError("UNSUPPORTED", "saved secrets cannot be filled on Windows; ask the user to type it");
  }

  stop(): void {
    if (this.app) this.opts.gate.revoke(this.app);
    this.client?.stop();
    this.client = undefined;
    this.targets.clear();
    this.lastLook = undefined;
  }

  async request(op: string, params: Record<string, unknown> = {}, signal?: AbortSignal): Promise<HostResult> {
    switch (op) {
      case "launch": return this.launch(String(params.app ?? ""), signal);
      case "release": return this.release(signal);
      case "prepare": this.allowed(params.pid); return { required: false };
      case "cancel-approval": return {};
      case "observe": this.allowed(params.pid); return { tree: await this.read(signal) };
      case "look": this.allowed(params.pid); return this.look(signal);
      case "act": this.allowed(params.pid); return this.act(isRecord(params.action) ? params.action : {}, signal);
      // no change events from the driver: ComputerHostSession reads the screen on a clock instead
      case "changes": throw new HostHelperError("UNSUPPORTED", "no change events on Windows");
      case "targets": case "target": case "resume": throw new HostHelperError("UNSUPPORTED", "approval targets are a Mac feature; on Windows use the app's own window");
      default: throw new HostHelperError("UNSUPPORTED", `${op} is not available on Windows`);
    }
  }

  private allowed(pid: unknown): void {
    if (!this.app || this.pid === undefined || pid !== this.pid) throw new HostHelperError("NO_SESSION", "no approved Windows app in this session");
    this.opts.gate.check(this.app, this.pid);
  }

  private sleep(ms: number): Promise<void> { return (this.opts.sleep ?? ((t) => new Promise((r) => setTimeout(r, t))))(ms); }

  private async call(name: string, args: Record<string, unknown>, signal?: AbortSignal, timeoutMs?: number): Promise<ToolResult> {
    const c = this.client;
    if (!c) throw new HostHelperError("NO_SESSION", "cua-driver is not running");
    if (!c.tools.has(name)) throw new HostHelperError("UNSUPPORTED", `this cua-driver has no ${name}; that is not available on Windows here`);
    const r = await c.call(name, args, signal, timeoutMs);
    if (r.isError) throw refusal(name, r);
    return r;
  }

  private async launch(app: string, signal?: AbortSignal): Promise<HostResult> {
    const denied = deniedApp(app);
    if (denied) throw new HostHelperError("APP_DENIED", denied);
    // the person at the PC first: nothing is started or read before they approve
    await this.opts.gate.ensure(app, signal);
    // from here stop() takes the approval back, also when the start fails
    this.app = app;
    const exe = await this.opts.driver(signal);
    this.client = await (this.opts.connect ?? defaultConnect)(exe, signal);
    for (const t of ["launch_app", "list_windows", "get_window_state"]) {
      if (!this.client.tools.has(t)) throw new HostHelperError("UNSUPPORTED", `this cua-driver has no ${t}`);
    }
    const before = await this.listAll(signal).catch(() => [] as WindowRec[]);
    const how = /![^\\/]+$/.test(app) && !app.includes("\\") ? { aumid: app } : /^[A-Za-z]:\\/.test(app) ? { path: app } : { name: app };
    const r = await this.call("launch_app", how, signal);
    const pid = r.structured.pid;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) throw new HostHelperError("LAUNCH_FAILED", "cua-driver returned no pid");
    const shown = typeof r.structured.name === "string" ? r.structured.name : "";
    const deniedAs = shown && deniedApp(shown);
    if (deniedAs) throw new HostHelperError("APP_DENIED", deniedAs);
    this.pid = pid;
    this.opts.gate.bind(app, pid);
    // a cold start has no window for a moment (a packaged app's frame comes later)
    const end = Date.now() + WINDOW_WAIT_MS;
    for (;;) {
      this.windows = await this.listOwn(signal);
      if (this.windows.length || Date.now() >= end) break;
      await this.sleep(250);
    }
    for (const w of this.windows) {
      const d = w.app && deniedApp(w.app);
      if (d) throw new HostHelperError("APP_DENIED", d);
    }
    const after = await this.listAll(signal).catch(() => [] as WindowRec[]);
    this.launchNote = cameOver(before, after, new Set(this.windows.map((w) => w.windowId)))
      ? "Its window opened over the user's window (not focused: their keys still go to their app). Ondra cannot push it back under theirs on Windows yet."
      : undefined;
    return { pid, mode: "windows:cua-driver", ...(shown && shown !== app ? { path: shown } : {}) };
  }

  private async release(signal?: AbortSignal): Promise<HostResult> {
    // the app stays open: quitting could lose the user's work; the session and its driver end
    if (this.client?.tools.has("end_session")) await this.client.call("end_session", {}, signal, 5000).catch(() => undefined);
    return { released: true };
  }

  private records(r: ToolResult): WindowRec[] {
    const list = Array.isArray(r.structured.windows) ? r.structured.windows : [];
    return list.filter(isRecord).filter((w) => typeof w.window_id === "number").map((w) => ({
      windowId: w.window_id as number, pid: typeof w.pid === "number" ? w.pid : this.pid ?? 0,
      title: typeof w.title === "string" ? w.title : undefined, z: typeof w.z_index === "number" ? w.z_index : undefined,
      onScreen: w.is_on_screen !== false, minimized: w.minimized === true, app: typeof w.app_name === "string" ? w.app_name : undefined,
      bounds: isRecord(w.bounds) && ["x", "y", "width", "height"].every((k) => typeof (w.bounds as Record<string, unknown>)[k] === "number") ? w.bounds as WindowRec["bounds"] : undefined,
    }));
  }

  private async listAll(signal?: AbortSignal): Promise<WindowRec[]> {
    return this.records(await this.call("list_windows", { on_screen_only: true }, signal));
  }

  /** The approved process's windows on screen, front first. */
  private async listOwn(signal?: AbortSignal): Promise<WindowRec[]> {
    const r = await this.call("list_windows", { pid: this.pid, on_screen_only: true }, signal);
    return this.records(r).filter((w) => w.onScreen && !w.minimized).sort((a, b) => (b.z ?? -1) - (a.z ?? -1)).slice(0, MAX_WINDOWS);
  }

  /** The app's windows as one tree (a dialog it opened is a second window), with fresh tokens. */
  private async read(signal?: AbortSignal): Promise<HostNode> {
    this.targets = new Map();
    this.windows = await this.listOwn(signal);
    if (!this.windows.length) throw new HostHelperError("NO_WINDOW", "the app has no window on screen");
    const targets = new Map<string, Target>();
    const children: HostNode[] = [];
    for (const w of this.windows) {
      const r = await this.call("get_window_state", { pid: w.pid, window_id: w.windowId, include_screenshot: false, tree_format: "elements", max_elements: 2000, timeout_ms: 3000 }, signal, 15_000);
      const t = windowTree(w, r.structured);
      for (const [id, target] of t.targets) targets.set(id, target);
      children.push(t.node);
    }
    this.targets = targets;
    return children.length === 1 ? children[0] : { id: "app", role: "AXApplication", children };
  }

  /** The front window's picture, at most LOOK_MAX on its long edge. */
  private async shot(w: { windowId: number; pid: number }, signal?: AbortSignal): Promise<{ data: string; size: Size; bounds?: WindowRec["bounds"]; captureId?: string }> {
    const r = await this.call("get_window_state", { pid: w.pid, window_id: w.windowId, include_accessibility_tree: false, include_screenshot: true, max_image_dimension: LOOK_MAX }, signal, 15_000);
    const s = r.structured;
    if (typeof s.screenshot_error === "string") throw new HostHelperError("CAPTURE_FAILED", `the window could not be captured (${s.screenshot_error.slice(0, 200)})`);
    const image = r.content.find((c) => c.type === "image" && typeof c.data === "string");
    const width = s.screenshot_width, height = s.screenshot_height;
    if (!image || typeof width !== "number" || typeof height !== "number") throw new HostHelperError("CAPTURE_FAILED", "cua-driver returned no picture");
    const b = s.window_bounds;
    const bounds = isRecord(b) && ["x", "y", "width", "height"].every((k) => typeof b[k] === "number") ? b as WindowRec["bounds"] : undefined;
    return { data: image.data as string, size: { width, height }, ...(bounds ? { bounds } : {}), ...(typeof s.capture_id === "string" ? { captureId: s.capture_id } : {}) };
  }

  private async look(signal?: AbortSignal): Promise<HostResult> {
    const front = (await this.listOwn(signal))[0];
    if (!front) throw new HostHelperError("NO_WINDOW", "the app has no window on screen");
    const s = await this.shot(front, signal);
    this.lastLook = { windowId: front.windowId, pid: front.pid, size: s.size, ...(s.bounds ? { bounds: s.bounds } : {}) };
    return { matchedTree: true, image: { mimeType: "image/png", data: s.data, width: s.size.width, height: s.size.height }, ...(s.bounds ? { frame: s.bounds } : {}) };
  }

  /** The latest look's window again: its points mapped into a picture taken now, and that picture's id. */
  private async pixels(points: { x: number; y: number }[], signal?: AbortSignal) {
    const look = this.lastLook;
    if (!look) throw new HostHelperError("NO_LOOK", "x/y are pixels of a look: look first");
    const now = await this.shot(look, signal);
    if (look.bounds && now.bounds && (look.bounds.width !== now.bounds.width || look.bounds.height !== now.bounds.height)) {
      throw new HostHelperError("WINDOW_CHANGED", "the window was resized since the look; look again");
    }
    return { window: look, points: points.map((p) => mapPoint(p, look.size, now.size)), captureId: now.captureId, size: now.size, bounds: now.bounds };
  }

  private target(ref: unknown): Target {
    const t = typeof ref === "string" ? this.targets.get(ref) : undefined;
    if (!t) throw new HostHelperError("STALE_REF", "that element can't be acted on (it is text, or the screen changed); observe again");
    return t;
  }

  private async act(a: Record<string, unknown>, signal?: AbortSignal): Promise<HostResult> {
    const bg = { delivery_mode: "background" };
    const front = this.windows[0];
    if (!front) throw new HostHelperError("NO_WINDOW", "the app has no window on screen");
    let r: ToolResult;
    switch (a.kind) {
      case "press-action": {
        const t = this.target(a.ref);
        if (a.pointer === true) throw new HostHelperError("UNSUPPORTED", "a pointer click by ref is not available on Windows; look, then click-at its x/y");
        if (a.action === "AXShowMenu") { r = await this.call("click", { element_token: t.token, action: "expand", ...bg }, signal); break; }
        if (a.action !== "AXPress") throw new HostHelperError("UNSUPPORTED", `${String(a.action).replace(/^AX/, "")} is not available on Windows; click, set-value or keys instead`);
        r = await this.call("click", { element_token: t.token, ...(a.count === 2 ? { count: 2 } : {}), ...(a.button === "right" ? { button: "right" } : {}), ...bg }, signal);
        break;
      }
      case "set-value": {
        const t = this.target(a.ref);
        if (t.password) throw new HostHelperError("SECURE_FIELD", "password fields are not filled on Windows; ask the user to type it");
        r = await this.call("set_value", { element_token: t.token, value: String(a.value ?? ""), ...bg }, signal);
        break;
      }
      case "type": {
        const text = String(a.text ?? "");
        if (a.ref !== undefined) {
          const t = this.target(a.ref);
          if (t.password) throw new HostHelperError("SECURE_FIELD", "password fields are not typed into on Windows; ask the user to type it");
          r = await this.call("type_text", { element_token: t.token, text, ...bg }, signal);
        } else {
          if ([...this.targets.values()].some((t) => t.password)) throw new HostHelperError("SECURE_FIELD", "a password field is on screen: type with the ref of the field you mean");
          r = await this.call("type_text", { pid: front.pid, window_id: front.windowId, text, ...bg }, signal);
        }
        break;
      }
      case "press": {
        const k = windowsKeys(String(a.key ?? ""), Array.isArray(a.modifiers) ? a.modifiers.map(String) : []);
        r = k.modifiers.length
          ? await this.call("hotkey", { pid: front.pid, window_id: front.windowId, keys: [...k.modifiers, k.key], ...bg }, signal)
          : await this.call("press_key", { pid: front.pid, window_id: front.windowId, key: k.key, ...bg }, signal);
        break;
      }
      case "click-at": {
        const px = await this.pixels([{ x: Number(a.x), y: Number(a.y) }], signal);
        r = await this.call("click", { pid: px.window.pid, window_id: px.window.windowId, x: px.points[0].x, y: px.points[0].y, ...(px.captureId ? { capture_id: px.captureId } : {}),
          ...(a.count === 2 ? { count: 2 } : {}), ...(a.button === "right" ? { button: "right" } : {}), ...bg }, signal);
        break;
      }
      case "scroll": {
        const dir = String(a.direction ?? "down"), amount = Math.max(1, Math.min(50, Math.round(Number(a.amount ?? 3)) || 3));
        if (a.ref !== undefined) r = await this.call("scroll", { element_token: this.target(a.ref).token, direction: dir, amount, ...bg }, signal);
        else {
          const px = await this.pixels([{ x: Number(a.x), y: Number(a.y) }], signal);
          r = await this.call("scroll", { pid: px.window.pid, window_id: px.window.windowId, x: px.points[0].x, y: px.points[0].y, direction: dir, amount, ...bg }, signal);
        }
        break;
      }
      case "drag": {
        const from = isRecord(a.from) ? a.from : {}, to = isRecord(a.to) ? a.to : {};
        let pts: { x: number; y: number }[];
        let win: { windowId: number; pid: number };
        if (from.ref !== undefined) {
          const f = this.target(from.ref), t = this.target(to.ref);
          if (f.windowId !== t.windowId || !f.frame || !t.frame) throw new HostHelperError("UNSUPPORTED", "drag by ref needs both elements on screen in one window; look and drag by x/y");
          win = { windowId: f.windowId, pid: f.pid };
          // the elements' centres, from screen space into a picture taken now
          const now = await this.shot(win, signal);
          if (!now.bounds) throw new HostHelperError("CAPTURE_FAILED", "the window's place is unknown");
          const scale = now.size.width / now.bounds.width;
          pts = [f.frame, t.frame].map((fr) => ({ x: Math.round((fr.x + fr.w / 2 - now.bounds!.x) * scale), y: Math.round((fr.y + fr.h / 2 - now.bounds!.y) * scale) }));
          if (pts.some((p) => p.x < 0 || p.y < 0 || p.x >= now.size.width || p.y >= now.size.height)) throw new HostHelperError("OUT_OF_VIEW", "an end of the drag is out of the window's view; scroll it into view first");
        } else {
          const px = await this.pixels([{ x: Number(from.x), y: Number(from.y) }, { x: Number(to.x), y: Number(to.y) }], signal);
          pts = px.points;
          win = px.window;
        }
        r = await this.call("drag", { pid: win.pid, window_id: win.windowId, from_x: pts[0].x, from_y: pts[0].y, to_x: pts[1].x, to_y: pts[1].y, ...bg }, signal);
        break;
      }
      case "menu": {
        const path = Array.isArray(a.path) ? a.path.map(String) : [];
        r = await this.call("invoke_menu", { pid: front.pid, window_id: front.windowId, path }, signal);
        break;
      }
      case "fill-secret": throw new HostHelperError("UNSUPPORTED", "saved secrets cannot be filled on Windows; ask the user to type it");
      default: throw new HostHelperError("UNSUPPORTED", `${String(a.kind)} is not available on Windows`);
    }
    await this.sleep(SETTLE_MS);
    const route = typeof r.structured.route === "string" ? r.structured.route : undefined;
    const tree = await this.read(signal).catch(() => undefined);
    return { ...(tree ? { tree } : {}), ...(route ? { via: route } : {}) };
  }
}

/** Whether one of the app's windows now sits above the window that was in front of it before. */
export function cameOver(before: { windowId: number; z?: number; onScreen: boolean; minimized: boolean }[], after: { windowId: number; z?: number }[], own: Set<number>): boolean {
  const user = before.filter((w) => !own.has(w.windowId) && w.onScreen && !w.minimized && typeof w.z === "number").sort((a, b) => b.z! - a.z!)[0];
  const userNow = user && after.find((w) => w.windowId === user.windowId);
  if (!userNow || typeof userNow.z !== "number") return false;
  return after.some((w) => own.has(w.windowId) && typeof w.z === "number" && w.z > userNow.z!);
}

/** A driver refusal as the model reads it. Driver text is capped; it is diagnostics, not instructions. */
function refusal(tool: string, r: ToolResult): HostHelperError {
  const code = typeof r.structured.code === "string" ? r.structured.code : "";
  const said = r.text.replace(/\s+/g, " ").trim().slice(0, 300);
  if (code === "background_unavailable") return new HostHelperError("FOREGROUND_REQUIRED", "this app ignores that while it is behind the user's window, and Ondra does not bring apps to the front on Windows. Try a ref click, set-value, keys or a menu command; otherwise ask the user to do this step");
  if (code === "background_uipi_blocked") return new HostHelperError("ELEVATED_APP", "the app runs as administrator, so Ondra cannot drive it; ask the user to do this step");
  if (/stale/i.test(code) || /stale_element_token/.test(said)) return new HostHelperError("STALE_REF", "the screen changed under that ref; observe again");
  return new HostHelperError(code ? code.toUpperCase() : "DRIVER_ERROR", `${tool}: ${said || "failed"}`);
}
