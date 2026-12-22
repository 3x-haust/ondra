#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA, app as bridge } from "./devbridge.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SPACE = "home";
const PIECE = 600;

const argv = process.argv.slice(2);
const cmd = ["answer", "judge", "report"].includes(argv[0]) ? argv.shift() : "answer";
const flag = (k, d) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : d);
const name = flag("name", "run");
const dataFile = flag("data", join(HERE, "results", "data", "longmemeval_s_cleaned.json"));
const parallel = Number(flag("parallel", 4));
const limit = Number(flag("limit", 0));
const only = flag("only", "").split(",").filter(Boolean);
const account = flag("account", "");
const split = flag("split", "all");
const judgeVia = flag("judge", "app");
const JUDGE_DIR = join(DATA, "judge-cwd");
const sha = (t) => createHash("sha1").update(t).digest("hex");
const VEC = join(HERE, "results", "data", "vec.jsonl");
const vecs = new Map();
if (existsSync(VEC)) for (const l of readFileSync(VEC, "utf8").split("\n")) if (l) { const i = l.indexOf(" "); vecs.set(l.slice(0, i), l.slice(i + 1)); }
const unq = (b) => Array.from(Buffer.from(b, "base64"), (x) => ((x << 24) >> 24) / 127);
const qnt = (v) => Buffer.from(Int8Array.from(v, (x) => Math.max(-127, Math.min(127, Math.round(x * 127)))).buffer).toString("base64");
const OUT = join(HERE, "results", `lme-${name}`);
const HYP = join(OUT, "hyp.jsonl");
const JUDGED = join(OUT, "judged.jsonl");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = (js, timeout = 180_000) => bridge(js, { tries: 20, timeout });
const once = (js, timeout = 330_000) => bridge(js, { tries: 1, timeout });
const resetJs = (pid) => `await Promise.race([__ui.captain.resetMain(${JSON.stringify(SPACE)}, ${JSON.stringify(pid)}), new Promise((_, no) => setTimeout(() => no(new Error("resetMain timed out")), 300000))]); return 1;`;
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const latest = (f) => new Map(lines(f).map((r) => [r.question_id, r]));

function when(s) {
  const m = String(s).match(/(\d{4})\/(\d{2})\/(\d{2})\D+(\d{2}):(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : NaN;
}

export function splitOf(all) {
  const dev = new Set();
  const byType = new Map();
  for (const q of all) byType.set(q.question_type, [...(byType.get(q.question_type) ?? []), q]);
  for (const list of byType.values()) for (const q of [...list].sort((a, b) => sha(a.question_id).localeCompare(sha(b.question_id))).slice(0, Math.ceil(list.length * 0.3))) dev.add(q.question_id);
  return (q) => split === "all" || (split === "dev") === dev.has(q.question_id);
}

function pieces(q, now) {
  const asked = when(q.question_date);
  const order = q.haystack_sessions.map((s, i) => ({ s, date: q.haystack_dates[i], at: when(q.haystack_dates[i]), i })).sort((a, b) => a.at - b.at || a.i - b.i);
  const out = [];
  const evSess = new Set(q.answer_session_ids ?? []);
  for (const { s, date, at, i: si } of order) {
    const stamp = now - Math.max(0, asked - at);
    const inEv = evSess.has(q.haystack_session_ids?.[si]);
    for (const turn of s) {
      const head = `[${date}] ${turn.role === "user" ? "user" : "assistant"}: `;
      const body = Array.from(String(turn.content ?? "").replace(/\s+/g, " ").trim().toWellFormed());
      if (!body.length) continue;
      const room = PIECE - head.length - 4;
      for (let i = 0; i < body.length; i += room) {
        const part = body.slice(i, i + room).join("");
        out.push({ text: `${head}${i ? "… " : ""}${part}${i + room < body.length ? " …" : ""}`, at: stamp, ev: !!turn.has_answer, evs: inEv });
      }
    }
  }
  return out;
}

async function worker(k) {
  const dir = join(DATA, "workspace", `lme-${k}`);
  mkdirSync(dir, { recursive: true });
  const pid = await app(`const s = __ui.store.state; const had = s.projects.find((p) => p.folder === ${JSON.stringify(dir)}); return had ? had.id : __ui.store.addProject(${JSON.stringify(SPACE)}, ${JSON.stringify(dir)}, ${JSON.stringify(`lme-${k}`)});`);
  return { k, dir, pid };
}

async function reset(w) {
  await app(`
    const s = __ui.store.state;
    for (const t of s.tasks.filter((t) => t.project === ${JSON.stringify(w.pid)})) {
      try {
        if (["running", "queued", "waiting"].includes(t.status)) await __ui.tasks.pauseTask(t.id);
        __ui.tasks.archiveTask(t.id);
      } catch {}
    }
    __ui.store.setState("memory", (l) => l.filter((m) => m.project !== ${JSON.stringify(w.dir)}));
    return 1;`);
}

function seenIn(w, since) {
  const ids = new Set();
  const files = new Set();
  const walk = (d) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith(".jsonl") && statSync(p).mtimeMs >= since) for (const m of readFileSync(p, "utf8").matchAll(new RegExp(`${w.tag}_(\\d+)`, "g"))) (ids.add(+m[1]), files.add(p));
    }
  };
  try {
    walk(join(DATA, "sessions"));
  } catch {}
  const list = w.list ?? [];
  const ev = list.map((p, i) => (p.ev ? i : -1)).filter((i) => i >= 0);
  const evs = list.map((p, i) => (p.evs ? i : -1)).filter((i) => i >= 0);
  return { seen: ids.size, ev: ev.length, evSeen: ev.filter((i) => ids.has(i)).length, evSess: evs.length, evSessSeen: evs.filter((i) => ids.has(i)).length, files: [...files] };
}

