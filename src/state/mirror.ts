import { createStore } from "solid-js/store";
import type { Limit } from "../lib/native";
import type { AgentNote, AgentPlace, CaptainMessage, Decision, Project, Routine, SpaceId, Task } from "./types";

export type HostStatus = "off" | "connecting" | "waiting" | "ok" | "denied" | "lost";

export interface HostMirror {
  status: HostStatus;
  reason?: string;
  since?: number;
  projects: { id: string; name: string; folder: string; space?: string; spaceId?: string }[];
  tasks: Task[];
  info?: HostInfo;
  decisions?: Decision[];
  chat?: FarMessage[];
  asks?: Decision[];
  ui?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  agent?: FarAgent;
  hub?: { on: boolean; at: number };
  shelf?: Partial<Record<ShelfName, Record<string, unknown>>>;
}

export const SHELVES = ["results", "routines", "btws", "side", "suggest", "picks", "order", "ctx", "memory", "journal", "now", "tidy"] as const;
export type ShelfName = (typeof SHELVES)[number];
export const ALWAYS: readonly ShelfName[] = ["results", "routines", "btws", "side", "suggest", "picks", "order", "ctx"];

export interface FarAgent {
  name: string;
  on: boolean;
  status: { state: "off" | "connecting" | "on" | "stopped"; why?: string };
  notes: AgentNote[];
  ways: string;
  routines: Routine[];
  settings?: FarAgentSettings;
  messengers?: Record<string, { state: "off" | "connecting" | "on" | "stopped"; why?: string }>;
}

export interface FarAgentSettings {
  token: boolean;
  ownerId?: string;
  voice?: string;
  others: boolean;
  space?: string;
  account?: string;
  places: AgentPlace[];
  spaces?: Record<string, { label: string; device?: string }>;
  channels: string[];
  rooms: Record<string, string>;
}

export type FarMessage = CaptainMessage & { draft?: string; thought?: string };

export interface HostInfo {
  version?: string;
  spaces: { id: string; label: string }[];
  accounts: {
    id: string;
    space: string;
    name: string;
    email?: string;
    services: string[];
    limits: Limit[];
    credits?: string;
    models: string[];
    model?: string;
    effort?: string;
    levels?: Record<string, string[]>;
    speeds?: Record<string, string[]>;
    names?: Record<string, string>;
  }[];
  pick: Record<string, string>;
  agentTalk?: boolean;
  app?: boolean;
  part?: boolean;
}

export interface FarAsk {
  id: string;
  title: string;
  ask: string;
  project?: string;
  space: string;
  hostSpace?: string;
  spaceLabel?: string;
  account?: string;
  model?: string;
  thinking?: string;
  display?: string;
  branch?: string;
  priority?: Task["priority"];
  weight?: Task["weight"];
  origin?: Task["origin"];
  isolate?: boolean;
  after?: string[];
  reach?: string[];
  follows?: string;
  issue?: Task["issue"];
  by?: string;
  permission?: Task["permission"];
  agent?: Pick<NonNullable<Task["agent"]>, "channel" | "room" | "quiet" | "shots" | "flat" | "checklist">;
}

export const [mirror, setMirror] = createStore<{ hosts: Record<string, HostMirror> }>({ hosts: {} });

export const remoteProjectId = (host: string, id: string) => `r:${host}:${id}`;
export function splitProjectId(id?: string): { host: string; id: string } | undefined {
  const m = id?.match(/^r:([0-9a-f]{64}):(.+)$/);
  return m ? { host: m[1], id: m[2] } : undefined;
}

export const hostSpaceId = (host: string, id: string) => `h:${host}:${id}`;
export function splitSpaceId(id?: string): { host: string; id: string } | undefined {
  const m = id?.match(/^h:([0-9a-f]{64}):(.+)$/);
  return m ? { host: m[1], id: m[2] } : undefined;
}

export function mirroredTasks(): Task[] {
  const out: Task[] = [];
  for (const h of Object.values(mirror.hosts)) out.push(...h.tasks);
  return out;
}

