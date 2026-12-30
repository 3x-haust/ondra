import { onEvent, ptyClose, ptyOpen, type Env } from "../lib/native";
import { uid } from "../state/store";

const ESCAPES = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]|\r/g;
export const plain = (s: string) => s.replace(ESCAPES, "");

export async function ptyRun(o: { cwd: string; command: string; args: string[]; env: Env; hear: (out: string) => void; onStop: (fn: () => void) => void }): Promise<{ code: number; out: string }> {
  const id = uid("ptyrun");
  let raw = "";
  let ended!: (code: number) => void;
  const end = new Promise<number>((f) => (ended = f));
  const offData = await onEvent<{ id: string; data: string }>("pty:data", (e) => {
    if (e.id !== id) return;
    raw = (raw + e.data).slice(-64_000);
    o.hear(plain(raw));
  });
  const offExit = await onEvent<{ id: string; code: number | null }>("pty:exit", (e) => e.id === id && ended(e.code ?? -1));
  o.onStop(() => void ptyClose(id).catch(() => {}).then(() => ended(-1)));
  try {
    await ptyOpen(id, o.cwd, o.command, o.args, o.env, 4000, 50);
    const code = await end;
    return { code, out: plain(raw) };
  } finally {
    offData();
    offExit();
  }
}
