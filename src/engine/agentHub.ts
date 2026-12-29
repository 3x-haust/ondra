import { freshAgent } from "../lib/freshAgent";
import { mirror, setMirror, hostSpaceId, splitSpaceId } from "../state/mirror";
import { ownSpaces, setState, state } from "../state/store";
import type { AgentNote, AgentPlace, AgentSettings, Routine } from "../state/types";
import { createEffect, createRoot } from "solid-js";
import { fsWrite } from "../lib/native";
import { askHost, hostName, onPeerKind } from "./hosts";
import { setAgent, startAgent, stopAgent } from "./discord";
import { readWays, waysPath } from "./agentWays";
import { anyReady } from "./messengers";
import { t } from "../i18n";

export interface Handover {
  settings: Partial<AgentSettings>;
  notes: AgentNote[];
  ways: string;
  routines: (Routine & { spaceLabel?: string })[];
}

export const holding = () => !!state.settings.agent?.on;

export function hubElsewhere(): string | undefined {
  let best: { host: string; at: number } | undefined;
  for (const [host, h] of Object.entries(mirror.hosts)) if (h.status === "ok" && h.hub?.on && (!best || h.hub.at > best.at)) best = { host, at: h.hub.at };
  return best?.host;
}

export function knownHub(): string | undefined {
  if (holding()) return undefined;
  const h = hubElsewhere() ?? state.settings.agent?.hub;
  return h && (state.settings.hosts ?? []).some((x) => x.id === h) ? h : undefined;
}

export function spaceForTaker(id: string | undefined, hub: string, taker: string): string | undefined {
  if (!id) return undefined;
  const sp = splitSpaceId(id);
  if (!sp) return hostSpaceId(hub, id);
  return sp.host === taker ? sp.id : id;
}

export async function release(taker: string, me: string): Promise<Handover> {
  const a: AgentSettings = state.settings.agent ?? freshAgent();
  await stopAgent();
  setAgent({ on: false, hub: taker, claimAt: undefined });
  const map = (id?: string) => spaceForTaker(id, me, taker);
  const place = (p: AgentPlace): AgentPlace => ({ channel: p.channel, ...(p.label ? { label: p.label } : {}), ...(map(p.space) ? { space: map(p.space) } : {}) });
  const { on: _on, hub: _hub, claimAt: _at, account: _acct, space, places, ...rest } = a;
  return {
    settings: { ...rest, ...(map(space) ? { space: map(space) } : {}), places: (places ?? []).map(place) },
    notes: state.agentNotes ?? [],
    ways: await readWays(),
    routines: (state.routines ?? []).filter((r) => r.agent && !r.host).map((r) => ({ ...r, spaceLabel: state.spaces.find((s) => s.id === r.space)?.label })),
  };
}

export function released(taker: string) {
  if (state.settings.agent?.hub !== taker || holding()) return;
  setState("agentNotes", []);
  setState("routines", (l) => (l ?? []).filter((r) => !r.agent || !!r.host));
}

export async function adopt(h: Handover) {
  const own = ownSpaces();
  const have = new Map((state.agentNotes ?? []).map((n) => [n.id, n]));
  for (const n of h.notes ?? []) if (!have.has(n.id) || (n.updatedAt ?? n.at) > (have.get(n.id)!.updatedAt ?? have.get(n.id)!.at)) have.set(n.id, n);
  setState("agentNotes", [...have.values()]);
  if (h.ways?.trim()) await fsWrite(await waysPath(), h.ways.trim() + "\n").catch(() => {});
  const ids = new Set((state.routines ?? []).map((r) => r.id));
  const routines = (h.routines ?? [])
    .filter((r) => !ids.has(r.id))
    .map(({ spaceLabel, ...r }) => ({ ...r, space: (own.find((s) => s.label === spaceLabel) ?? own[0])?.id ?? r.space, accountId: undefined }));
  if (routines.length) setState("routines", (l) => [...(l ?? []), ...routines]);
  const cur = state.settings.agent ?? freshAgent();
  const kept = (p: AgentPlace) => cur.places?.find((x) => x.channel === p.channel && x.space === p.space)?.account;
  setAgent({ ...h.settings, messengers: cur.messengers, account: cur.account, places: (h.settings.places ?? []).map((p) => (kept(p) ? { ...p, account: kept(p) } : p)) });
}

export async function takeHere() {
  if (!(await anyReady())) throw new Error(t("아래에서 메신저를 하나 이상 켜 주세요"));
  const from = knownHub();
  if (from) {
    if (mirror.hosts[from]?.status !== "ok") throw new Error(t("{name}이(가) 연결돼 있어야 넘겨받을 수 있어요", { name: hostName(from) }));
    await adopt(await askHost<Handover>(from, "agentRelease", [], 60_000));
    void askHost(from, "agentReleased", []).catch(() => {});
  }
  setAgent({ on: true, hub: undefined, claimAt: Date.now() });
  await startAgent();
}

let settling = false;
async function settle(host: string, at: number) {
  const mine = state.settings.agent?.claimAt ?? 0;
  if (settling || mine < at || (mine === at && host > (await import("./remote")).remote().id!)) return;
  settling = true;
  try {
    await adopt(await askHost<Handover>(host, "agentRelease", [], 60_000));
    void askHost(host, "agentReleased", []).catch(() => {});
  } catch {
  } finally {
    settling = false;
  }
}

onPeerKind("hub", (host, d) => {
  const on = d.on === true;
  const at = typeof d.at === "number" ? d.at : 0;
  if (mirror.hosts[host]) setMirror("hosts", host, "hub", { on, at });
  if (on && !holding() && state.settings.agent?.hub !== host) setAgent({ hub: host });
});
createRoot(() =>
  createEffect(() => {
    if (!holding()) return;
    void state.settings.agent?.claimAt;
    for (const [host, h] of Object.entries(mirror.hosts)) if (h.status === "ok" && h.hub?.on) void settle(host, h.hub.at);
  }),
);
