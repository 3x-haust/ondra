import { AGENT_NAME } from "../lib/freshAgent";
import type { FormValues } from "./form";
import { chatChannel } from "./agentFarAccount";
import { createEffect, createMemo, createRoot, createSignal, on } from "solid-js";
import { produce, unwrap } from "solid-js/store";
import { ghWatch, inTauri, onRemote, remoteAwake, remoteCmd, remoteDevices, remoteForget, remoteHostName, secretDelete, secretList, secretSet, secretSync, spaceEnv, type SavedSecrets } from "../lib/native";
import { forgetSecret, noteSecrets } from "./secretMemory";
import { isAgentChat, onWrite, ownSpaces, projectById, setState, spaceById, state, taskById, updateTask } from "../state/store";
import { applyUi, sharedUi, uiSpace } from "../state/shared";
import { viewState } from "../state/viewState";
import { onDraft } from "../state/drafts";
import { sharedSettings, setAgentShared, setShared } from "./appSettings";
import * as captain from "./captain";
import { permissionOf } from "../state/persist";
import type { CaptainMessage, Decision, SpaceId, Task } from "../state/types";
import { SHELVES, type FarAgent, type FarAgentSettings, type FarAsk, type HostInfo, type ShelfName } from "../state/mirror";
import { absorbing, notesPending } from "./absorb";
import { shelfEntries, shelvesOf } from "./farShelf";
import { tidying } from "./tidy";
import "../state/shelf";
import { appCall, appClosed, appMsg, type AppPeer } from "./farApp";
import { roomName } from "./discordPeople";
import { creditsOf, emails, loadEmail, usageOf } from "../state/limits";
import { toast } from "../state/ui";
import { t } from "../i18n";
import { accountName, service } from "../ui/AccountPicker";
import { modelsNow, refreshModels } from "./modelList";
import { connectionOf, connModelLabel, modeLists } from "./connections";
import { effortFor } from "./models";
import * as jobs from "./tasks";
import { connectHosts, dialBack, forgotBy, fromInSide, helperGone, hostName, onPeer, removeHost, startHosts, wantsHelper } from "./hosts";
import { checkCall, jobsFrom, mayReach, spaceAllowed, type JobCall, type Reach } from "./remoteRules";
import type { Part } from "./farPart";
import { farCall, farClosed, farMsg, type FarPeer } from "./farHost";
import { moveCancel, moveImport, movePut } from "./spaceMove";
import { mirrorReplacer } from "./farMirror";
import { mirrorPath, normPath } from "./farPaths";
import { engine } from "./rpc";
import { agentStatus, discordStatus, onAgentStatus } from "./discord";
import { ALL_MESSENGERS, anyReady, messengerStatus, onMessengerStatus } from "./messengers";

const messengerStates = () => Object.fromEntries(ALL_MESSENGERS.map((v) => {
  const s = v === "discord" ? discordStatus() : messengerStatus(v);
  return [v, { state: s.state, ...(s.why ? { why: s.why } : {}) }];
}));
import { readWays } from "./agentWays";
import { forgetNote } from "./agentMemory";
import * as hub from "./agentHub";
import * as talk from "./agentTalk";
import { discordHands } from "./discordHands";
import { AGENT_JOB_KEYS } from "./agentJobs";

interface RemoteDevice { id: string; name: string; addedAt: number; lastSeen: number }
interface PairAsk { conn: number; device: { id: string; name: string } }

export const [remote, setRemote] = createSignal<{
  id?: string;
  devices: RemoteDevice[];
  live: Record<number, { id: string; name: string }>;
  asks: PairAsk[];
  pair?: { code: string; until: number };
}>({ devices: [], live: {}, asks: [] });

interface Conn {
  device: string;
  watch: Set<string>;
  sessions?: boolean;
  sent: Map<string, { head: string; ents: string[] }>;
  all: boolean;
  info?: string;
  decisions?: string;
  same?: boolean;
  agent?: boolean;
  chatSent?: Map<string, string>;
  asksSent?: string;
  uiSent?: Map<string, string>;
  settingsSent?: string;
  agentSent?: string;
  hubSent?: string;
  shelves?: Set<ShelfName>;
  shelfSent?: Map<ShelfName, Map<string, string>>;
}
const conns = new Map<number, Conn>();
const send = (conn: number, data: Record<string, unknown>) => remoteCmd({ cmd: "send", conn, data }).catch(() => {});

const dirty = new Set<string>();
let dirtyAll = false;
let projectsDirty = false;
let sharedDirty = false;
const shelfDirty = new Set<ShelfName>();
viewState.onPut((k) => k.startsWith("sp:") && ((sharedDirty = true), soon()));
onDraft(() => ((sharedDirty = true), soon()));
onWrite((args) => {
  if (!conns.size) return;
  if (args[0] === "projects") projectsDirty = true;
  if (args[0] === "captain" || args[0] === "decisions" || args[0] === "canvas" || args[0] === "settings" || args[0] === "agentNotes" || args[0] === "routines") sharedDirty = true;
  for (const n of shelvesOf(args)) shelfDirty.add(n);
  if (args[0] !== "tasks") return soon();
  const sel = args[1];
  if (args.length < 3) dirtyAll = true;
  else if (typeof sel === "function") state.tasks.forEach((x, i) => (sel as (t: Task, i: number) => boolean)(x, i) && dirty.add(x.id));
  else if (typeof sel === "number") state.tasks[sel] && dirty.add(state.tasks[sel].id);
  else if (Array.isArray(sel)) for (const i of sel) state.tasks[i] && dirty.add(state.tasks[i].id);
  else dirtyAll = true;
  soon();
});

let timer: ReturnType<typeof setTimeout> | undefined;
const soon = () => (timer ??= setTimeout(flush, 300));

