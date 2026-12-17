import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { extname } from "node:path";

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith(".") && !extname(name) ? name + ".ts" : name, context);
  },
});
const { ComputerHostHelper, ComputerHostSession } = await import("../../extensions/lib/computer-host.ts");
const { meterFromGoal } = await import("../../extensions/lib/computer-live.ts");
const { LocalVision, visionRoot } = await import("../../extensions/lib/computer-live-local.ts");
const cases = JSON.parse(readFileSync(0, "utf8"));
assert(process.argv[2] && process.argv[2].endsWith("/vision"));
const { LiveRules } = await import("../../extensions/lib/computer-live-rules.ts");
const rules = process.argv[3] === "rules";
const root = rules ? undefined : visionRoot();
assert(rules || root, "Prepare the development component first");
const model = rules ? new LiveRules() : new LocalVision(root);
const helper = new ComputerHostHelper(process.argv[2]);
const session = new ComputerHostSession(helper);
const rows = [];
const stats = xs => {
  const sorted = xs.toSorted((a, b) => a - b);
  const percentile = p => sorted[Math.ceil(p * sorted.length) - 1] ?? null;
  return { count: xs.length, p50: percentile(.5), p95: percentile(.95), max: sorted.at(-1) ?? null };
};
const codes = { single: "steady", sequence: "next", burst: "interrupt", paired: "paired" };

async function series(test) {
  const { options, matrix } = test;
  const started = performance.now();
  const history = [];
  let count = 0;
  for (let block = 0; block < 192; block++) {
    const run = await session.live(options, undefined, model);
    const metrics = await helper.request("metrics");
    const events = metrics.events.slice(count);
    assert.deepEqual(events.map(e => e.choice), run.actions);
    assert.deepEqual(events.map(e => e.ms), run.dispatchMs ?? []);
    assert.equal(metrics.valid, count + events.length);
    count = metrics.valid;
    history.push(...events);
    const elapsedMs = Math.round(performance.now() - started);
    console.log(JSON.stringify({ block, seed: matrix.seed, count, largest: metrics.largest, merges: metrics.merges,
      ...run, totalMs: elapsedMs, peaks: events.map(e => e.peak) }));
    if (metrics.largest >= 2048 || run.reason !== "limit reached" || block === 191) {
      const first = history.findIndex(e => e.peak >= 2048);
      console.log(JSON.stringify({ series: matrix.seed, largest: metrics.largest, firstReached: first < 0 ? null : first + 1,
        count, merges: metrics.merges, elapsedMs, blocks: block + 1, dispatch: stats(history.map(e => e.ms)), reason: run.reason }));
      break;
    }
  }
}

