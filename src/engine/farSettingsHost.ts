import { askPermission } from "../lib/permissions";
import { accountProviders, inTauri, farPiece, farPut, fsRead, hooksLoad, petExport, petImport, petList, providerCheck, providerModels, skillList, spaceGhLogin, spaceTools, toolStatus, type ProviderTarget } from "../lib/native";
import type { Connection } from "../state/types";
import { isShortcutId, onWindows, parseChord, UNBOUND } from "../lib/shortcuts";
import { labPatch, petConfig, pickPet, removePet, wearPet } from "./pet";
import { menuHidden } from "./skillMenu";
import { ownSpaces, projectsShown, setState, state, uid, updateAccount } from "../state/store";
import { addCustomServer, addServer, PRESETS, readServers, removeServer, serverConfig, serverStates, setEnabled, signIn, signInRelay } from "./services";
import { beginRun } from "./farRuns";
import { secretsDelete, secretsDeleteGroup, secretsNow, secretsSet, secretsSync } from "./secretOps";
import { inLang, t, type Lang } from "../i18n";
import { splitProjectId } from "../state/mirror";
import { EVENTS, saveHooks, type Hook } from "./hooksData";

const bad = () => new Error("bad request");
function need(ok: unknown): asserts ok {
  if (!ok) throw bad();
}
const sent = new Map<string, string>();
const given = new Map<string, string>();
const spaces = () => ownSpaces().map((s) => ({ id: s.id, label: t(s.label) }));

export interface FarHooks { list: Hook[]; spaces: { id: string; label: string }[] }