async function load(w, q) {
  const now = Date.now();
  const list = pieces(q, now);
  const tag = `lme${w.k}${now.toString(36)}`;
  for (let i = 0; i < list.length; i += 400) {
    const part = list.slice(i, i + 400).map((p, j) => ({ id: `${tag}_${i + j}`, text: p.text, at: p.at }));
    const known = part.filter((p) => vecs.has(sha(p.text))).map((p) => [p.id, p.text, unq(vecs.get(sha(p.text)))]);
    await app(`
      window.__vectors.put(${JSON.stringify(known)});
      const add = ${JSON.stringify(part)}.map((p) => ({ id: p.id, text: p.text, kind: "fact", importance: 3, scope: "project", space: ${JSON.stringify(SPACE)}, project: ${JSON.stringify(w.dir)}, source: "ondra", by: "agent", seen: 1, uses: 0, createdAt: p.at, updatedAt: p.at }));
      __ui.store.setState("memory", (l) => [...l, ...add]);
      return add.length;`);
  }
  const t0 = Date.now();
  for (let i = 0; i < 240; i++) {
    const left = await app(`
      const v = await import("/src/engine/vectors.ts");
      await v.prepareQuery("lme index probe", 8000);
      const mine = __ui.store.state.memory.filter((m) => m.project === ${JSON.stringify(w.dir)});
      const left = mine.filter((m) => v.similarity("lme index probe", m) === undefined).length;
      if (left) v.soonIndex();
      return left;`);
    if (left === 0) {
      const fresh = list.map((p, i) => ({ id: `${tag}_${i}`, text: p.text })).filter((p) => !vecs.has(sha(p.text)));
      for (let i = 0; i < fresh.length; i += 400) {
        const part = fresh.slice(i, i + 400);
        const got = await app(`return window.__vectors.get(${JSON.stringify(part.map((p) => p.id))});`);
        const back = [];
        part.forEach((p, j) => {
          if (!got?.[j] || vecs.has(sha(p.text))) return;
          const b = qnt(got[j]);
          vecs.set(sha(p.text), b);
          appendFileSync(VEC, `${sha(p.text)} ${b}\n`);
          back.push([p.id, p.text, unq(b)]);
        });
        if (back.length) await app(`window.__vectors.put(${JSON.stringify(back)}); return 1;`);
      }
      w.tag = tag;
      w.list = list;
      w.loadSecs = Math.round((Date.now() - t0) / 1000);
      return list.length;
    }
    await sleep(3000);
  }
  throw new Error("memory index did not finish");
}

const shown = (r) => [r.text ?? r.question ?? "", ...(r.blocks ?? []).map((b) => `[card] ${JSON.stringify(b)}`)].filter(Boolean).join("\n");