helper.start();
try {
  const t0 = performance.now();
  if (!rules) await model.warm();
  const coldMs = Math.round(performance.now() - t0);
  console.log(JSON.stringify({ coldMs }));
  const sample = rules ? cases.find(c => c.options.motion) : cases.at(-2);
  await helper.request("stage", {
    region: sample.options.region, buttons: sample.options.buttons ?? [], pictures: [sample.pictures[0], sample.pictures[0], sample.pictures[1]],
    raw: true, burst: false, sequence: false, validate: true,
  });
  const cancel = new AbortController();
  const pending = helper.request("observe", { pid: -42 }, cancel.signal);
  cancel.abort();
  await assert.rejects(pending, /Aborted/);
  await helper.request("end-feed");
  await session.start("InMemory", undefined, true);
  for (const [i, c] of cases.entries()) {
    const { group, options, mode, pictures, fps, truth, matrix } = c;
    const formats = options.goal && process.argv[3] === "compare" ? [!!(i % 2), !(i % 2)] : [false];
    for (const raw of formats) {
      await helper.request("stage", {
        region: options.region, buttons: options.buttons ?? [], pictures, matrix,
        raw, fps, burst: ["burst", "paired", "track"].includes(mode), sequence: mode === "sequence",
      });
      if (c.series) {
        await series(c);
        continue;
      }
      const begin = performance.now();
      let result;
      try {
        result = await session.live(options, undefined, rules || options.engine ? model : undefined);
      } catch (error) {
        if (error.code !== "NO_CUE" || !(options.cues || options.meter || options.row || meterFromGoal(options))) throw error;
        result = { reason: "cue absent", actions: [] };
      }
      const elapsed = Math.round(performance.now() - begin);
      const metrics = await helper.request("metrics");
      const { events, ...counts } = metrics;
      assert.deepEqual(events.map(e => e.choice), result.actions);
      assert.deepEqual(events.map(e => e.ms), result.dispatchMs ?? []);
      const expected = mode === "track" ? events.map(e => truth[e.index]) : c.expected;
      if (matrix) assert.equal(metrics.valid, events.length);
      const correct = matrix ? Math.min(events.length, c.count) : events.filter((e, j) => e.choice === expected[j] && (mode !== "burst" || e.index === pictures.length - 1)).length;
      const wrong = events.length - correct;
      const missing = (matrix ? c.count : mode === "track" ? options.limit : expected.length) - events.length;
      const row = {
        group, format: matrix ? "tiles" : options.motion ? "motion" : options.cues || options.meter || options.row || result.rule === "thresholds" ? "ocr" : raw ? "raw" : "png", test: codes[mode] ?? group, expected, correct, wrong, missing, elapsed,
        digest: c.digest, ...counts, ...result,
      };
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
  for (const format of new Set(rows.map(row => row.format))) {
    const set = rows.filter(r => r.format === format);
    for (const group of [...new Set(set.map(r => ["steady", "paired"].includes(r.test) ? r.group : r.test)), "steady"]) {
      const subset = set.filter(r => r.test === group || (["steady", "paired"].includes(r.test) && r.group === group));
      if (!subset.length) continue;
      const sum = field => subset.reduce((n, r) => n + r[field], 0);
      console.log(JSON.stringify({
        summary: group, format, total: subset.length, correct: sum("correct"), wrong: sum("wrong"), missing: sum("missing"),
        bytes: sum("bytes"), received: sum("received"), samples: sum("samples"),
        dispatch: stats(subset.flatMap(r => r.dispatchMs ?? [])), model: stats(subset.flatMap(r => r.inferenceMs ?? [])),
        task: stats(subset.map(r => r.elapsed)),
      }));
    }
  }
  assert(rows.filter(r => r.digest).every(r => r.correct === 1 && r.missing === 0), "fixed menu choice incomplete");
  assert(rows.filter(r => r.format === "tiles").every(r => r.missing === 0), "matrix response incomplete");
  assert(rows.every(r => r.wrong === 0), "wrong or unexpected input, inspect the affected scene");
  assert(rows.filter(r => r.test === "next").every(r => !r.missing && r.correct === r.expected.length), "sequence incomplete");
  for (const row of rows.filter(r => r.test.startsWith("track-"))) {
    assert.equal(row.missing, 0, "paused while tracking motion");
  }
  const interrupted = rows.filter(r => r.test === "interrupt");
  if (rules) assert(rows.filter(r => r.format === "motion").every(r => r.missing === 0), "motion response incomplete");
  if (!rules) assert(interrupted.length > 0 && interrupted.every(r => r.correct === 1 && !r.wrong && r.discarded >= 1), "stale picture");
} finally {
  if (!rules) model.stop();
  await session.stop();
  helper.stop();
}

if (process.argv.includes("--tool")) {
  const { registerComputer: computer } = await import("../../extensions/computer.ts");
  const item = cases.at(-1);
  process.env.ONDRA_COMPUTER_HOST = "1";
  process.env.ONDRA_COMPUTER_HOST_BIN = process.argv[2];
  process.env.SIMULATED_SCENE = JSON.stringify({
    region: item.options.region, buttons: item.options.buttons ?? [], pictures: item.pictures, matrix: item.matrix,
    raw: false, burst: false, sequence: true,
  });
  const hooks = new Map();
  let tool;
  computer({ on: (k, fn) => hooks.set(k, fn), registerTool: value => { tool = value; } }, rules ? undefined : new LocalVision(root));
  await hooks.get("session_start")({}, { sessionManager: { getSessionId: () => "in-memory" } });
  const call = input => tool.execute("virtual", input, undefined, undefined, { model: { provider: "local", input: ["text"] } });
  try {
    const answer = await call({ action: "start", app: "InMemory", liveOnly: true, live: item.options });
    assert(!answer.isError);
    const report = JSON.parse(answer.content[0].text.split("\n")[0]);
    assert.equal(report.engine, rules ? "rules" : "local");
    assert.equal(report.liveOnly, true);
    assert.equal(report.started, "InMemory");
    if (item.matrix) assert.equal(report.actions.length, item.count);
    else assert.deepEqual(report.actions, item.expected);
    console.log(JSON.stringify({ tool: tool.name, ...report }));
    await call({ action: "stop" });
  } finally {
    await hooks.get("session_shutdown")();
    delete process.env.SIMULATED_SCENE;
  }
}
