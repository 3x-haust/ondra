import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CONFIRM_MS = 10 * 60_000;
const TITLES: Record<string, string> = { send: "보낼까요?", post: "올릴까요?", pay: "결제할까요?" };

export const sessionFile = (session: string) => session.replace(/[^\p{L}\p{N}_.-]/gu, "_") || "default";

type Ui = { confirm: (title: string, message: string, options: { timeout: number }) => Promise<boolean> };
type Ctx = { hasUI?: boolean; ui?: Ui };

export function answerFor(full: boolean, ctx: Ctx | undefined): "yes" | "ask" | "none" {
  if (full) return "yes";
  return ctx?.hasUI && ctx.ui ? "ask" : "none";
}

export default function (pi: any) {
  const dir = process.env.ONDRA_BROWSER_APPROVE_DIR;
  const session = process.env.ONDRA_BROWSER_SESSION;
  if (!dir || !session) return;
  const base = join(dir, sessionFile(session));
  let ctx: Ctx | undefined;
  let busy = "";
  const keep = (_e: unknown, c?: Ctx) => { if (c) ctx = c; };
  pi.on("session_start", keep);
  pi.on("tool_call", keep);
  pi.on("before_agent_start", keep);

  const check = async () => {
    const ask = `${base}.ask`;
    if (!existsSync(ask)) return;
    let req: { id?: string; kind?: string; summary?: string };
    try { req = JSON.parse(readFileSync(ask, "utf8")); } catch { return; }
    if (!req.id || busy === req.id) return;
    busy = req.id;
    const answer = `${base}.${req.id}`;
    try {
      writeFileSync(`${answer}.seen`, "");
      const how = answerFor(process.env.ONDRA_PERMISSION === "full", ctx);
      if (how !== "ask") return writeFileSync(answer, how);
      const t0 = Date.now();
      const ok = await ctx!.ui!.confirm(TITLES[req.kind ?? ""] ?? "보내거나 결제할까요?", req.summary ?? "", { timeout: CONFIRM_MS });
      writeFileSync(answer, ok ? "yes" : Date.now() - t0 >= CONFIRM_MS ? "timeout" : "no");
    } catch {
      try { writeFileSync(answer, "none"); } catch {}
    }
  };
  const timer = setInterval(() => void check(), 300);
  timer.unref?.();
  pi.on("session_shutdown", () => {
    clearInterval(timer);
    rmSync(`${base}.ask`, { force: true });
  });
}