function spacesOf(device: string): Set<string> | undefined {
  const l = state.settings.deviceSpaces?.[device];
  return l ? new Set(l) : undefined;
}
type Asked = Pick<Conn, "device" | "watch" | "sessions" | "same" | "agent">;
const reach = (c: Asked): Reach => ({ device: c.device, watch: c.watch, sessions: c.sessions, agent: showsAgent(c), hub: holdsAgent(c), spaces: spacesOf(c.device) });
const holdsAgent = (c: Pick<Conn, "device">) => !!c.device && state.settings.agent?.hub === c.device;
const talksFor = (c: Pick<Conn, "device">) => !!c.device && !hub.holding() && hub.hubElsewhere() === c.device;
const wanted = (c: Conn, t: Task) => mayReach(reach(c), t, taskById);

function flush() {
  timer = undefined;
  const paths = mirrorReplacer(engine.info.home);
  const live = state.tasks.filter((x) => x.status === "running" || x.status === "waiting");
  for (const [conn, c] of conns) {
    if (projectsDirty) void sendProjects(conn);
    sendHub(conn, c);
    if (!c.watch.size && !c.sessions && !c.sent.size && !c.all && !holdsAgent(c)) continue;
    const pick = c.all || dirtyAll ? state.tasks : [...new Set([...[...dirty].map((id) => taskById(id)).filter((x): x is Task => !!x && !x.host), ...live])];
    const out: Record<string, unknown>[] = [];
    let size = 0;
    const seen = new Set<string>();
    const ship = (last = false) => {
      if (!out.length && !last) return;
      const gone = last && (c.all || dirtyAll) ? [...c.sent.keys()].filter((id) => !seen.has(id)) : last ? [...c.sent.keys()].filter((id) => !taskById(id) || !wanted(c, taskById(id)!)) : [];
      for (const id of gone) c.sent.delete(id);
      if (out.length || gone.length) void send(conn, { t: "patch", tasks: out.splice(0), ...(gone.length ? { gone } : {}) });
      size = 0;
    };
    for (const t of pick) {
      if (!wanted(c, t)) continue;
      seen.add(t.id);
      const raw = unwrap(t);
      const { entries, pickedFiles: _hostOnly, ...rest } = raw;
      const head = JSON.stringify(rest, paths);
      const ents = entries.map((e) => JSON.stringify(e, paths));
      const before = c.sent.get(t.id);
      let from = 0;
      if (before) while (from < ents.length && from < before.ents.length && ents[from] === before.ents[from]) from++;
      const sameHead = before?.head === head;
      if (before && sameHead && from === ents.length && before.ents.length === ents.length) continue;
      c.sent.set(t.id, { head, ents });
      out.push({ id: t.id, ...(sameHead ? {} : { head: paths ? JSON.parse(head) : rest }), from, entries: paths ? ents.slice(from).map((e) => JSON.parse(e)) : entries.slice(from), n: ents.length });
      size += head.length + ents.slice(from).reduce((n, s) => n + s.length, 0);
      if (size > 4 << 20) ship();
    }
    ship(true);
    c.all = false;
    sendDecisions(conn, c);
  }
  const answering = sharedDirty || state.captain.some((m) => m.pending);
  for (const [conn, c] of conns) if (answering || !c.chatSent) sendShared(conn, c);
  sharedDirty = false;
  for (const [conn, c] of conns) sendShelves(conn, c);
  shelfDirty.clear();
  dirty.clear();
  dirtyAll = false;
  projectsDirty = false;
}

function sendShelves(conn: number, c: Conn) {
  if (!c.shelves?.size || !c.same) return;
  const may = spacesOf(c.device);
  const paths = mirrorReplacer(engine.info.home);
  const sent = (c.shelfSent ??= new Map());
  for (const name of c.shelves) {
    const was = sent.get(name);
    if (was && name !== "ctx" && !shelfDirty.has(name)) continue;
    const had = was ?? new Map<string, string>();
    const now = new Set<string>();
    let set: [string, unknown][] = [];
    let size = 0;
    let first = !was;
    const ship = (last: boolean, gone: string[] = []) => {
      if (set.length || gone.length || (last && first)) void send(conn, { t: "shelf", name, set, ...(gone.length ? { gone } : {}), ...(first ? { all: true } : {}) });
      first = false;
      set = [];
      size = 0;
    };
    for (const [key, value] of shelfEntries(name, may)) {
      now.add(key);
      const json = JSON.stringify(value, paths);
      if (json === undefined || had.get(key) === json) continue;
      had.set(key, json);
      set.push([key, JSON.parse(json)]);
      size += json.length;
      if (size > 2 << 20) ship(false);
    }
    const gone = [...had.keys()].filter((k) => !now.has(k));
    for (const k of gone) had.delete(k);
    ship(true, gone);
    sent.set(name, had);
  }
}

function sharesWith(c: Pick<Conn, "device" | "same">) {
  return !!c.same && !spacesOf(c.device);
}
const opens = (c: Pick<Conn, "device" | "same">, space: string) => !!c.same && spaceAllowed(spacesOf(c.device), space);
function showsAgent(c: Pick<Conn, "device" | "same" | "agent">) {
  return !!c.agent && sharesWith(c);
}
const ownChat = (space: string) => ownSpaces().some((s) => s.id === space);
const sharedChat = (space: string, project?: string) => ownChat(space) && !isAgentChat(captain.chatKey(space as SpaceId, project));
const seenChat = (c: Conn, space: string, project?: string) => (sharedChat(space, project) && opens(c, space)) || (showsAgent(c) && ownChat(space));
const chatOf = (key: string) => {
  const [space, project] = key.split("~");
  return { space: space as SpaceId, project: project || undefined };
};