async function readHooks(): Promise<Hook[]> {
  try {
    const v = JSON.parse(await hooksLoad());
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function checkHooks(v: unknown, was: Hook[]): Hook[] {
  need(Array.isArray(v) && v.length <= 200);
  const seen = new Set<string>();
  return v.map((x) => {
    const h = (x ?? {}) as Record<string, unknown>;
    need(typeof h.id === "string" && h.id && h.id.length <= 64 && !seen.has(h.id));
    seen.add(h.id as string);
    need(EVENTS.some((e) => e.id === h.event));
    need(typeof h.matcher === "string" && h.matcher.length <= 500 && typeof h.command === "string" && h.command.length <= 20_000 && typeof h.enabled === "boolean");
    const space = h.space === undefined || h.space === null || h.space === "" ? undefined : h.space;
    need(space === undefined || (typeof space === "string" && (ownSpaces().some((s) => s.id === space) || was.some((o) => o.id === h.id && o.space === space))));
    return { id: h.id as string, event: h.event as Hook["event"], matcher: (h.matcher as string).trim(), command: h.command as string, enabled: (h.enabled as boolean) && !!(h.command as string).trim(), ...(space ? { space: space as string } : {}) };
  });
}

type Found = { path: string; title: string; cwd: string; updatedAt: number; messages: number; sourceName: string };
const sessionRow = (s: Found, tilde: (p: string) => string, imported: Set<string | undefined>) => ({ path: s.path, title: s.title, cwd: tilde(s.cwd), updatedAt: s.updatedAt, messages: s.messages, sourceName: s.sourceName, done: imported.has(s.path) });

const PAGES: Record<string, { read: (l: Lang) => Promise<unknown>; write?: (v: unknown) => Promise<unknown> }> = {
  hooks: {
    read: async (l): Promise<FarHooks> => {
      const list = await readHooks();
      return inLang(l, () => ({ list, spaces: spaces() }));
    },
    write: async (v) => saveHooks(checkHooks(v, await readHooks())),
  },
  services: {
    read: async (l) => inLang(l, () => ({ spaces: spaces() })),
    write: async (v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      const space = o.space as string;
      need(typeof space === "string" && ownSpaces().some((s) => s.id === space));
      const all = await readServers(space);
      const name = o.name as string;
      const known = () => need(typeof name === "string" && all[name]);
      switch (o.op) {
        case "servers":
          return Object.fromEntries(Object.entries(all).map(([n, x]) => [n, { enabled: x?.enabled !== false }]));
        case "states":
          return (await serverStates(space)).map((x) => ({ name: x.name, state: x.state, tools: x.tools }));
        case "add": {
          const a = PRESETS.find((p) => p.id === o.preset);
          const clientId = typeof o.clientId === "string" ? o.clientId.trim() : "";
          const secret = typeof o.secret === "string" ? o.secret : "";
          need(a && !all[a.id] && (!a.ownApp || (clientId && secret.trim())));
          return addServer(space, a.id, serverConfig({ name: a.id, url: a.url, clientId: clientId || undefined, secret: !!secret.trim(), scope: a.ownApp?.scope, about: a.about }), secret);
        }
        case "custom":
          need(typeof o.name === "string" && typeof o.at === "string" && o.at.trim() && o.at.length <= 2000);
          return addCustomServer(space, o.name, o.at);
        case "remove":
          known();
          return removeServer(space, name);
        case "enable":
          known();
          need(typeof o.on === "boolean");
          return setEnabled(space, name, o.on as boolean);
        case "signIn":
          known();
          return o.relay === true ? beginRun((say, onStop) => signInRelay(space, name, say, onStop)) : signIn(space, name);
      }
      throw bad();
    },
  },
  skills: {
    read: async () => {
      const sk = await import("../views/SkillsTab");
      const { openProposals } = await import("./skillReflect");
      const { tilde } = await import("./rpc");
      const mine = sk.mineEntries();
      const files = await skillList().catch(() => []);
      const where: Record<string, string> = {};
      for (const e of mine) where[e.key] = tilde(e.path);
      for (const f of files) where[`o:${f.name}`] = tilde(f.path);
      return { mine, proposals: openProposals(), where };
    },
    write: async (v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      const sk = await import("../views/SkillsTab");
      const reflect = await import("./skillReflect");
      const entries = async () => {
        const files = await skillList().catch(() => []);
        return [...files.map((f) => sk.ondraEntry(f, "")), ...sk.mineEntries()];
      };
      const entry = async () => {
        const e = (await entries()).find((x) => x.key === o.key);
        need(e);
        return e;
      };
      switch (o.op) {
        case "ondra": {
          const files = await skillList();
          return Promise.all(
            files.map(async (f) => {
              const text = (await fsRead(f.path).catch(() => ({ text: "" }))).text ?? "";
              return { f, description: sk.parseSkill(text).description ?? "", hidden: menuHidden(text) };
            }),
          );
        }
        case "read":
          return (await fsRead((await entry()).path)).text ?? "";
        case "write":
          need(typeof o.text === "string" && o.text.length <= 200_000);
          return sk.writeSkill(await entry(), o.text);
        case "drop": {
          const e = await entry();
          need(e.kind !== "bundled");
          return sk.dropSkill(e);
        }
        case "create":
          need(typeof o.name === "string" && typeof o.description === "string" && typeof o.body === "string" && o.body.length <= 200_000);
          return sk.newSkill(o.name, o.description, o.body, (await entries()).map((e) => e.name));
        case "apply":
          need(typeof o.id === "string");
          return reflect.applyProposal(o.id);
        case "dismiss":
          need(typeof o.id === "string");
          return reflect.dismissProposal(o.id);
      }
      throw bad();
    },
  },
  pet: {
    read: async () => {
      const { BUILTIN, parseSpec } = await import("../pet/spec");
      const list = await petList().catch(() => []);
      const pets: { id: string; name: string; idle: string }[] = [{ id: BUILTIN.id, name: BUILTIN.name, idle: "" }];
      for (const p of list) {
        const spec = parseSpec(p.id, p.json, (f) => `${p.dir}/${f}`);
        const idle = spec?.actions.idle;
        if (!spec || !idle) continue;
        const piece = await farPiece(idle, 0, 1024 * 1024).catch(() => undefined);
        const ext = idle.split(".").pop()?.toLowerCase() ?? "png";
        const mime = ext === "gif" ? "image/gif" : ext === "webp" ? "image/webp" : ext === "svg" ? "image/svg+xml" : "image/png";
        pets.push({ id: p.id, name: spec.name, idle: piece?.data && piece.size <= 1024 * 1024 ? `data:${mime};base64,${piece.data}` : "" });
      }
      return { cfg: petConfig(), pets };
    },
    write: async (v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      const known = async () => {
        const id = o.id;
        need(typeof id === "string" && (id === "default" || (await petList().catch(() => [])).some((p) => p.id === id)));
        return id as string;
      };
      switch (o.op) {
        case "on":
          need(typeof o.on === "boolean");
          return void setState("settings", "pet", { ...petConfig(), names: state.settings.pet?.names, on: o.on as boolean });
        case "hands":
        case "talk":
          need(typeof o.on === "boolean");
          return void setState("settings", "pet", { ...petConfig(), ...labPatch(o.op, o.on as boolean) });
        case "size": {
          const id = await known();
          need(typeof o.n === "number" && o.n >= 48 && o.n <= 160);
          return void setState("settings", "pet", { ...petConfig(), sizes: { ...(state.settings.pet?.sizes ?? {}), [id]: Math.round(o.n as number) } });
        }
        case "rename": {
          const id = await known();
          need(typeof o.name === "string");
          const names = { ...(state.settings.pet?.names ?? {}) };
          if ((o.name as string).trim()) names[id] = (o.name as string).trim().slice(0, 40);
          else delete names[id];
          return void setState("settings", "pet", { ...petConfig(), names });
        }
        case "pick":
          return pickPet(await known());
        case "delete": {
          const id = await known();
          need(id !== "default");
          return removePet(id);
        }
        case "piece":
          need(typeof o.name === "string" && /^[\w.-]{1,120}$/.test(o.name) && typeof o.at === "number" && o.at >= 0 && o.at < 64 * 1024 * 1024 && typeof o.data === "string" && o.data.length <= 1024 * 1024);
          return void sent.set(o.name as string, await farPut("upload", `pet-${o.name}`, o.at as number, o.data as string));
        case "import": {
          const path = sent.get(String(o.name));
          need(path);
          sent.delete(String(o.name));
          return wearPet(await petImport(path));
        }
        case "export": {
          const id = await known();
          need(id !== "default");
          const path = await petExport(id);
          const first = await farPiece(path, 0, 1);
          const key = uid("pet");
          given.set(key, path);
          return { key, name: path.split(/[\\/]/).pop() ?? `${id}.ondrapet`, size: first.size };
        }
        case "exportPiece": {
          const path = given.get(String(o.key));
          need(path && typeof o.at === "number" && o.at >= 0);
          const piece = await farPiece(path, o.at as number, 512 * 1024);
          return { data: piece.data, size: piece.size };
        }
      }
      throw bad();
    },
  },
  "agent-tools": {
    read: async () => null,
    write: async (v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      const tools = await import("../views/Tools");
      const { loadWorkerTools } = await import("../views/contextData");
      const { enabledTools, enabledToolTokens } = await import("./agentTools");
      if (o.op === "load") {
        const c = await loadWorkerTools(o.force === true);
        return { groups: tools.groupsOf(c).map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, on: tools.toolOn(r) })) })), n: enabledTools(c).length, tok: enabledToolTokens(c) };
      }
      need(o.op === "turn" && typeof o.name === "string" && typeof o.on === "boolean");
      const r = tools.groupsOf(await loadWorkerTools(false)).flatMap((g) => g.rows).find((x) => x.tool && (x.optional || x.mcp) && x.name === o.name);
      need(r);
      return tools.turnTool(r, o.on as boolean);
    },
  },
  tools: {
    read: async () => {
      if (!/Macintosh/.test(navigator.userAgent)) return { mac: false };
      const s = await toolStatus();
      return { mac: true, accessibility: !!s?.accessibility, screenRecording: !!s?.screenRecording };
    },
    write: async (v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      need(o.op === "ask" && (o.kind === "accessibility" || o.kind === "screen"));
      return askPermission(o.kind as "accessibility" | "screen");
    },
  },
  import: {
    read: async (l) => {
      const imp = await import("./importer");
      const { tilde } = await import("./rpc");
      if (!imp.sources().length && !imp.scanning()) await imp.scan().catch(() => []);
      const imported = new Set(state.tasks.map((x) => x.origin?.path));
      return inLang(l, () => ({
        scanning: imp.scanning(),
        sources: imp.sources().map((s) => ({ id: s.id, name: s.name, found: s.found, loggedIn: s.loggedIn, n: { rules: s.rules.length, skills: s.skills.length, memories: s.memories.length, sessions: s.sessions.length } })),
        sessions: imp.allSessions().slice(0, 300).map((s) => sessionRow(s, tilde, imported)),
      }));
    },
    write: async (v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      const imp = await import("./importer");
      if (o.op === "scan") return void (await imp.scan());
      if (o.op === "search") {
        need(typeof o.q === "string" && o.q.length <= 200);
        const { tilde } = await import("./rpc");
        const q = o.q.trim().toLowerCase();
        const imported = new Set(state.tasks.map((x) => x.origin?.path));
        return imp.allSessions().map((s) => sessionRow(s, tilde, imported)).filter((s) => `${s.title} ${s.cwd} ${s.sourceName}`.toLowerCase().includes(q)).slice(0, 80);
      }
      const space = ownSpaces().find((s) => s.id === state.space)?.id ?? ownSpaces()[0]?.id;
      need(space);
      if (o.op === "run") return imp.importFrom(imp.sources().filter((s) => s.found), { rules: o.rules === true, skills: o.skills === true, memories: o.memories === true }, space);
      need(o.op === "pickUp" && typeof o.path === "string");
      const s = imp.allSessions().find((x) => x.path === o.path);
      need(s);
      return imp.continueSession(s, space, s.sourceName);
    },
  },
  shortcuts: {
    read: async (l) => {
      const { keyRows } = await import("../views/Settings");
      return inLang(l, () => ({ rows: keyRows(), o: { ...(state.settings.keybindings ?? {}) }, windows: onWindows() }));
    },
    write: async (v) => {
      need(v && typeof v === "object" && !Array.isArray(v));
      const next: Record<string, string> = {};
      for (const [id, chord] of Object.entries(v as Record<string, unknown>)) {
        need(isShortcutId(id) && typeof chord === "string" && (chord === UNBOUND || parseChord(chord)));
        next[id] = chord as string;
      }
      setState("settings", { keybindings: next });
    },
  },
  remote: {
    read: async (l) => {
      const { remoteView } = await import("../views/RemoteSettings");
      const version = await import("@tauri-apps/api/app").then((m) => m.getVersion()).catch(() => "");
      return inLang(l, () => remoteView(version));
    },
    write: async (v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      const hosts = await import("./hosts");
      const r = await import("./remote");
      const id = typeof o.id === "string" ? o.id : "";
      const known = () => need(id && ((state.settings.hosts ?? []).some((h) => h.id === id) || r.remote().devices.some((d) => d.id === id)));
      switch (o.op) {
        case "rename": {
          const name = typeof o.name === "string" ? o.name.trim().slice(0, 40) : "";
          need(name && state.settings.hosts?.some((h) => h.id === id));
          return void setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === id ? { ...x, name } : x)));
        }
        case "look": {
          const { checkedLook } = await import("../state/look");
          const patch = checkedLook(o.patch);
          need(patch);
          if (!id) return void setState("settings", "thisMac", (x) => ({ ...(x ?? {}), ...patch }));
          need(state.settings.hosts?.some((h) => h.id === id));
          return void setState("settings", "hosts", (l) => (l ?? []).map((h) => (h.id === id ? { ...h, ...patch, name: patch.name ?? h.name } : h)));
        }
        case "reconnect":
          known();
          return hosts.reconnect(id);
        case "connect":
          known();
          if (o.how === "reconnect") return hosts.reconnect(id);
          if (o.how === "drop") return r.dropDevice(id);
          need(o.how === "disconnect");
          return hosts.disconnectHost(id), r.dropDevice(id);
        case "spaces": {
          need(r.remote().devices.some((d) => d.id === id));
          const list = o.spaces === null ? undefined : o.spaces;
          need(list === undefined || (Array.isArray(list) && list.every((x) => ownSpaces().some((s) => s.id === x))));
          return r.setDeviceSpaces(id, list as string[] | undefined);
        }
        case "stopJobs":
          known();
          return r.stopJobsFrom(id);
        case "remove":
          known();
          return r.removeDevice(id);
        case "show":
          need(typeof o.host === "string" && typeof o.project === "string" && state.settings.hosts?.some((h) => h.id === o.host));
          return hosts.showHostProject(o.host as string, o.project as string);
        case "link":
          r.getReady();
          return { link: await r.connectLink(), until: r.remote().pair?.until };
        case "add":
          need(typeof o.link === "string" && o.link.length <= 2000);
          return hosts.addHost(o.link);
        case "awake":
          need(typeof o.on === "boolean");
          setState("settings", "remoteAwake", o.on as boolean);
          return r.keepAwake();
        case "answer":
          need(typeof o.conn === "number" && typeof o.ok === "boolean" && r.remote().asks.some((a) => a.conn === o.conn));
          return r.answerPair(o.conn as number, o.ok as boolean);
      }
      throw bad();
    },
  },
  accounts: {
    read: async (l) => {
      const { accountsView } = await import("../views/AccountsPage");
      const { loadEmail, refreshLimits } = await import("../state/limits");
      const mine = state.accounts.filter((a) => ownSpaces().some((s) => s.id === a.space));
      for (const a of mine) {
        const providers = inTauri ? await accountProviders(a.id).catch(() => a.providers) : a.providers;
        if (providers.join() !== a.providers.join()) updateAccount(a.id, (x) => (x.providers = providers));
        await loadEmail(a.id).catch(() => {});
        if (providers.length && (!a.connection || a.connection.pool)) void refreshLimits(a.id);
      }
      return inLang(l, () => accountsView());
    },
    write: (v) => accountsOp(v),
  },
  general: {
    read: async (l) => (await import("./generalPage")).generalRead(l),
    write: async (v) => (await import("./generalPage")).generalWrite(v),
  },
  login: {
    read: async () => null,
    write: async (v) => (await import("./farLogin")).farLoginOp(v),
  },
  secrets: {
    read: async (l) => {
      const now = await secretsNow();
      return inLang(l, () => ({ ...now, spaces: spaces(), projects: Object.fromEntries(ownSpaces().map((s) => [s.id, projectsShown(s.id).map((p) => ({ id: p.id, name: p.name, ...(p.host ? { host: p.host, hostName: p.hostName } : {}) }))])) }));
    },
    write: async (v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      if (o.op === "far") {
        const p = typeof o.project === "string" ? ownSpaces().flatMap((s) => projectsShown(s.id)).find((x) => x.id === o.project && x.host) : undefined;
        const at = splitProjectId(p?.id);
        need(at && ["secretSync", "secretSet", "secretDelete"].includes(o.fn as string));
        const a = (o.arg ?? {}) as Record<string, unknown>;
        const { askHost } = await import("./hosts");
        return askHost(at.host, o.fn as string, [o.fn === "secretSync" ? at.id : { ...a, project: at.id }], 60_000);
      }
      const project = o.project === undefined || o.project === null || o.project === "" ? undefined : o.project;
      need(project === undefined || (typeof project === "string" && (state.projects ?? []).some((p) => p.id === project && !p.host && ownSpaces().some((s) => s.id === p.space))));
      if (o.op === "sync") {
        need(ownSpaces().some((s) => s.id === o.space));
        return { added: (await secretsSync(o.space as string)).added };
      }
      if (o.op === "set") {
        need(typeof o.name === "string" && /^[A-Z0-9_]{1,128}$/.test(o.name) && typeof o.value === "string" && o.value && o.value.length <= 100_000);
        await secretsSet({ name: o.name, value: o.value as string, project: project as string | undefined, writeDotenv: o.writeDotenv === true, addIgnore: o.addIgnore === true });
        return null;
      }
      if (o.op === "del") {
        need(typeof o.name === "string" && o.name);
        await secretsDelete(o.name as string, project as string | undefined);
        return null;
      }
      need(o.op === "delGroup" && Array.isArray(o.places) && o.places.length <= 50);
      const places = (o.places as Record<string, unknown>[]).map((pl) => {
        const pr = pl?.project || undefined;
        need(typeof pl?.item === "string" && pl.item && (pr === undefined || (typeof pr === "string" && (state.projects ?? []).some((p) => p.id === pr && !p.host))));
        return { item: pl.item as string, project: pr as string | undefined };
      });
      await secretsDeleteGroup(places);
      return null;
    },
  },
};

