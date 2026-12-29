import { state } from "./store";
import type { Permission } from "./types";
import { inSpace, peek, put } from "./viewState";

const key = (space: string, project?: string) => inSpace(space, `permission/${project ?? ""}`);

export function chatPermission(space: string, project?: string): Permission {
  const own = peek(key(space, project));
  return own === "ask" || own === "auto" || own === "full" ? own : (state.settings.permission ?? "auto");
}
export const setChatPermission = (space: string, project: string | undefined, p: Permission) => put(key(space, project), p === (state.settings.permission ?? "auto") ? undefined : p);