function sendShared(conn: number, c: Conn) {
  if (!c.same) return;
  const paths = mirrorReplacer(engine.info.home);
  const all = !c.chatSent;
  const sent = (c.chatSent ??= new Map());
  const msgs: unknown[] = [];
  const seen = new Set<string>();
  for (const m of state.captain) {
    if (!seenChat(c, m.space, m.project)) continue;
    seen.add(m.id);
    const key = captain.chatKey(m.space, m.project);
    const draft = m.pending ? captain.mainDraft(key, m.id) : "";
    const thought = m.pending ? captain.mainThought(key) : "";
    const json = JSON.stringify({ ...unwrap(m), ...(draft ? { draft } : {}), ...(thought ? { thought } : {}) }, paths);
    if (sent.get(m.id) === json) continue;
    sent.set(m.id, json);
    msgs.push(JSON.parse(json));
  }
  const gone = [...sent.keys()].filter((id) => !seen.has(id));
  for (const id of gone) sent.delete(id);
  const asks = state.decisions.filter((d) => d.taskId.startsWith("main:") && seenChat(c, chatOf(d.taskId.slice(5)).space, chatOf(d.taskId.slice(5)).project));
  const asksJson = JSON.stringify(asks);
  const asksNew = asksJson !== c.asksSent;
  c.asksSent = asksJson;
  let part: unknown[] = [];
  let size = 0;
  let first = true;
  const out = (last: boolean) => {
    void send(conn, { t: "chat", msgs: part, ...(first && all ? { all: true } : {}), ...(last && gone.length ? { gone } : {}), ...(last && (asksNew || all) ? { asks } : {}) });
    first = false;
    part = [];
    size = 0;
  };
  for (const m of msgs) {
    part.push(m);
    size += sent.get((m as CaptainMessage).id)?.length ?? 0;
    if (size > 2 << 20) out(false);
  }
  if (part.length || gone.length || asksNew || all) out(true);

  const ui = Object.fromEntries(Object.entries(sharedUi()).filter(([k]) => opens(c, uiSpace(k) ?? "")));
  const uiAll = !c.uiSent;
  const uiSent = (c.uiSent ??= new Map());
  const set: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ui)) {
    const json = JSON.stringify(v);
    if (uiSent.get(k) === json) continue;
    uiSent.set(k, json);
    set[k] = v;
  }
  for (const k of [...uiSent.keys()]) if (!(k in ui)) (uiSent.delete(k), (set[k] = null));
  if (uiAll || Object.keys(set).length) void send(conn, { t: "ui", set, ...(uiAll ? { all: true } : {}) });

  if (!sharesWith(c)) return;
  const settings = sharedSettings();
  const json = JSON.stringify(settings);
  if (json !== c.settingsSent) (c.settingsSent = json), void send(conn, { t: "settings", settings });

  if (!showsAgent(c)) return;
  const agent = agentNow();
  const agentJson = JSON.stringify(agent);
  if (agentJson !== c.agentSent) (c.agentSent = agentJson), void send(conn, { t: "agent", agent });
}

let ways = "";
let token = false;
async function readAgentWays() {
  const [now, has] = await Promise.all([readWays().catch(() => ways), anyReady().catch(() => token)]);
  if (now !== ways || has !== token) (ways = now), (token = has), (sharedDirty = true), soon();
}

function sendHub(conn: number, c: Conn) {
  const now = JSON.stringify({ on: hub.holding(), at: state.settings.agent?.claimAt ?? 0 });
  if (now !== c.hubSent) (c.hubSent = now), void send(conn, { t: "hub", ...JSON.parse(now) });
}

function agentNow(): FarAgent {
  const a = state.settings.agent;
  const s = agentStatus();
  return {
    name: a?.name || AGENT_NAME,
    on: !!a?.on,
    status: { state: s.state, ...(s.why ? { why: s.why } : {}) },
    messengers: messengerStates(),
    notes: state.agentNotes ?? [],
    ways,
    routines: (state.routines ?? []).filter((r) => r.agent && !r.draft && ownChat(r.space)),
    settings: agentSettingsNow(),
  };
}

function agentSettingsNow(): FarAgentSettings {
  const a = state.settings.agent;
  const places = a?.places ?? [];
  const spaces: Record<string, { label: string; device?: string }> = {};
  for (const id of [a?.space, ...places.map((p) => p.space)]) {
    const sp = id ? state.spaces.find((x) => x.id === id) : undefined;
    if (sp) spaces[sp.id] = { label: sp.label, ...(sp.host ? { device: hostName(sp.host) } : {}) };
  }
  const channels = a?.channels ?? [];
  const rooms: Record<string, string> = {};
  for (const id of [...places.map((p) => p.channel), ...channels]) {
    const name = roomName(id);
    if (name) rooms[id] = `#${name}`;
  }
  return {
    token,
    ...(a?.ownerId ? { ownerId: a.ownerId } : {}),
    ...(a?.voice ? { voice: a.voice } : {}),
    others: a?.others !== false,
    ...(a?.space ? { space: a.space } : {}),
    ...(a?.account ? { account: a.account } : {}),
    places: places.map((p) => ({ channel: p.channel, ...(p.label ? { label: p.label } : {}), ...(p.space ? { space: p.space } : {}), ...(p.account ? { account: p.account } : {}) })),
    spaces,
    channels,
    rooms,
  };
}

function sharedChatOf(c: Conn, o: unknown): { space: SpaceId; project?: string } {
  const a = (o ?? {}) as { space?: unknown; project?: unknown };
  const space = String(a.space ?? "") as SpaceId;
  const project = typeof a.project === "string" && a.project ? a.project : undefined;
  const p = project ? projectById(project) : undefined;
  if (!opens(c, space) || !sharedChat(space, project) || (project && (!p || p.host || p.space !== space))) throw new Error("그 채팅은 쓸 수 없어요");
  return { space, project };
}

