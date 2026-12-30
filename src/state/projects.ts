import { pickFolder } from "../lib/native";
import { t } from "../i18n";
import { walkFolder } from "./folderWalk";
import { lineOf } from "./line";
import { remoteProjectId, setMirror, splitProjectId, splitSpaceId } from "./mirror";
import { addProject, moveProject, projectById, projectsShown, removeProject, renameProject, spaceById, updateTask } from "./store";
import { askApp, onHost, sayHost } from "./shelf";
import type { SpaceId, Task } from "./types";

const LANDS = 5_000;
async function landed(id: string) {
  for (const end = Date.now() + LANDS; !projectById(id) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
  return projectById(id) ? id : undefined;
}

export async function pickProjectFolder(space: SpaceId): Promise<string | undefined> {
  const title = t("프로젝트 폴더 선택");
  const far = splitSpaceId(space);
  if (!far) {
    const dir = await pickFolder(title);
    return dir ? addProject(space, dir) : undefined;
  }
  const dir = await walkFolder(title, spaceById(space).folder || "~", {
    list: (path) => askApp(far.host, "dirs", [path]),
    make: (path, name) => askApp(far.host, "makeDir", [path, name]),
  });
  if (!dir) return undefined;
  const id = await onHost<string>(far.host, "addProject", space, dir).catch(() => undefined);
  return id ? landed(remoteProjectId(far.host, id)) : undefined;
}

export const nameProject = (id: string, name: string) => void (sayHost(splitProjectId(id)?.host, "renameProject", id, name) || renameProject(id, name));
export const dropProject = (id: string) => void (sayHost(splitProjectId(id)?.host, "removeProject", id) || removeProject(id));

export function orderProject(space: SpaceId, id: string, to: number) {
  const host = splitSpaceId(space)?.host;
  if (!host) return moveProject(space, id, to);
  const ids = projectsShown(space).map((p) => p.id).filter((x) => x !== id);
  ids.splice(Math.max(0, Math.min(to, ids.length)), 0, id);
  setMirror("hosts", host, "shelf", (s) => ({ ...(s ?? {}), order: { order: ids } }));
  sayHost(host, "orderProjects", space, ids);
}

export function fileJob(job: Task, project: string) {
  if (sayHost(job.host, "fileJob", job.id, project)) return;
  for (const x of lineOf(job)) updateTask(x.id, (y) => (y.project = project));
}

export const canFile = (job: Task, project: string) => (job.host ?? "") === (splitProjectId(project)?.host ?? "") && !!projectById(project);
