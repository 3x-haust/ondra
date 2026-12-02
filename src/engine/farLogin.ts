// Signing in to a model service on this device from a connected device's Settings (views/Login.tsx
// farLogin there): this device's engine signs in for one of its accounts; what it says is kept until
// that device reads it, and what it asks is answered from there. Ends when that device closes it or
// leaves it alone for a while.
import { uid } from "../state/store";

interface Session {
  d: import("../views/Login").LoginDriver;
  events: unknown[];
  done?: boolean;
  error?: string;
  seen: number;
}
const sessions = new Map<string, Session>();
const IDLE = 20 * 60_000;

const bad = () => new Error("bad request");
function need(ok: unknown): asserts ok {
  if (!ok) throw bad();
}

function sweep() {
  for (const [sid, s] of sessions) if (Date.now() - s.seen > IDLE) (s.d.close(), sessions.delete(sid));
}

export async function farLoginOp(v: unknown): Promise<unknown> {
  sweep();
  const o = (v ?? {}) as Record<string, unknown>;
  if (o.op === "open") {
    // an account here, or one being added (it exists once signed in): an id as this app makes them
    need(typeof o.account === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(o.account));
    need(sessions.size < 8);
    const { localLogin } = await import("../views/Login");
    const sid = uid("login");
    const s: Session = { d: localLogin(o.account), events: [], seen: Date.now() };
    sessions.set(sid, s);
    await s.d.start((ev) => s.events.length < 500 && s.events.push(ev));
    return { sid };
  }
  const s = typeof o.sid === "string" ? sessions.get(o.sid) : undefined;
  if (o.op === "poll" && !s) return { events: [], gone: true };
  need(s);
  s.seen = Date.now();
  switch (o.op) {
    case "providers":
      return s.d.providers();
    case "login": {
      need(typeof o.provider === "string" && (o.authType === "oauth" || o.authType === "api_key"));
      s.done = false;
      s.error = undefined;
      void s.d.login({ id: o.provider, authType: o.authType } as never).then(
        () => (s.done = true),
        (e) => (s.error = e instanceof Error ? e.message : String(e)),
      );
      return;
    }
    case "poll": {
      const r = { events: s.events.splice(0), done: s.done, error: s.error };
      s.done = undefined;
      s.error = undefined;
      return r;
    }
    case "reply":
      need(typeof o.id === "string" && typeof o.value === "string" && o.value.length <= 10_000);
      return s.d.reply(o.id, o.value);
    case "cancel":
      return s.d.cancel();
    case "close":
      s.d.close();
      sessions.delete(o.sid as string);
      return;
  }
  throw bad();
}