const SHARED_CALLS: Record<string, (c: Conn, args: unknown[]) => unknown> = {
  say: (c, [o]) => {
    const a = (o ?? {}) as { text?: unknown; me?: unknown; reply?: unknown };
    const { space, project } = sharedChatOf(c, o);
    if (typeof a.text !== "string" || !a.text.trim()) throw new Error("bad request");
    const id = (x: unknown) => (typeof x === "string" && /^[\w-]{1,64}$/.test(x) && !state.captain.some((m) => m.id === x) ? x : undefined);
    return captain.throwThought(a.text, space, { project, ids: { me: id(a.me), reply: id(a.reply) } });
  },
  mainStop: (c, [o]) => {
    const { space, project } = sharedChatOf(c, o);
    return captain.stopMain(captain.chatKey(space, project));
  },
  mainClear: (c, [o]) => {
    const { space, project } = sharedChatOf(c, o);
    return captain.resetMain(space, project);
  },
  mainEdit: (c, [id, text]) => {
    const m = state.captain.find((x) => x.id === id);
    if (!m || typeof text !== "string") throw new Error("bad request");
    sharedChatOf(c, m);
    return captain.editMain(m.id, text);
  },
  mainRetry: (c, [id]) => {
    const m = state.captain.find((x) => x.id === id);
    if (!m) throw new Error("bad request");
    sharedChatOf(c, m);
    return captain.retryMain(m.id);
  },
  ui: (c, [key, value]) => {
    if (typeof key !== "string" || !opens(c, uiSpace(key) ?? "")) throw new Error("bad request");
    applyUi(key, value);
    c.uiSent?.set(key, JSON.stringify(sharedUi()[key] ?? null));
    if (!(key in sharedUi())) c.uiSent?.delete(key);
  },
  setSetting: (c, [key, value]) => {
    if (!sharesWith(c)) throw new Error("bad request");
    return setShared(String(key), value);
  },
  settingsPage: async (c, [tab, l]) => {
    if (!sharesWith(c) || typeof tab !== "string") throw new Error("bad request");
    return (await import("../views/farPages")).farPage(tab, l === "en" ? "en" : "ko");
  },
  settingsChange: async (c, [tab, change, l]) => {
    if (!sharesWith(c) || typeof tab !== "string") throw new Error("bad request");
    return (await import("../views/farPages")).farChange(tab, change as never, l === "en" ? "en" : "ko");
  },
  settingsRead: async (c, [page, l]) => {
    if (!sharesWith(c) || typeof page !== "string") throw new Error("bad request");
    return (await import("./farSettingsHost")).settingsRead(page, l === "en" ? "en" : "ko");
  },
  settingsWrite: async (c, [page, value]) => {
    if (!sharesWith(c) || typeof page !== "string") throw new Error("bad request");
    return (await import("./farSettingsHost")).settingsWrite(page, value);
  },
  routinesPage: async (c, [l]) => {
    if (!sharesWith(c)) throw new Error("bad request");
    return (await import("./routinesPage")).routinesPage(l === "en" ? "en" : "ko");
  },
  routineChange: async (c, [change, l]) => {
    if (!sharesWith(c)) throw new Error("bad request");
    return (await import("./routinesPage")).routineChange(change as never, l === "en" ? "en" : "ko") ?? null;
  },
  setAgentSetting: (c, [key, value]) => {
    if (!showsAgent(c)) throw new Error("bad request");
    return setAgentShared(String(key), value);
  },
  agentPage: async (c, [l]) => {
    if (!showsAgent(c)) throw new Error("bad request");
    return (await import("./agentPage")).agentPage(l === "en" ? "en" : "ko");
  },
  agentRooms: async (c) => {
    if (!showsAgent(c)) throw new Error("bad request");
    return state.settings.agent?.on ? (await import("../views/AgentPlaces")).findRooms() : [];
  },
  guardSet: async (c, [name, on]) => {
    if (!sharesWith(c) || typeof name !== "string" || typeof on !== "boolean") throw new Error("bad request");
    return (await import("./ruleGuards")).setGuard(name, on);
  },
  agentSay: (c, [o]) => {
    if (!showsAgent(c) || !talksFor(c)) throw new Error("bad request");
    return talk.agentSay(o);
  },
  agentOneShot: (c, [o]) => {
    if (!showsAgent(c) || !talksFor(c)) throw new Error("bad request");
    return talk.agentOneShot(o);
  },
  agentHands: (c, [o]) => {
    if (!c.device || !showsAgent(c) || !hub.holding() || !o || typeof o !== "object") throw new Error("bad request");
    return discordHands("captain:far~@agent", o as Record<string, unknown>, c.device);
  },
  agentForget: (c, [id]) => {
    if (!showsAgent(c) || typeof id !== "string" || !state.agentNotes?.some((n) => n.id === id)) throw new Error("bad request");
    forgetNote(id);
  },
};

export function decisionsFor(c: Asked): Decision[] {
  return state.decisions.filter((d) => {
    const t = d.taskId.startsWith("main:") ? undefined : taskById(d.taskId);
    return !!t && !t.host && mayReach(reach(c), t, taskById);
  });
}
function sendDecisions(conn: number, c: Conn) {
  const list = decisionsFor(c);
  const json = JSON.stringify(list);
  if (json === c.decisions) return;
  c.decisions = json;
  void send(conn, { t: "decisions", list });
}

let version: string | undefined;
void import("@tauri-apps/api/app").then((m) => m.getVersion()).then((v) => (version = v)).catch(() => {});

function info(device: string): HostInfo {
  const may = spacesOf(device);
  const spaces = ownSpaces().filter((s) => spaceAllowed(may, s.id));
  return {
    version,
    spaces: spaces.map((s) => ({ id: s.id, label: s.label })),
    accounts: state.accounts
      .filter((a) => a.providers.length && spaceAllowed(may, a.space))
      .map((a) => {
        const models = modelsNow(a.id) ?? [];
        const direct = !!connectionOf(a.id);
        const names = direct ? Object.fromEntries(models.flatMap((m) => { const n = connModelLabel(a.id, m); return n ? [[m, n]] : []; })) : undefined;
        return { id: a.id, space: a.space, name: accountName(a, true), email: emails[a.id] || undefined, services: [...new Set(a.providers.map(service))], limits: usageOf(a.id), credits: creditsOf(a.id), models, model: a.model || undefined, effort: effortFor(a.id), ...modeLists(a.id, [...new Set([...models, ...(a.model ? [a.model] : [])])]), names };
      }),
    pick: Object.fromEntries(spaces.map((s) => [s.id, jobs.chooseAccount(s.id, "")])),
    agentTalk: true,
    app: true,
    part: !!may,
  };
}

function sendInfo(conn: number, c: Conn) {
  const now = info(c.device);
  const json = JSON.stringify(now);
  if (json === c.info) return;
  c.info = json;
  void send(conn, { t: "info", info: now });
}

