import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DATA = process.env.ONDRA_DATA_DIR || join(homedir(), "Library/Application Support/dev.3xhaust.ondra");
const token = () => readFileSync(join(DATA, "devbridge.token"), "utf8").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = Number(process.env.ONDRA_DEVBRIDGE_PORT) || 17321;

export async function app(js, { tries = 10, timeout = 600_000 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/eval`, { method: "POST", headers: { "x-token": token() }, body: js, signal: AbortSignal.timeout(timeout) });
      const t = await r.text();
      if (t.trim() && t.trim() !== '"unauthorized"') {
        const v = JSON.parse(t);
        if (typeof v === "string" && v.startsWith("ERR")) throw new Error(v);
        return v;
      }
    } catch (e) {
      if (String(e).includes("ERR")) throw e;
    }
    await sleep(3000);
  }
  throw new Error("dev bridge not answering: is `pnpm tauri dev` running?");
}