export function mirroredDecisions(): Decision[] {
  const out: Decision[] = [];
  for (const h of Object.values(mirror.hosts)) out.push(...(h.decisions ?? []), ...(h.asks ?? []));
  return out;
}
export const mirroredDecision = (id: string) => mirroredDecisions().find((d) => d.id === id);

export const readAt = new Map<string, number>();
export const seenHere = (t: Task) => (readAt.get(t.id) ?? -1) >= t.entries.length;

export function hostOfTask(id: string): string | undefined {
  for (const [host, h] of Object.entries(mirror.hosts)) if (h.tasks.some((t) => t.id === id)) return host;
  return undefined;
}

export function linkedProjects(links: { host: string; id: string; space: SpaceId; name?: string; folder?: string }[] | undefined, hostName: (h: string) => string): Project[] {
  return (links ?? []).map((l) => {
    const p = mirror.hosts[l.host]?.projects.find((x) => x.id === l.id);
    return { id: remoteProjectId(l.host, l.id), space: l.space, name: p?.name ?? l.name ?? "", folder: p?.folder ?? l.folder ?? "", host: l.host, hostName: hostName(l.host) };
  });
}

export type LinkTone = "ok" | "trying" | "down" | "off";
export function linkTone(h: HostMirror | undefined): LinkTone {
  const s = h?.status ?? "connecting";
  if (s === "ok" || s === "off") return s;
  return (s === "connecting" || s === "waiting") && !h?.since ? "trying" : "down";
}

export function linkWord(h: HostMirror | undefined): "연결됨" | "연결 중" | "연결 안 됨" {
  const tone = linkTone(h);
  return tone === "ok" ? "연결됨" : tone === "trying" ? "연결 중" : "연결 안 됨";
}

export function hostStatusText(h: HostMirror | undefined, seen?: number, t: (k: string, v?: Record<string, string | number>) => string = (k) => k, ago: (at?: number) => string = () => ""): string {
  const s = h?.status ?? "connecting";
  if (s === "denied" && h?.reason === "off") return t("그 기기에서 연결을 꺼 뒀어요");
  if (s === "denied" && (h?.reason === "unknown" || h?.reason === "revoked")) return t("그 기기에서 이 기기를 제거했어요");
  if (s === "denied") return t("거절됨");
  if (s === "off") return t("연결 끊음");
  if (s === "lost" && h?.reason === "dropped") return t("그 기기에서 연결을 끊었어요");
  if (s === "waiting") return t("그 기기에서 허용을 기다려요");
  if (s === "ok") return t("연결됨");
  const at = h?.since ?? seen;
  if (s === "connecting" && !at) return t("연결 중");
  if (at && Date.now() - at < 60_000) return s === "connecting" ? t("연결이 끊겨서 다시 연결하는 중") : t("연결이 끊겼어요");
  return at ? t("{ago}부터 연결 안 됨", { ago: ago(at) }) : t("연결 안 됨");
}

export function chatHere(host: string, m: FarMessage): FarMessage {
  return { ...m, space: hostSpaceId(host, m.space), ...(m.project ? { project: projectHere(host, m.project) } : {}), ...(m.up ? { up: remoteProjectId(host, m.up) } : {}) };
}

export function askHere(host: string, d: Decision): Decision {
  const [space, project] = d.taskId.slice(5).split("~");
  return { ...d, taskId: `main:${hostSpaceId(host, space)}${project ? `~${projectHere(host, project)}` : ""}` };
}
const projectHere = (host: string, project: string) => (project === "@agent" || project.startsWith("@agent:") ? project : remoteProjectId(host, project));

export const toThere = (host: string, s: string) => s.split(`h:${host}:`).join("").split(`r:${host}:`).join("");
export function deepThere(host: string, v: unknown): unknown {
  if (typeof v === "string") return toThere(host, v);
  if (Array.isArray(v)) return v.map((x) => deepThere(host, x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepThere(host, x)]));
  return v;
}
export function deepHere(host: string, v: unknown): unknown {
  if (typeof v === "string") return mirror.hosts[host]?.projects.some((p) => p.id === v) ? remoteProjectId(host, v) : v;
  if (Array.isArray(v)) return v.map((x) => deepHere(host, x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepHere(host, x)]));
  return v;
}
