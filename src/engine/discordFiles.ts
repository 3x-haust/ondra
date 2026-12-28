import { farStat, discordSend, discordSendFile } from "../lib/native";
import { fetchFile } from "./far";
import { expand } from "./rpc";
import { whyNot } from "./messengers/common";
import { taskById } from "../state/store";
import type { Task } from "../state/types";

const OPEN = "ondra:open:";

const LABEL = String.raw`(?:[^\[\]\n]|\[[^\[\]\n]*\])*`;
const TARGET = String.raw`<[^>\n]+>|(?:file:\/\/|~?\/)(?:[^()\n]|\([^()\n]*\))+|[^)\s]+`;
const links = () => new RegExp(String.raw`(!?)\[(${LABEL})\]\(\s*(${TARGET})\s*\)`, "gi");

export function takePictures(text: string): { text: string; paths: string[] } {
  const paths: string[] = [];
  const left = text.replace(links(), (all, pic: string, _label: string, target: string) => (pic ? (paths.push(bare(target)), "") : all));
  return { text: left, paths };
}

function bare(target: string): string {
  const t = target.trim().replace(/^<|>$/g, "");
  if (!/^file:\/\//i.test(t)) return t;
  return decoded(t.replace(/^file:\/\/(localhost)?/i, ""));
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function localPath(target: string): string | undefined {
  const t = bare(target);
  return /^(\/|~\/)/.test(t) ? expand(t) : undefined;
}

type Kind = "file" | "folder" | "none";
async function kindOf(path: string): Promise<Kind> {
  const f = await farStat(path).catch(() => null);
  return !f || f.sensitive ? "none" : f.dir ? "folder" : "file";
}

const nameOf = (p: string) => p.replace(/\/+$/, "").split("/").pop() || p;

export type Local = { text: string; files: string[]; open: { label: string; path: string }[] };

export async function localLinks(text: string, kind: (p: string) => Promise<Kind> = kindOf): Promise<Local> {
  const found: { all: string; label: string; path: string; pic?: boolean }[] = [];
  for (const m of text.matchAll(links())) {
    const path = localPath(m[3]);
    if (path && (m[1] || m[2])) found.push({ all: m[0], label: m[2] || nameOf(path), path, pic: !!m[1] });
  }
  for (const m of text.matchAll(/(?<![(<\w])file:\/\/[^\s)>\]]+/gi)) {
    const path = localPath(m[0]);
    if (path) found.push({ all: m[0], label: nameOf(path), path });
  }
  const out: Local = { text, files: [], open: [] };
  for (const f of found) {
    let k = await kind(f.path);
    if (k === "none" && decoded(f.path) !== f.path) {
      const other = decoded(f.path);
      k = await kind(other);
      if (k !== "none") f.path = other;
    }
    let said = f.label;
    if (k === "file") {
      out.files.push(f.path);
      if (f.pic) said = "";
    }
    else if (k === "none") said = `${f.label} (첨부할 파일을 읽지 못했어요)`;
    else if (out.open.length < 5) out.open.push({ label: f.label, path: f.path });
    else said = f.label;
    out.text = out.text.replace(f.all, () => said);
  }
  if (found.some((f) => f.pic)) out.text = out.text.replace(/\n{3,}/g, "\n\n").trim();
  return out;
}

export type Grab = (path: string) => Promise<string | undefined>;
export const grabFrom = (host: string): Grab => async (p) => fetchFile(host, bare(p)).catch(() => undefined);

export const grabNear = (host: string): Grab => async (p) => {
  const here = localPath(p);
  if (here && (await kindOf(here)) === "file") return here;
  return grabFrom(host)(p);
};

export const jobHost = (text: string, ended?: Pick<Task, "host">): string | undefined =>
  ended?.host ?? [...text.matchAll(/\]\(([^)]+)\)/g)].flatMap((m) => m[1].match(/t[a-z0-9]{10,}/g) ?? []).map((id) => taskById(id)?.host).find(Boolean);

export async function farLinks(text: string, grab: Grab): Promise<Local> {
  const got = new Map<string, string>();
  const out = await localLinks(text, async (p) => {
    const f = await grab(p);
    if (!f) return "none";
    got.set(p, f);
    return "file";
  });
  return { text: out.text, files: out.files.flatMap((p) => got.get(p) ?? []), open: [] };
}

export async function grabAll(paths: string[], grab: Grab): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    const f = await grab(p);
    if (f) out.push(f);
  }
  return out;
}

export async function attachmentFailed(channel: string, error: unknown): Promise<string[]> {
  return discordSend(channel, `첨부 실패 · ${whyNot(error)}`).catch(() => []);
}

export const sendAttachment = (channel: string, path: string) =>
  discordSendFile(channel, path).catch((e) => attachmentFailed(channel, e));

const places = new Map<string, string>();

export function openRow(open: Local["open"]): unknown[] {
  if (!open.length) return [];
  const buttons = open.slice(0, 5).map((o) => {
    const key = Math.random().toString(36).slice(2, 10);
    places.set(key, o.path);
    if (places.size > 300) places.delete(places.keys().next().value!);
    return { type: 2, style: 2, emoji: { name: "📂" }, label: o.label.slice(0, 80), custom_id: `${OPEN}${key}` };
  });
  return [{ type: 1, components: buttons }];
}

export const openClick = (customId?: string): { path?: string } | undefined => (customId?.startsWith(OPEN) ? { path: places.get(customId.slice(OPEN.length)) } : undefined);