const ownSpace = (id: unknown) => typeof id === "string" && ownSpaces().some((s) => s.id === id);
const ownAccount = (id: unknown) => {
  const a = typeof id === "string" ? state.accounts.find((x) => x.id === id) : undefined;
  need(a && ownSpace(a.space));
  return a;
};
const str = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;

function checkHeaders(v: unknown): { name: string; value: string | null }[] {
  need(Array.isArray(v) && v.length <= 20);
  return v.map((h) => {
    const o = (h ?? {}) as Record<string, unknown>;
    need(str(o.name, 100) && (o.value === null || str(o.value, 10_000)));
    return { name: o.name as string, value: o.value as string | null };
  });
}

async function checkTarget(v: unknown): Promise<ProviderTarget> {
  const { APIS } = await import("./connections");
  const o = (v ?? {}) as Record<string, unknown>;
  need(str(o.baseUrl, 500) && /^https?:\/\//.test(o.baseUrl as string) && APIS.some((a) => a.id === o.api) && (o.key === null || str(o.key, 10_000)));
  const stored = o.stored as { accountId?: unknown; provider?: unknown } | null;
  if (stored) need(ownAccount(stored.accountId).connection?.provider === stored.provider);
  return { baseUrl: o.baseUrl as string, api: o.api as ProviderTarget["api"], key: o.key as string | null, headers: checkHeaders(o.headers), stored: stored ? { accountId: stored.accountId as string, provider: stored.provider as string } : null };
}

async function checkConnection(v: unknown, provider?: string): Promise<Connection> {
  const { APIS, PRESETS: CONN } = await import("./connections");
  const c = (v ?? {}) as Record<string, unknown>;
  need(typeof c.provider === "string" && /^direct-[a-z0-9-]{1,48}$/.test(c.provider) && (!provider || provider === c.provider));
  need(CONN.some((p) => p.id === c.preset) && str(c.baseUrl, 500) && /^https?:\/\//.test(c.baseUrl as string) && APIS.some((a) => a.id === c.api));
  need(Array.isArray(c.headers) && c.headers.length <= 20 && c.headers.every((h) => str(h, 100)) && typeof c.hasKey === "boolean");
  need(Array.isArray(c.models) && c.models.length >= 1 && c.models.length <= 500);
  const pos = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 100_000_000;
  const models = (c.models as Record<string, unknown>[]).map((m) => {
    need(m && str(m.id, 200) && (m.id as string).trim() && (m.name === undefined || str(m.name, 200)) && pos(m.contextWindow) && pos(m.maxTokens));
    need(typeof m.tools === "boolean" && typeof m.reasoning === "boolean" && typeof m.image === "boolean");
    need(m.efforts === undefined || (Array.isArray(m.efforts) && m.efforts.length <= 10 && m.efforts.every((e) => str(e, 20))));
    return { id: m.id as string, ...(m.name ? { name: m.name as string } : {}), contextWindow: m.contextWindow as number, maxTokens: m.maxTokens as number, tools: m.tools as boolean, reasoning: m.reasoning as boolean, image: m.image as boolean, ...(m.efforts ? { efforts: m.efforts as string[] } : {}) };
  });
  return { provider: c.provider as string, preset: c.preset as string, baseUrl: c.baseUrl as string, api: c.api as Connection["api"], headers: c.headers as string[], hasKey: c.hasKey as boolean, ...(c.pool === true ? { pool: true } : {}), models };
}

const caught = <R,>(p: Promise<R>) => p.then((ok) => ({ ok }), (fail) => ({ fail }));

async function accountsOp(v: unknown): Promise<unknown> {
  const o = (v ?? {}) as Record<string, unknown>;
  const page = await import("../views/AccountsPage");
  switch (o.op) {
    case "rename":
      ownAccount(o.id);
      need(str(o.v, 80));
      return page.renameAccount(o.id as string, o.v as string);
    case "move":
      ownAccount(o.id);
      need(ownSpace(o.space));
      return updateAccount(o.id as string, (x) => (x.space = o.space as string));
    case "remove":
      ownAccount(o.id);
      return page.removeAccount(o.id as string);
    case "account":
      return ownAccount(o.id);
    case "added":
      need(typeof o.id === "string" && ACCOUNT_ID.test(o.id) && !state.accounts.some((a) => a.id === o.id) && ownSpace(o.space));
      return page.finishAdd(o.id as string, o.space as string);
    case "connModels":
      return caught(providerModels(await checkTarget(o.target)));
    case "connCheck":
      need(str(o.id, 200) && typeof o.reasoning === "boolean");
      return caught(providerCheck(await checkTarget(o.target), o.id as string, o.reasoning as boolean));
    case "connSave": {
      const sv = (o.save ?? {}) as Record<string, unknown>;
      need(typeof sv.accountId === "string" && ACCOUNT_ID.test(sv.accountId) && ownSpace(sv.space) && typeof sv.editing === "boolean" && str(sv.label, 80) && (sv.key === null || str(sv.key, 10_000)) && (sv.poolKey === undefined || str(sv.poolKey, 10_000)));
      const was = sv.editing ? ownAccount(sv.accountId) : undefined;
      need(sv.editing ? was?.connection && was.id === o.editing : !state.accounts.some((a) => a.id === sv.accountId));
      const next = await checkConnection(sv.next, was?.connection?.provider);
      const { saveConnection } = await import("../views/Connection");
      return saveConnection({ accountId: sv.accountId as string, space: sv.space as string, editing: sv.editing as boolean, label: sv.label as string, key: sv.key as string | null, ...(sv.poolKey === undefined ? {} : { poolKey: sv.poolKey as string }), headers: checkHeaders(sv.headers), next });
    }
    case "tools": {
      need(ownSpace(o.space));
      return spaceTools(state.spaces.find((s) => s.id === o.space)!);
    }
    case "saveSpace": {
      const sv = (o.save ?? {}) as Record<string, unknown>;
      need((sv.id === undefined || ownSpace(sv.id)) && str(sv.label, 80) && str(sv.rules, 20_000) && typeof sv.command === "string" && /^[a-z0-9_-]{0,40}$/.test(sv.command));
      need(str(sv.folder, 1000) && (sv.folder === "~" || (sv.folder as string).startsWith("~/") || (sv.folder as string).startsWith("/") || /^(?:~\\|[A-Za-z]:[\\/])/.test(sv.folder as string)));
      const git = sv.git as { name?: unknown; email?: unknown } | undefined;
      need(git === undefined || (str(git.name, 200) && str(git.email, 200)));
      return page.saveSpace({ id: sv.id as string | undefined, label: sv.label as string, folder: sv.folder as string, rules: sv.rules as string, command: sv.command as string, git: git as { name: string; email: string } | undefined });
    }
    case "dirs":
      need(str(o.path, 1000));
      return page.dirsAt(o.path as string);
    case "cliHome": {
      need(ownSpace(o.space) && str(o.path, 1000));
      const at = await page.dirsAt(o.path as string);
      return setState("spaces", (x) => x.id === o.space, { cliHome: at.path });
    }
    case "ghLogin": {
      need(ownSpace(o.space));
      const s = state.spaces.find((x) => x.id === o.space)!;
      if (o.relay !== true) return spaceGhLogin(s);
      const { ghLoginRelay } = await import("./ghLogin");
      return beginRun((say, onStop) => ghLoginRelay(s, say, onStop));
    }
    case "deleteSpace":
      need(ownSpace(o.id) && o.id !== "home");
      return page.deleteSpace(o.id as string);
    case "moveSpace": {
      need(ownSpace(o.id) && o.id !== "home" && typeof o.host === "string" && state.settings.hosts?.some((h) => h.id === o.host));
      const { busyIn, moveSpace, moving } = await import("./spaceMove");
      if (moving()) throw new Error(t("다른 워크스페이스를 옮기는 중이에요"));
      if (busyIn(state, o.id as string).length) throw new Error(t("진행 중인 작업 {n}개가 끝나야 옮길 수 있어요", { n: busyIn(state, o.id as string).length }));
      if (o.relay !== true) return void moveSpace(o.id as string, o.host as string).catch(() => {});
      return beginRun(async (say) => {
        const tick = setInterval(() => moving() && say({ done: moving()!.done, total: moving()!.total }), 400);
        try {
          return await moveSpace(o.id as string, o.host as string);
        } finally {
          clearInterval(tick);
        }
      });
    }
  }
  throw bad();
}

export async function settingsRead(page: string, l: Lang): Promise<unknown> {
  const p = PAGES[page];
  need(p);
  return p.read(l);
}

export async function settingsWrite(page: string, v: unknown): Promise<unknown> {
  const p = PAGES[page];
  need(p?.write);
  return (await p.write(v)) ?? null;
}