async function sendProjects(conn: number) {
  const may = spacesOf(conns.get(conn)?.device ?? "");
  const list = (state.projects ?? []).filter((p) => !p.host && spaceAllowed(may, p.space)).map((p) => ({ id: p.id, name: p.name, folder: mirrorPath(p.folder, engine.info.home), space: state.spaces.find((s) => s.id === p.space)?.label, spaceId: p.space }));
  await send(conn, { t: "projects", list });
}

export function create(c: Asked, f: FarAsk) {
  if (!f || typeof f !== "object" || typeof f.ask !== "string") throw new Error("bad request");
  const p = f.project && !f.project.startsWith("r:") ? projectById(f.project) : undefined;
  if (f.project && !p) throw new Error("그 프로젝트가 이 기기에 없어요");
  const own = ownSpaces();
  const space = p?.space ?? own.find((s) => s.id === f.hostSpace)?.id ?? own.find((s) => s.label === f.spaceLabel)?.id ?? (own.some((s) => s.id === state.space) ? state.space : own[0]?.id);
  if (!space) throw new Error("그 워크스페이스는 쓸 수 없어요");
  const access = reach(c);
  if (!spaceAllowed(access.spaces, space)) throw new Error("그 워크스페이스는 쓸 수 없어요");
  const from = { device: c.device, space: f.space ?? "" };
  const account = f.account && state.accounts.some((a) => a.id === f.account && a.space === space) ? f.account : jobs.chooseAccount(space, p?.name ?? "");
  const mine = (id: unknown) => {
    const t = typeof id === "string" ? taskById(id) : undefined;
    return t && t.space === space && mayReach(access, t, taskById) ? t.id : undefined;
  };
  const after = (Array.isArray(f.after) ? f.after : []).map(mine).filter((x): x is string => !!x);
  const extraSpaces = (Array.isArray(f.reach) ? f.reach : []).map((l) => own.find((s) => s.label === l)?.id).filter((x): x is Task["space"] => !!x && x !== space && spaceAllowed(access.spaces, x));
  const id = jobs.createTask({
    id: f.id, space, title: f.title, topic: p?.name ?? "", ask: f.ask, display: f.display, cwd: p?.folder, project: p?.id,
    isolate: typeof f.isolate === "boolean" ? f.isolate : state.settings.isolate, accountId: account, accountPinned: account === f.account, from, model: f.model, thinking: f.thinking,
    ...(typeof f.branch === "string" && f.branch ? { branch: f.branch } : {}),
    ...(f.priority === 0 || f.priority === 1 || f.priority === 2 || f.priority === 3 ? { priority: f.priority } : {}),
    ...(f.weight === "light" || f.weight === "heavy" ? { weight: f.weight } : {}),
    ...(f.origin && typeof f.origin.path === "string" ? { origin: f.origin } : {}),
    ...(after.length ? { after } : {}),
    ...(extraSpaces.length ? { reach: extraSpaces } : {}),
    ...(mine(f.follows) ? { follows: mine(f.follows) } : {}),
    ...(f.issue && typeof f.issue.n === "number" ? { issue: f.issue } : {}),
    ...(typeof f.by === "string" && f.by ? { by: f.by } : {}),
    ...(agentAsk(f.agent) ? { agent: agentAsk(f.agent) } : {}),
  });
  const perm = permissionOf(f.permission);
  if (perm) updateTask(id, (x) => (x.permission = perm));
  return id;
}

function ownIdNow(): string {
  const id = remote().id;
  if (!id) throw new Error("not ready");
  return id;
}

function mayHold(c: Conn): string {
  if (!c.device || spacesOf(c.device)) throw new Error(t("이 기기의 워크스페이스를 모두 쓸 수 있는 기기만 맡을 수 있어요"));
  return c.device;
}

function agentJob(c: Conn, id: unknown, patch: unknown) {
  const tk = typeof id === "string" ? taskById(id) : undefined;
  if (!tk?.agent || !holdsAgent(c) || !mayReach(reach(c), tk, taskById) || !patch || typeof patch !== "object") throw new Error("그 작업은 쓸 수 없어요");
  const p = patch as Record<string, unknown>;
  const ok: Record<string, unknown> = {};
  for (const k of AGENT_JOB_KEYS) {
    if (!(k in p)) continue;
    const v = p[k];
    if (v === null || v === undefined) ok[k] = undefined;
    else if (typeof v === "boolean" || (typeof v === "string" && v.length <= 32)) ok[k] = v;
  }
  updateTask(tk.id, (x) => (x.agent = { ...x.agent, ...ok }));
}

function agentAsk(a: unknown): FarAsk["agent"] {
  if (!a || typeof a !== "object") return undefined;
  const o = a as Record<string, unknown>;
  const id = chatChannel;
  if (!id(o.channel)) return undefined;
  return { channel: id(o.channel), ...(id(o.room) ? { room: id(o.room) } : {}), ...(o.quiet === true ? { quiet: true } : {}), ...(o.shots === false ? { shots: false } : {}), ...(o.flat === true ? { flat: true } : {}), ...(o.checklist === false ? { checklist: false } : {}) };
}

export interface FarSecrets { items: string[]; added?: number; notIgnored?: boolean }
const projectFolder = (id: unknown) => {
  const p = typeof id === "string" ? projectById(id) : undefined;
  if (!p || p.host) throw new Error("그 프로젝트가 이 기기에 없어요");
  return p;
};
const namesOf = (s: SavedSecrets, project: string): string[] => s.projects[project] ?? [];
export const secretCalls = {
  secretList: async (project: string): Promise<FarSecrets> => ({ items: namesOf(await secretList(), projectFolder(project).id) }),
  secretSync: async (project: string): Promise<FarSecrets> => {
    const p = projectFolder(project);
    const r = await secretSync([[p.id, p.folder]]);
    noteSecrets(r.saved, state.projects ?? []);
    return { items: namesOf(r.saved, p.id), added: r.added.length };
  },
  secretSet: async (o: { project: string; name: string; value: string; writeDotenv?: boolean; addIgnore?: boolean }): Promise<FarSecrets> => {
    const p = projectFolder(o?.project);
    if (typeof o.name !== "string" || typeof o.value !== "string" || !o.name || !o.value) throw new Error("이름과 값이 필요해요");
    try {
      const s = await secretSet({ name: o.name, value: o.value, project: p.id, folder: p.folder, writeDotenv: !!o.writeDotenv, addIgnore: !!o.addIgnore });
      noteSecrets(s, state.projects ?? []);
      return { items: namesOf(s, p.id) };
    } catch (e) {
      if (String(e instanceof Error ? e.message : e).startsWith("ENV_NOT_IGNORED")) return { items: namesOf(await secretList(), p.id), notIgnored: true };
      throw e;
    }
  },
  secretDelete: async (o: { project: string; name: string }): Promise<FarSecrets> => {
    const p = projectFolder(o?.project);
    const s = await secretDelete({ name: String(o.name ?? ""), project: p.id, folder: p.folder });
    forgetSecret(p.id, String(o.name ?? ""));
    return { items: namesOf(s, p.id) };
  },
};