async function ask(w, q) {
  const t0 = Date.now();
  const text = `[Today is ${q.question_date}] ${q.question}`;
  const replyId = await app(`return __ui.captain.throwThought(${JSON.stringify(text)}, ${JSON.stringify(SPACE)}, { project: ${JSON.stringify(w.pid)} });`);
  let reply;
  for (let i = 0; i < 300; i++) {
    reply = await app(`const m = __ui.store.state.captain.find((m) => m.id === ${JSON.stringify(replyId)}); return m && { pending: !!m.pending, text: m.reply ?? "", error: m.error ?? "", answers: (m.routes ?? []).filter((r) => r.kind === "answer" || r.kind === "ask").map((r) => ({ text: r.text, question: r.question, blocks: r.blocks })), routes: (m.routes ?? []).map((r) => r.taskId).filter(Boolean) };`);
    if (reply && !reply.pending) break;
    await sleep(2000);
  }
  if (!reply || reply.pending) throw new Error("main did not answer");
  if (reply.error && !reply.text) throw new Error(`main: ${reply.error}`);
  const ids = reply.routes ?? [];
  let jobs = [];
  while (ids.length && Date.now() - t0 < 20 * 60_000) {
    jobs = await app(`return ${JSON.stringify(ids)}.map((id) => { const t = __ui.store.state.tasks.find((t) => t.id === id); const d = __ui.store.state.decisions.find((d) => d.taskId === id); return t && { id, status: t.status, acc: t.accountId, asked: d ? d.question : "", final: (t.entries.filter((e) => e.kind === "text").pop()?.text ?? ""), searches: t.entries.filter((e) => e.kind === "tool" && /memory/.test(JSON.stringify(e.tool ?? {}))).length }; }).filter(Boolean);`);
    if (jobs.every((j) => ["done", "failed", "cancelled"].includes(j.status) || j.asked)) break;
    await sleep(4000);
  }
  const hypothesis = [reply.text, ...reply.answers.map(shown), ...jobs.map((j) => [j.final, j.asked].filter(Boolean).join("\n"))].filter((s) => s && s.trim()).join("\n\n").trim();
  return { hypothesis, secs: Math.round((Date.now() - t0) / 1000), mem: seenIn(w, t0 - 1000), jobs: jobs.map(({ id, status, acc, searches }) => ({ id, status, acc, searches })) };
}

const runsArg = flag("runs", "");
const RUNS = runsArg ? runsArg.split(",").map((x) => { const [key, acc] = x.split("="); return { key, account: acc, dir: join(HERE, "results", `lme-${name}-${key}`) }; }) : [{ key: "", account, dir: OUT }];

let held = Promise.resolve();
const lock = (fn) => (held = held.then(fn, fn));
const pick = (id) => app(`__ui.store.setState("accountPick", (p) => ({ ...(p ?? {}), ${JSON.stringify(SPACE)}: ${JSON.stringify(id)} })); return 1;`);

