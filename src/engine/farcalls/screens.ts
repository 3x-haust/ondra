import { remoteCmd } from "../../lib/native";
import type { AppCall, AppPeer } from "../farApp";

const bad = () => new Error("bad request");
const allow = (p: AppPeer, port: number) => remoteCmd({ cmd: "allow", conn: p.conn, port });

export const screenCalls: Record<string, AppCall> = {
  portOpen: async (p, port: number) => {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw bad();
    await allow(p, port);
    return true;
  },
};
