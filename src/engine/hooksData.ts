// Hooks (Settings › 훅): shell commands that run on agent events, kept as JSON in the app's data folder
// (extensions/hooks.ts reads it in every job). What the page and a connected device's Settings share.
import { hooksSave } from "../lib/native";
import { uid } from "../state/store";

export type HookEvent = "before_tool" | "after_tool" | "prompt" | "start" | "stop";
export interface Hook {
  id: string;
  event: HookEvent;
  /** tool names as a regular expression ("edit|write"); empty = every tool */
  matcher: string;
  command: string;
  enabled: boolean;
  /** only for jobs of this space; unset = every space */
  space?: string;
}

export const EVENTS: { id: HookEvent; label: string }[] = [
  { id: "before_tool", label: "도구를 쓰기 전" },
  { id: "after_tool", label: "도구를 쓴 뒤" },
  { id: "prompt", label: "요청이 올 때" },
  { id: "start", label: "작업이 시작될 때" },
  { id: "stop", label: "답이 끝날 때" },
];
export const forTools = (e: HookEvent) => e === "before_tool" || e === "after_tool";
export const saveHooks = (list: Hook[]) => hooksSave(JSON.stringify(list, null, 2));
/** a new hook is empty and off */
export const newHook = (space?: string, p: Partial<Hook> = {}): Hook => ({ id: uid("hk"), event: "before_tool", matcher: "", command: "", enabled: false, space, ...p });
/** a hook turns on with its first command, and off when the command is cleared */
export const commandPatch = (h: Hook, command: string): Partial<Hook> => {
  const has = !!command.trim();
  return { command, enabled: has ? (h.command.trim() ? h.enabled : true) : false };
};