function addProjectFor(c: Conn, folder: unknown, label?: unknown) {
  if (typeof folder !== "string" || !folder.trim()) throw new Error("bad request");
  const may = spacesOf(c.device);
  const own = ownSpaces();
  const named = own.find((s) => s.label === label)?.id;
  const space = named && spaceAllowed(may, named) ? named : own.some((s) => s.id === state.space) && spaceAllowed(may, state.space) ? state.space : own.find((s) => spaceAllowed(may, s.id))?.id;
  if (!space) throw new Error("그 워크스페이스는 쓸 수 없어요");
  const path = normPath(folder, engine.info.home);
  const pr = path && state.projects?.find((p) => !p.host && p.space === space && normPath(p.folder, engine.info.home) === path);
  if (!pr) throw new Error("그 프로젝트는 쓸 수 없어요");
  return pr.id;
}

const JOBS: Record<JobCall, (...a: never[]) => unknown> = {
  tell: jobs.tell,
  stopTask: jobs.stopTask,
  resumeTask: jobs.resumeTask,
  startTask: jobs.startTask,
  mergeTask: jobs.mergeTask,
  discardTask: jobs.discardTask,
  closeWorktree: jobs.closeWorktree,
  archiveTask: jobs.archiveTask,
  removeTask: jobs.removeTask,
  renameTask: jobs.renameTask,
  duplicateTask: jobs.duplicateTask,
  editTurn: jobs.editTurn,
  steerQueued: jobs.steerQueued,
  dropQueued: jobs.dropQueued,
  editQueued: jobs.editQueued,
  moveQueued: jobs.moveQueued,
  setTaskModel: jobs.setTaskModel,
  setTaskPermission: jobs.setTaskPermission,
  finishTask: jobs.finishTask,
  pauseTask: jobs.pauseTask,
  togglePin: jobs.togglePin,
  setPriority: jobs.setPriority,
  setWeight: jobs.setWeight,
  setTaskAccount: jobs.setTaskAccount,
  askMerge: jobs.askMerge,
  passPrNote: jobs.passPrNote,
};

const PROJECT_CALLS: Record<string, (...a: never[]) => unknown> = {
  ...secretCalls,
  ghWatch: async (project: string, event: string, search: string) => {
    const p = projectById(project)!;
    return ghWatch(p.folder, event, typeof search === "string" ? search : "", await spaceEnv(spaceById(p.space)));
  },
};
const projectOfArgs = (args: unknown[]) => (typeof args[0] === "string" ? args[0] : typeof (args[0] as { project?: unknown })?.project === "string" ? (args[0] as { project: string }).project : undefined);
function mayUseProject(c: Conn, id: string | undefined) {
  const p = id ? projectById(id) : undefined;
  if (!p || p.host || !c.watch?.has(p.id) || !spaceAllowed(spacesOf(c.device), p.space)) throw new Error("그 프로젝트는 쓸 수 없어요");
}

const peerOf = (conn: number, c: Conn): FarPeer => {
  const may = spacesOf(c.device);
  const watch = new Set([...c.watch].filter((id) => { const p = projectById(id); return !!p && !p.host && spaceAllowed(may, p.space); }));
  return { conn, device: c.device, watch, sees: (t) => !t.host && wanted(c, t), all: sharesWith(c), opens: (space) => opens(c, space), send: (data) => void send(conn, data) };
};

const partOf = (c: Conn): Part | undefined => {
  const spaces = spacesOf(c.device);
  return spaces && { spaces, sees: (t) => !t.host && wanted(c, t) };
};
const appPeer = (conn: number, c: Conn): AppPeer => ({ conn, device: c.device, part: partOf(c), send: (data) => void send(conn, data) });