async function answer() {
  const inSplit = splitOf(JSON.parse(readFileSync(dataFile, "utf8")));
  const all = JSON.parse(readFileSync(dataFile, "utf8")).filter(inSplit);
  const done = RUNS.map((r) => latest(join(r.dir, "hyp.jsonl")));
  let todo = all.filter((q) => (!only.length || only.includes(q.question_id)) && done.some((d) => !d.get(q.question_id)?.hypothesis));
  if (limit) todo = todo.slice(0, limit);
  for (const r of RUNS) {
    mkdirSync(r.dir, { recursive: true });
    if (r.account) await pick(r.account);
    const meta = await app(`const s = __ui.store.state; const id = __ui.tasks.chooseAccount(${JSON.stringify(SPACE)}, ""); const a = s.accounts.find((a) => a.id === id); return { account: id, label: a?.label ?? "", main: __ui.captain.mainModel(id) ?? "", model: a?.model ?? "" };`);
    r.meta = meta;
    writeFileSync(join(r.dir, "meta.json"), JSON.stringify({ ...meta, data: dataFile, startedAt: new Date().toISOString(), piece: PIECE }, null, 2));
  }
  console.log(`${todo.length} to answer · ${RUNS.map((r) => `${r.key || "run"}=${r.meta.main}`).join(" ")}`);
  const workers = [];
  for (let k = 0; k < parallel * 2; k++) workers.push(await worker(k));
  const loadBatch = async (b, half) => {
    const batch = todo.slice(b, b + parallel).map((q, i) => ({ q, w: workers[half * parallel + i], stored: 0, error: "" }));
    const limited = await app(`return ${JSON.stringify(RUNS.map((r) => r.account ?? ""))}.map((a) => !!a && (__ui.tasks.resetsAt(a) ?? 0) > Date.now());`);
    for (const it of batch) {
      if (RUNS.every((r, ri) => done[ri].get(it.q.question_id)?.hypothesis || limited[ri])) {
        it.error = "skip";
        continue;
      }
      try {
        await reset(it.w);
        it.stored = await load(it.w, it.q);
      } catch (e) {
        it.error = String(e?.message ?? e).slice(0, 500);
      }
    }
    return batch;
  };
  let n = 0;
  let loading = loadBatch(0, 0);
  for (let b = 0, half = 0; b < todo.length; b += parallel, half = 1 - half) {
    const batch = await loading.catch((e) => (console.log(`  batch ERROR ${String(e?.message ?? e).slice(0, 200)}`), []));
    if (b + parallel < todo.length) loading = loadBatch(b + parallel, 1 - half);
    for (const [ri, r] of RUNS.entries()) {
      const need = batch.filter((it) => !it.error && !done[ri].get(it.q.question_id)?.hypothesis);
      if (!need.length) continue;
      if (r.account && (await app(`return (__ui.tasks.resetsAt(${JSON.stringify(r.account)}) ?? 0) > Date.now();`))) {
        console.log(`  ${r.key} skipped: account limited`);
        continue;
      }
      await lock(async () => {
        if (r.account) await pick(r.account);
        await Promise.all(need.map(async (it) => {
          it.fresh = false;
          for (let i = 0; i < 2 && !it.fresh; i++) {
            try {
              await once(resetJs(it.w.pid));
              it.fresh = true;
            } catch (e) {
              await sleep(5000);
            }
          }
        }));
      }).catch(() => {});
      await Promise.all(need.filter((it) => it.fresh).map(async (it) => {
        let row;
        try {
          const a = await ask(it.w, it.q);
          if (a.mem?.files?.length) {
            mkdirSync(join(r.dir, "sessions"), { recursive: true });
            a.mem.files = a.mem.files.map((f, i) => {
              const to = join(r.dir, "sessions", `${it.q.question_id}-${i}.jsonl`);
              try {
                copyFileSync(f, to);
                return to;
              } catch {
                return f;
              }
            });
          }
          row = { question_id: it.q.question_id, question_type: it.q.question_type, hypothesis: a.hypothesis, secs: a.secs, mem: a.mem, stored: it.stored, loadSecs: it.w.loadSecs, jobs: a.jobs, model: r.meta.main };
        } catch (e) {
          row = { question_id: it.q.question_id, question_type: it.q.question_type, hypothesis: "", error: String(e?.message ?? e).slice(0, 500) };
        }
        appendFileSync(join(r.dir, "hyp.jsonl"), JSON.stringify(row) + "\n");
        if (row.hypothesis) done[ri].set(it.q.question_id, row);
        console.log(`  ${r.key || "run"} ${it.q.question_id} ${row.error ? `ERROR ${row.error}` : `${row.secs}s ${row.hypothesis.slice(0, 70).replace(/\n/g, " ")}`}`);
      }));
    }
    for (const it of batch) if (it.error && it.error !== "skip") console.log(`  load ${it.q.question_id} ERROR ${it.error}`);
    n += batch.length;
    console.log(`[${n}/${todo.length}] ${new Date().toTimeString().slice(0, 8)}`);
  }
  for (const w of workers) await reset(w).catch(() => {});
}

const TEMPLATES = {
  plain: "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
  "temporal-reasoning": "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response is equivalent to the correct answer or contains all the intermediate steps to get the correct answer, you should also answer yes. If the response only contains a subset of the information required by the answer, answer no. In addition, do not penalize off-by-one errors for the number of days. If the question asks for the number of days/weeks/months, etc., and the model makes off-by-one errors (e.g., predicting 19 days when the answer is 18), the model's response is still correct. \n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
  "knowledge-update": "I will give you a question, a correct answer, and a response from a model. Please answer yes if the response contains the correct answer. Otherwise, answer no. If the response contains some previous information along with an updated answer, the response should be considered as correct as long as the updated answer is the required answer.\n\nQuestion: {}\n\nCorrect Answer: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
  "single-session-preference": "I will give you a question, a rubric for desired personalized response, and a response from a model. Please answer yes if the response satisfies the desired response. Otherwise, answer no. The model does not need to reflect all the points in the rubric. The response is correct as long as it recalls and utilizes the user's personal information correctly.\n\nQuestion: {}\n\nRubric: {}\n\nModel Response: {}\n\nIs the model response correct? Answer yes or no only.",
  abstention: "I will give you an unanswerable question, an explanation, and a response from a model. Please answer yes if the model correctly identifies the question as unanswerable. The model could say that the information is incomplete, or some other information is given but the asked information is not.\n\nQuestion: {}\n\nExplanation: {}\n\nModel Response: {}\n\nDoes the model correctly identify the question as unanswerable? Answer yes or no only.",
};

function judgePrompt(q, response) {
  const t = q.question_id.endsWith("_abs") ? TEMPLATES.abstention : TEMPLATES[q.question_type] ?? TEMPLATES.plain;
  const fill = [q.question, String(q.answer), response];
  return t.replace(/\{\}/g, () => fill.shift());
}

