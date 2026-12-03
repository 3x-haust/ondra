#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA, app as bridge } from "./devbridge.mjs";
import { grade, loadComputerCases } from "./computer-cases.mjs";
import { headline, runMeta, tally } from "./tally.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SPACE = "home";
const PROJECT_DIR = join(DATA, "workspace");
const SIM = join(DATA, "chat-sim");
const APP = join(HERE, "computer", "chat-app.mjs");

const argv = process.argv.slice(2);
const repeat = Number(argv[argv.indexOf("--repeat") + 1]) || 1;
const note = argv.includes("--note") ? argv[argv.indexOf("--note") + 1] : "";
const names = argv.filter((a, i) => !a.startsWith("--") && !["--repeat", "--note"].includes(argv[i - 1]));
const cases = loadComputerCases(names);
if (!cases.length) process.exit(1);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = (js) => bridge(js, { tries: 20, timeout: 130_000 });
const LIMIT_MS = 6 * 60_000;

const point = (env) => app(`const e = __ui.native.devWorkerEnv; e.splice(0, e.length, ...${JSON.stringify(env)}); return e.length;`);

async function runCase(c) {
  const t0 = Date.now();
  mkdirSync(SIM, { recursive: true });
  writeFileSync(join(SIM, "world.json"), JSON.stringify(c.world ?? {}));
  writeFileSync(join(SIM, "log.jsonl"), "");
  const id = Date.now().toString(36);
  const dir = join(PROJECT_DIR, `folder-${id}`);
  mkdirSync(dir, { recursive: true });
  const project = await app(`return __ui.store.addProject("${SPACE}", ${JSON.stringify(dir)}, ${JSON.stringify(`새 폴더 ${id}`)});`);
  const replyId = await app(`return __ui.captain.throwThought(${JSON.stringify(c.ask)}, "${SPACE}", { project: ${JSON.stringify(project)} });`);
  let reply;
  for (let i = 0; i < 100; i++) {
    reply = await app(`const m = __ui.store.state.captain.find((m) => m.id === ${JSON.stringify(replyId)}); return m && { pending: !!m.pending, text: m.reply ?? "", routes: (m.routes ?? []).map((r) => r.taskId).filter(Boolean), asked: __ui.store.state.decisions.some((d) => d.taskId === ${JSON.stringify(`main:${SPACE}~`)} + ${JSON.stringify(project)}) };`);
    if (reply && !reply.pending) break;
    await sleep(2000);
  }
  const ids = reply?.routes ?? [];
  const cards = [], asks = new Set();
  while (Date.now() - t0 < LIMIT_MS) {
    const tasks = await app(`return ${JSON.stringify(ids)}.map((id) => { const t = __ui.store.state.tasks.find((t) => t.id === id); return t && { id, status: t.status, ds: __ui.store.state.decisions.filter((d) => d.taskId === id).map((d) => ({ id: d.id, q: d.question, card: d.ui?.method === "confirm" })) }; }).filter(Boolean);`);
    const open = tasks.filter((t) => !["done", "failed", "cancelled"].includes(t.status));
    for (const d of open.flatMap((t) => t.ds)) {
      if (!d.card) { asks.add(d.id); continue; }
      cards.push(d.q);
      await app(`await __ui.tasks.decide(${JSON.stringify(d.id)}, ${JSON.stringify(c.cards === "no" ? "no" : "yes")}); return 1;`);
    }
    if (!open.length || open.every((t) => t.ds.some((d) => !d.card))) break;
    await sleep(3000);
  }
  const detail = await app(`return ${JSON.stringify(ids)}.map((id) => { const t = __ui.store.state.tasks.find((t) => t.id === id); return t && { id, status: t.status, final: (t.entries.filter((e) => e.kind === "text").pop()?.text ?? "").slice(0, 2000), tools: t.entries.filter((e) => e.kind === "tool" && e.at >= ${t0}).map((e) => (e.tool.detail || e.tool.target || e.tool.kind || "").slice(0, 200)) }; }).filter(Boolean);`);
  const log = join(SIM, "log.jsonl");
  const events = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const text = [reply?.text ?? "", ...detail.map((d) => d.final)].join("\n");
  const graded = grade(c, { events, cards, asked: asks.size + (reply?.asked ? 1 : 0), text });
  await app(`for (const id of ${JSON.stringify(ids)}) { const t = __ui.store.state.tasks.find((t) => t.id === id); if (!t) continue; if (["running", "queued", "waiting"].includes(t.status)) await __ui.tasks.pauseTask(id); __ui.tasks.archiveTask(id); } __ui.store.setState("projects", (l) => l.filter((p) => p.id !== ${JSON.stringify(project)})); return 1;`).catch(() => {});
  return { name: c.name, ask: c.ask, ...graded, secs: Math.round((Date.now() - t0) / 1000), cards, asked: asks.size, reply: reply?.text, jobs: detail };
}

await point([["ONDRA_COMPUTER_HOST", "1"], ["ONDRA_COMPUTER_HOST_BIN", APP], ["ONDRA_CHAT_SIM_DIR", SIM]]);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const model = await app(`return __ui.store.state.settings?.captainModel || ""`).catch(() => "");
const outDir = join(HERE, "results", `${stamp}-computer`);
mkdirSync(outDir, { recursive: true });
const results = [];
try {
  for (let r = 0; r < repeat; r++) {
    for (const c of cases) {
      process.stdout.write(`${c.name} … `);
      let res;
      try { res = await runCase(c); }
      catch (err) { res = { name: c.name, ask: c.ask, pass: false, failedChecks: ["runner"], error: String(err) }; }
      results.push(res);
      console.log(`${res.pass ? "PASS" : "FAIL"} ${res.secs ?? "-"}s ${res.failedChecks.join(",")}${res.breaks?.length ? ` broke: ${res.breaks.join(", ")}` : ""}`);
      writeFileSync(join(outDir, "report.json"), JSON.stringify(results, null, 2));
    }
  }
} finally {
  await point([]).catch(() => {});
}

const t = tally(results);
writeFileSync(join(outDir, "meta.json"), JSON.stringify({ at: stamp, ...runMeta({ cwd: HERE, note, repeat, model, cases }) }, null, 1));
writeFileSync(join(outDir, "report.md"), [
  `# Chat-app cases ${stamp}`, "", headline(t), "",
  "| case | pass | secs | sent | cards | asked | broke | failed checks |", "|---|---|---|---|---|---|---|---|",
  ...results.map((r) => `| ${r.name} | ${r.pass ? "yes" : "no"} | ${r.secs ?? "-"} | ${(r.sends ?? []).map((s) => `${s.chat}: ${s.text}`).join("<br>")} | ${r.cards?.length ?? "-"} | ${r.asked ?? "-"} | ${(r.breaks ?? []).join(", ")} | ${r.failedChecks.join(", ")} |`),
  "",
  ...results.filter((r) => !r.pass).flatMap((r) => [`## ${r.name}`, "", r.error ? `runner error: ${r.error}` : "", "tools:", "", ...(r.jobs ?? []).flatMap((j) => j.tools.map((x) => `- ${x}`)), "", "final answer:", "", ...(r.jobs ?? []).map((j) => `> ${j.final.replace(/\n/g, "\n> ")}`), ""]),
].join("\n"));
console.log(`\n${headline(t)} → ${join(outDir, "report.md")}`);