async function handle(conn: number, msg: Record<string, unknown>) {
  const c = conns.get(conn);
  if (!c) return;
  if (msg.t === "pty-in" || msg.t === "pty-size") return farMsg(peerOf(conn, c), msg);
  if (typeof msg.t === "string" && msg.t.startsWith("app-")) return void (c.same && appMsg(appPeer(conn, c), msg));
  switch (msg.t) {
    case "shelves":
      c.shelves = new Set((Array.isArray(msg.names) ? msg.names : []).filter((n): n is ShelfName => SHELVES.includes(n as ShelfName)));
      for (const n of c.shelfSent?.keys() ?? []) if (!c.shelves.has(n)) c.shelfSent!.delete(n);
      soon();
      break;
    case "projects":
      await sendProjects(conn);
      c.info = undefined;
      sendInfo(conn, c);
      void Promise.all(state.accounts.filter((a) => a.providers.length).flatMap((a) => [refreshModels(a.id).catch(() => {}), loadEmail(a.id).catch(() => {})])).then(() => sendInfo(conn, c));
      break;
    case "watch":
      c.watch = new Set(Array.isArray(msg.projects) ? msg.projects.map(String) : []);
      c.sessions = msg.sessions === true;
      c.same = msg.same === true;
      c.agent = msg.agent === true;
      c.chatSent = c.uiSent = c.asksSent = c.settingsSent = c.agentSent = c.hubSent = c.shelfSent = undefined;
      if (c.agent) void readAgentWays();
      c.all = true;
      soon();
      break;
    case "call": {
      const fn = String(msg.fn);
      const args: unknown[] = Array.isArray(msg.args) ? msg.args : [];
      const seq = msg.seq;
      try {
        let value: unknown;
        if (fn === "create") value = create(c, args[0] as Parameters<typeof create>[1]);
        else if (fn === "agentRelease") value = await hub.release(mayHold(c), ownIdNow());
        else if (fn === "agentReleased") value = hub.released(mayHold(c));
        else if (fn === "agentJob") value = agentJob(c, args[0], args[1]);
        else if (fn === "addProject") value = addProjectFor(c, args[0], args[1]);
        else if (fn === "space.put") value = await movePut(c.device, args[0], args[1], args[2], args[3]);
        else if (fn === "space.cancel") value = moveCancel(c.device, args[0]);
        else if (fn === "space.import") {
          const r = await moveImport(c.device, args[0], deviceName(c.device));
          const may = state.settings.deviceSpaces?.[c.device];
          setDeviceSpaces(c.device, may ? [...may, r.space] : undefined);
          value = r;
        }
        else if (fn === "decide") {
          const d = state.decisions.find((x: Decision) => x.id === args[0]);
          const ask = d?.taskId.startsWith("main:") && c.same && seenChat(c, chatOf(d.taskId.slice(5)).space, chatOf(d.taskId.slice(5)).project);
          if (!d || (!ask && !mayReach(reach(c), taskById(d.taskId), taskById))) throw new Error("그 작업은 쓸 수 없어요");
          value = await jobs.decide(String(args[0]), String(args[1]), args[2] && typeof args[2] === "object" ? (args[2] as FormValues) : undefined);
        } else if (fn === "handOn") {
          if (![args[0], args[1]].every((id) => typeof id === "string" && mayReach(reach(c), taskById(id), taskById))) throw new Error("그 작업은 쓸 수 없어요");
          value = jobs.handOn(String(args[0]), String(args[1]));
        } else if (fn.startsWith("far.")) {
          const f = farCall(peerOf(conn, c), fn);
          if (!f) throw new Error(`unknown: ${fn}`);
          value = await f(...args);
        } else if (fn.startsWith("app.")) {
          if (!c.same) throw new Error("bad request");
          value = await appCall(appPeer(conn, c), fn.slice(4), args);
        } else if (SHARED_CALLS[fn]) {
          value = await SHARED_CALLS[fn](c, args);
        } else if (PROJECT_CALLS[fn]) {
          mayUseProject(c, projectOfArgs(args));
          value = await (PROJECT_CALLS[fn] as (...a: unknown[]) => unknown)(...args);
        } else {
          const ok = checkCall(reach(c), fn, args, taskById);
          value = await (JOBS[fn as JobCall] as (...a: unknown[]) => unknown)(...ok);
          const was = taskById(String(ok[0]));
          if (fn === "duplicateTask" && typeof value === "string") updateTask(value, (x) => (x.from = { device: c.device, space: was?.from?.space ?? "" }));
        }
        await send(conn, { t: "ret", seq, value: value ?? null });
      } catch (e) {
        await send(conn, { t: "ret", seq, error: e instanceof Error ? e.message : String(e) });
      }
      soon();
      break;
    }
  }
}

const needsHelper = () => wantsHelper() || remote().devices.length > 0;

async function ownId(): Promise<string | undefined> {
  await startHosts();
  for (const end = Date.now() + 25_000; !remote().id && Date.now() < end; ) await new Promise((r) => setTimeout(r, 250));
  return remote().id;
}

export const getReady = () => void startHosts().catch(() => {});

export async function connectLink(): Promise<string | undefined> {
  const id = await ownId();
  if (!id) return undefined;
  const code = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  await remoteCmd({ cmd: "pair", code, ttl: 600 });
  setRemote((r) => ({ ...r, pair: { code, until: Date.now() + 10 * 60_000 } }));
  const name = await remoteHostName();
  return `ondra://connect/${id}?code=${code}&name=${encodeURIComponent(name)}`;
}

export function answerPair(conn: number, ok: boolean) {
  void remoteCmd({ cmd: "approve", conn, ok }).catch(() => {});
  setRemote((r) => ({ ...r, asks: r.asks.filter((a) => a.conn !== conn), ...(ok ? { pair: undefined } : {}) }));
}

const deviceName = (id: string) => remote().devices.find((d) => d.id === id)?.name ?? Object.values(remote().live).find((d) => d.id === id)?.name ?? "Mac";

export function dropDevice(id: string) {
  remoteCmd({ cmd: "drop", id }).catch((e) => toast(t("연결을 끊지 못했어요: {error}", { error: String(e) }), "bad"));
}

async function forgetDevice(id: string): Promise<boolean> {
  try {
    const list = await remoteForget(id);
    if (list) setRemote((r) => ({ ...r, devices: list }));
    return true;
  } catch (e) {
    toast(t("제거하지 못했어요: {error}", { error: String(e) }), "bad");
    return false;
  }
}

export async function removeDevice(id: string): Promise<boolean> {
  const name = state.settings.hosts?.find((h) => h.id === id)?.name ?? deviceName(id);
  if (!(await forgetDevice(id))) return false;
  removeHost(id, name);
  forgotten(id, name, t("{name}을(를) 제거했어요", { name }));
  return true;
}

const justGone = new Set<string>();

function forgotten(id: string, name: string, said?: string) {
  if (justGone.has(id)) return;
  justGone.add(id);
  setTimeout(() => justGone.delete(id), 60_000);
  if (state.settings.deviceSpaces?.[id]) setDeviceSpaces(id, undefined);
  const left = jobsFrom(state.tasks, id);
  if (!left.length) return void (said && toast(said));
  toast(t("{name}에서 시킨 작업 {n}개는 계속 돌아요", { name, n: left.length }), "info", { label: t("정리|jobs"), run: () => askStopJobs(id, name) }, { stay: true });
}