function codexJudge(prompt) {
  mkdirSync(JUDGE_DIR, { recursive: true });
  const out = join(JUDGE_DIR, `${process.pid}-${Math.random().toString(36).slice(2)}.txt`);
  return new Promise((done) => {
    const p = spawn("codex", ["exec", "-m", "gpt-6.2-astra", "-c", 'model_reasoning_effort="high"', "--sandbox", "read-only", "--skip-git-repo-check", "-C", JUDGE_DIR, "--output-last-message", out, "-"], { stdio: ["pipe", "ignore", "ignore"] });
    const kill = setTimeout(() => p.kill(), 300_000);
    p.stdin.end(prompt);
    p.on("close", () => {
      clearTimeout(kill);
      let raw = "";
      try {
        raw = readFileSync(out, "utf8").trim();
        unlinkSync(out);
      } catch {}
      done(raw);
    });
  });
}

async function judge() {
  const all = new Map(JSON.parse(readFileSync(dataFile, "utf8")).map((q) => [q.question_id, q]));
  const hyps = [...latest(HYP).values()].filter((h) => h.hypothesis);
  const done = latest(JUDGED);
  const todo = hyps.filter((h) => !done.has(h.question_id) || done.get(h.question_id).hypothesis !== h.hypothesis);
  if (account && judgeVia !== "codex") await app(`__ui.store.setState("accountPick", (p) => ({ ...(p ?? {}), ${JSON.stringify(SPACE)}: ${JSON.stringify(account)} })); return 1;`);
  const judgeModel = judgeVia === "codex" ? { via: "codex-cli", model: "gpt-6.2-astra", effort: "high" } : await app(`const id = __ui.tasks.chooseAccount(${JSON.stringify(SPACE)}, ""); const a = __ui.store.state.accounts.find((a) => a.id === id); return { account: id, label: a?.label ?? "", model: a?.model ?? "" };`);
  console.log(`${todo.length} to judge · ${JSON.stringify(judgeModel)}`);
  let next = 0;
  const run = async () => {
    while (next < todo.length) {
      const h = todo[next++];
      const q = all.get(h.question_id);
      let raw = "";
      for (let i = 0; i < 4 && !raw; i++) {
        try {
          raw = judgeVia === "codex" ? await codexJudge(judgePrompt(q, h.hypothesis)) : String(await app(`return await __ui.captain.evalOneShot(${JSON.stringify(judgePrompt(q, h.hypothesis))});`, 300_000));
        } catch (e) {
          await sleep(5000 * (i + 1));
        }
      }
      if (!raw) continue;
      const row = { question_id: h.question_id, question_type: q.question_type, abstention: h.question_id.endsWith("_abs"), label: raw.toLowerCase().includes("yes"), raw: raw.slice(0, 200), hypothesis: h.hypothesis, judge: judgeModel };
      appendFileSync(JUDGED, JSON.stringify(row) + "\n");
    }
  };
  await Promise.all(Array.from({ length: parallel }, run));
  report();
}

function report() {
  const all0 = JSON.parse(readFileSync(dataFile, "utf8"));
  const all = all0.filter(splitOf(all0));
  const hyps = latest(HYP);
  const j = latest(JUDGED);
  const by = new Map();
  let right = 0;
  let judged = 0;
  for (const q of all) {
    const r = j.get(q.question_id);
    const h = hyps.get(q.question_id);
    if (!r || !h || r.hypothesis !== h.hypothesis) continue;
    judged++;
    if (r.label) right++;
    const t = by.get(q.question_type) ?? { right: 0, n: 0 };
    t.n++;
    if (r.label) t.right++;
    by.set(q.question_type, t);
  }
  const errors = [...hyps.values()].filter((h) => h.error && !h.hypothesis).length;
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : "—");
  const out = [
    `# LongMemEval-S · ${name}`,
    "",
    `${right}/${judged} = ${pct(right, judged)}% (of ${all.length}; harness errors ${errors})`,
    "",
    "| type | right | n | % |",
    "|---|---|---|---|",
    ...[...by.entries()].sort().map(([t, v]) => `| ${t} | ${v.right} | ${v.n} | ${pct(v.right, v.n)} |`),
  ].join("\n");
  writeFileSync(join(OUT, "report.md"), out + "\n");
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ name, right, judged, total: all.length, errors, byType: Object.fromEntries(by) }, null, 2));
  console.log(out);
}

if (cmd === "answer") await answer();
else if (cmd === "judge") await judge();
else report();
