import { absorbNotes, absorbing, findNotes, notesPending } from "../engine/absorb";
import { memoryHistory, memoryVersion, restoreMemoryAt } from "../engine/memgit";
import { expand } from "../engine/rpc";
import { tidying, tidyMemory } from "../engine/tidy";
import { fsRead, memoryFolder, revealPath } from "../lib/native";
import { splitProjectId, splitSpaceId } from "./mirror";
import { askApp, onHost, openShelves, shelf } from "./shelf";
import { projectsIn, projectsShown, state } from "./store";
import type { AppState, JournalEntry, Memory, ProjectNow, Space } from "./types";

type Note = { path: string; space?: string; project?: string };
export interface MemoryFiles {
  bySpace: { space: string; files: string[] }[];
  byProject: { project: string; files: string[] }[];
}
export type MemoryVersion = { sha: string; at: number; msg: string };

export const memoryHost = () => splitSpaceId(state.space)?.host;
export const memorySpace = () => splitSpaceId(state.space)?.id ?? state.space;
const list = <T>(name: "memory" | "journal") => Object.values(shelf(memoryHost(), name) ?? {}) as T[];
const extra = <T>(key: string) => shelf(memoryHost(), "tidy")?.[key] as T | undefined;
const busy = () => extra<{ tidying: boolean; absorbing: boolean }>("busy");

export const openBook = () => {
  const host = memoryHost();
  if (host) openShelves(host, "memory", "journal", "now", "tidy");
};
export const bookMemory = (): Memory[] => (memoryHost() ? list<Memory>("memory") : state.memory);
export const bookJournal = (): JournalEntry[] => (memoryHost() ? list<JournalEntry>("journal") : (state.journal ?? []));
export const bookNow = () => (memoryHost() ? shelf(memoryHost(), "now") : state.memoryNow ?? {}) as Record<string, ProjectNow>;
export const bookTidy = (): AppState["memoryTidy"] => (memoryHost() ? (extra<AppState["memoryTidy"]>("tidy") ?? undefined) : state.memoryTidy);
export const bookTidying = () => (memoryHost() ? !!busy()?.tidying : tidying());
export const bookAbsorbing = () => (memoryHost() ? !!busy()?.absorbing : absorbing());
export const bookNotes = (): Note[] => (memoryHost() ? (extra<Note[]>("notes") ?? []) : notesPending());
export const bookSpaces = (): Space[] => state.spaces.filter((s) => s.id === state.space).map((s) => ({ ...s, id: memorySpace() }));
export const bookProjects = (): { id: string; name: string; folder: string; space: string }[] =>
  memoryHost()
    ? projectsShown(state.space).map((p) => ({ id: splitProjectId(p.id)?.id ?? p.id, name: p.name, folder: p.folder, space: memorySpace() }))
    : projectsIn(state.space);
export const bookPath = (p: string) => {
  const home = memoryHost() ? extra<string>("home") : undefined;
  return home && (p === "~" || p.startsWith("~/")) ? home + p.slice(1) : expand(p);
};

export const tidyBook = () => {
  const host = memoryHost();
  return host ? void onHost(host, "tidyMemory", state.space).catch(() => {}) : void tidyMemory(true, state.space);
};
export const absorbBook = () => {
  const host = memoryHost();
  return host ? void onHost(host, "absorbNotes", state.space).catch(() => {}) : void absorbNotes(notesPending().filter((n) => n.space === state.space));
};
export const lookForNotes = () => {
  const host = memoryHost();
  return host ? void askApp(host, "findNotes", [], 60_000).catch(() => {}) : void findNotes();
};
export const bookVersion = () => (memoryHost() ? bookMemory().length + 1 : memoryVersion());
export const bookHistory = (): Promise<MemoryVersion[]> => {
  const host = memoryHost();
  return host ? askApp<MemoryVersion[]>(host, "memoryHistory", []) : memoryHistory(80);
};
export const restoreBook = (sha: string): Promise<number> => {
  const host = memoryHost();
  return host ? onHost<number>(host, "restoreMemoryAt", sha, state.space) : restoreMemoryAt(sha);
};
export async function openBookFolder(folder?: string) {
  const host = memoryHost();
  if (host) return void onHost(host, "openMemory", folder).catch(() => {});
  const dir = folder ? `${expand(folder).replace(/\/$/, "")}/.ondra/memory` : await memoryFolder();
  if (dir) await revealPath(dir);
}

export async function instructionFiles(folder: string): Promise<string[]> {
  const root = expand(folder);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const f of ["AGENTS.md", "CLAUDE.md"]) {
    const r = await fsRead(`${root}/${f}`).catch(() => null);
    if (!r || (r as { error?: string }).error || r.text === null || seen.has(r.text)) continue;
    seen.add(r.text);
    out.push(`${root}/${f}`);
  }
  return out;
}
export async function bookFiles(): Promise<MemoryFiles> {
  const host = memoryHost();
  if (host) return askApp<MemoryFiles>(host, "memoryFiles", [state.space], 60_000).catch(() => ({ bySpace: [], byProject: [] }));
  const bySpace = await Promise.all(bookSpaces().map(async (s) => ({ space: s.id, files: await instructionFiles(s.folder) })));
  const byProject = await Promise.all(bookProjects().map(async (p) => ({ project: p.folder, files: await instructionFiles(p.folder) })));
  return { bySpace, byProject };
}