export function stopJobsFrom(id: string): number {
  const left = jobsFrom(state.tasks, id);
  for (const x of left) {
    if (x.status === "running" || x.status === "waiting" || x.status === "queued") jobs.stopTask(x.id);
    updateTask(x.id, (y) => ((y.archived = true), (y.pinned = false)));
  }
  return left.length;
}

export function askStopJobs(id: string, name: string) {
  const left = jobsFrom(state.tasks, id);
  if (!left.length) return;
  const shown = left.slice(0, 3).map((x) => x.title);
  if (left.length > 3) shown.push(t("외 {n}개", { n: left.length - 3 }));
  void import("../ui/taskMenu").then((m) =>
    m.confirmAsk({
      title: t("{name}에서 시킨 작업 {n}개를 멈추고 보관할까요?", { name, n: left.length }),
      body: shown.join(" · "),
      action: t("멈추고 보관"),
      run: () => toast(t("작업 {n}개를 보관했어요", { n: stopJobsFrom(id) })),
    }),
  );
}

export function setDeviceSpaces(id: string, spaces: string[] | undefined) {
  const next = { ...(state.settings.deviceSpaces ?? {}) };
  delete next[id];
  if (spaces) next[id] = spaces;
  setState("settings", "deviceSpaces", undefined);
  setState("settings", "deviceSpaces", next);
  for (const [conn, c] of conns) {
    if (c.device !== id) continue;
    c.all = true;
    c.info = c.settingsSent = c.agentSent = undefined;
    for (const n of c.shelfSent?.keys() ?? []) shelfDirty.add(n);
    void sendProjects(conn);
    sendInfo(conn, c);
  }
  sharedDirty = true;
  soon();
}

export const sharesSpace = (device: string, space: string) => spaceAllowed(spacesOf(device), space);
export function shareSpace(device: string, space: string, on: boolean) {
  const own = ownSpaces().map((s) => s.id as string);
  const next = own.filter((id) => (id === space ? on : sharesSpace(device, id)));
  setDeviceSpaces(device, next.length === own.length ? undefined : next);
}

const connected = () => !!state.settings.hosts?.length || remote().devices.length > 0;

export function keepAwake() {
  void remoteAwake(!!state.settings.remoteAwake && connected()).catch(() => {});
}

let started = false;
export function initRemote() {
  if (!inTauri || started) return;
  started = true;
  keepAwake();
  void onRemote((ev) => {
    switch (ev.ev) {
      case "ready":
        setRemote((r) => ({ ...r, id: String(ev.id) }));
        break;
      case "devices":
        setRemote((r) => ({ ...r, devices: (ev.list as RemoteDevice[]) ?? [] }));
        break;
      case "pair":
        setRemote((r) => ({ ...r, asks: [...r.asks, { conn: Number(ev.conn), device: ev.device as PairAsk["device"] }] }));
        break;
      case "open": {
        const conn = Number(ev.conn);
        const d = ev.device as { id: string; name: string; both?: boolean };
        conns.set(conn, { device: d.id, watch: new Set(), sent: new Map(), all: true });
        setRemote((r) => ({ ...r, live: { ...r.live, [conn]: { id: d.id, name: d.name } } }));
        if (d.both) dialBack(d.id, d.name || "Mac");
        break;
      }
      case "close": {
        const conn = Number(ev.conn);
        conns.delete(conn);
        farClosed(conn);
        appClosed(conn);
        setRemote((r) => {
          const live = { ...r.live };
          delete live[conn];
          return { ...r, live, asks: r.asks.filter((a) => a.conn !== conn) };
        });
        break;
      }
      case "msg":
        if (ev.data && typeof ev.data === "object") void handle(Number(ev.conn), ev.data as Record<string, unknown>);
        break;
      case "bye": {
        const d = ev.device as { id?: string; name?: string } | undefined;
        if (!d?.id) break;
        forgotBy(d.id);
        forgotten(d.id, d.name || "Mac", t("{name}에서 이 기기 연결을 제거했어요", { name: d.name || "Mac" }));
        break;
      }
      case "peer":
      case "peer-msg":
      case "forward":
      case "forward-end":
        onPeer(ev);
        break;
      case "stopped":
        helperGone();
        for (const conn of conns.keys()) (farClosed(conn), appClosed(conn));
        conns.clear();
        const linking = !!remote().pair;
        setRemote((r) => ({ ...r, id: undefined, live: {}, asks: [], pair: undefined }));
        if (needsHelper() || linking) setTimeout(() => void startHosts().then(connectHosts), 2000);
        break;
    }
  });
  setInterval(() => conns.size && soon(), 1000);
  setInterval(() => {
    for (const [conn, c] of conns) sendInfo(conn, c);
    if ([...conns.values()].some(showsAgent)) void readAgentWays();
  }, 20_000);
  onAgentStatus(() => ((sharedDirty = true), soon()));
  onMessengerStatus(() => ((sharedDirty = true), soon()));
  fromInSide({
    cameIn: (id) => Object.values(remote().live).some((d) => d.id === id),
    removedThere: (id, name) => void forgetDevice(id).then((ok) => ok && forgotten(id, name)),
  });
  createRoot(() => createEffect(on(() => [tidying(), absorbing(), notesPending().length], () => conns.size && (shelfDirty.add("tidy"), soon()), { defer: true })));
  createRoot(() => createEffect(on(createMemo(() => !!state.settings.remoteAwake && connected()), keepAwake)));
  void startUp();
}

async function startUp() {
  const list = await remoteDevices().catch(() => [] as RemoteDevice[]);
  setRemote((r) => (r.devices.length ? r : { ...r, devices: list }));
  const gone = new Set((state.settings.leaving ?? []).map((l) => l.id));
  const legacy = state.settings as { remote?: boolean };
  if (legacy.remote === false) for (const d of list) if (!state.settings.hosts?.some((h) => h.id === d.id)) gone.add(d.id);
  for (const id of gone) if (list.some((d) => d.id === id)) await forgetDevice(id);
  if ("remote" in legacy) setState("settings", produce((s) => void delete (s as { remote?: boolean }).remote));
  if (remote().devices.length) await startHosts().catch(() => {});
  await connectHosts();
}
