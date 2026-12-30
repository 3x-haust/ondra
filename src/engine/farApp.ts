import type { Part } from "./farPart";

export interface AppPeer {
  conn: number;
  device: string;
  part?: Part;
  send: (data: Record<string, unknown>) => void;
}
export type AppCall = (p: AppPeer, ...args: never[]) => unknown;

const messages = new Map<string, (p: AppPeer, msg: Record<string, unknown>) => void>();
const closed: ((conn: number) => void)[] = [];
export const onAppMsg = (kind: `app-${string}`, fn: (p: AppPeer, msg: Record<string, unknown>) => void) => void messages.set(kind, fn);
export const onAppClosed = (fn: (conn: number) => void) => void closed.push(fn);
export const appMsg = (p: AppPeer, msg: Record<string, unknown>) => messages.get(String(msg.t))?.(p, msg);
export const appClosed = (conn: number) => closed.forEach((f) => f(conn));

export async function appCall(p: AppPeer, name: string, args: unknown[]): Promise<unknown> {
  const { CALLS } = await import("./farCalls");
  if (!Object.prototype.hasOwnProperty.call(CALLS, name)) throw new Error(`unknown: app.${name}`);
  if (p.part && !(await import("./farPart")).partMay(p.part, name, args)) throw new Error("그 워크스페이스는 쓸 수 없어요");
  return (CALLS[name] as (p: AppPeer, ...a: unknown[]) => unknown)(p, ...args);
}
