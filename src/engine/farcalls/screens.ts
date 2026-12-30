import { browserHold, browserStreamPort, inBrowserShare, remoteCmd } from "../../lib/native";
import { state } from "../../state/store";
import { onAppClosed, type AppCall, type AppPeer } from "../farApp";

const bad = () => new Error("bad request");
const jobOf = (id: unknown) => {
  const job = state.tasks.find((x) => x.id === id);
  if (!job) throw new Error("그 작업은 쓸 수 없어요");
  return job;
};
const allow = (p: AppPeer, port: number) => remoteCmd({ cmd: "allow", conn: p.conn, port });

const holds = new Map<number, Map<string, string>>();
const letGo = (conn: number, id: string) => {
  const space = holds.get(conn)?.get(id);
  holds.get(conn)?.delete(id);
  if (space !== undefined && ![...holds.values()].some((m) => m.has(id))) return browserHold(id, space, false);
  return Promise.resolve(false);
};

onAppClosed((conn) => {
  for (const id of [...(holds.get(conn)?.keys() ?? [])]) void letGo(conn, id).catch(() => {});
  holds.delete(conn);
});

export const screenCalls: Record<string, AppCall> = {
  portOpen: async (p, port: number) => {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw bad();
    await allow(p, port);
    return true;
  },
  browserPort: async (p, id: string) => {
    const job = jobOf(id);
    const port = await browserStreamPort(job.id, job.space);
    if (port) await allow(p, port);
    return port;
  },
  browserHold: async (p, id: string, on: boolean) => {
    if (on !== true) return letGo(p.conn, id);
    const job = jobOf(id);
    const mine = holds.get(p.conn) ?? new Map<string, string>();
    holds.set(p.conn, mine.set(job.id, job.space));
    return browserHold(job.id, job.space, true);
  },
  browserShare: (_p, id: string, url: string | null) => inBrowserShare(jobOf(id).space, typeof url === "string" ? url : undefined),
};
