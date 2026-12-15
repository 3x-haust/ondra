const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const root = path.resolve(process.argv[2]);
const { ComputerHostSession, ComputerHostHelper } = require(path.join(root, "react/computer-host.js"));
const { LiveCodex } = require(path.join(root, "react/computer-live-codex.js"));
const app = path.join(root, "OndraLiveFixture.app");
process.env.ONDRA_CU_CACHE_DIR = path.join(root, "fixture-cache");
execFileSync(path.join(app, "Contents/MacOS/Fixture"), ["--check"]);
const helper = new ComputerHostHelper(path.join(root, "cu-decide"));
const request = helper.request.bind(helper);
helper.request = async (...args) => {
  const r = await request(...args).catch(e => { console.log(args[0], e.code); throw e; });
  if (args[0] === "act") console.log("act ms",r.actionMs, r.settleMs);
  if (r.envBefore && !r.backgroundPreserved) console.log("changed",Object.keys(r.envBefore).filter(k=>JSON.stringify(r.envBefore[k])!==JSON.stringify(r.env[k])),r.userInput, r.env.frontmostPid===(args[1].pid ?? r.pid));
  return r;
};
const session = new ComputerHostSession(helper);
async function test() {
  helper.start();
  try {
    const first = await session.start(app);
    if (!first.mode?.startsWith("background:")) throw new Error("Requires Ondra background display");
    const screen = await session.observe(true);
    assert.ok(screen.text.includes("Ondra live fixture"));
    assert.ok(Number.isInteger(first.pid) && first.pid > 1);
    const fixture = execFileSync("/bin/ps", ["-p", String(first.pid), "-o", "comm="], {encoding:"utf8"}).trim();
    assert.ok(fixture.endsWith("/OndraLiveFixture.app/Contents/MacOS/Fixture"));
    if (process.argv.includes("--model")) {
      process.kill(first.pid, "SIGUSR2");
      const start = Date.now();
      const model = new LiveCodex();
      const begin = model.start.bind(model);
      let triggered = 0;
      model.start = async (...args) => {
        await begin(...args);
        if (!triggered) {
          triggered = Date.now();
          process.kill(first.pid, "SIGUSR2");
        }
      };
      const live = await session.live({ buttons:["Lime","Plum","Pear"], goal:"Click the fruit requested by the large Choose heading on the newest frame." }, undefined, model);
      console.log(live, "total ms", Date.now() - start, "after initial prompt ms", Date.now() - triggered);
      const after = await session.observe(true);
      console.log(after.text.match(/Chose \w+ on Choose \w+/)?.[0]);
      assert.ok(after.text.includes("Chose Pear on Choose Pear"));
      assert.ok(live.updates > 0);
    } else if (process.argv.includes("--ocr")) {
      process.kill(first.pid, "SIGUSR2");
      await new Promise(resolve => setTimeout(resolve, 150));
      process.kill(first.pid, "SIGUSR1");
      const buttons = ["Lime", "Plum", "Pear"];
      const live = await session.live({ buttons, cues: buttons.map(b => "Choose " + b), limit: 6 });
      console.log(live);
      const after = await session.observe(true);
      console.log("ocr ms", after.text.match(/Reaction ([0-9,]+)/)?.[1]);
      assert.deepEqual(live.actions, ["Pear", "Lime", "Plum", "Pear", "Plum", "Lime"]);
    } else {
      process.kill(first.pid, "SIGUSR1");
      const live = await session.live({ buttons:["Circle","Square"], limit:8 });
      console.log(live);
      const after = await session.observe(true);
      const times = after.text.match(/Reaction ([0-9,]+)/)?.[1].split(",").map(Number) ?? [];
      console.log("reaction ms", times);
      assert.equal(times.length, 8);
      assert.deepEqual(live.actions,Array.from({length:8},(_,i)=>i%2?"Square":"Circle"));
    }
  } catch (e) {
    const state = await session.observe(true).catch(() => undefined);
    console.log("fixture result before interruption",state?.text.match(/Chose \w+ on Choose \w+|Reaction [0-9,]+/)?.[0]);
    throw e;
  } finally { await session.stop(); }
}
test().catch(e => { console.error(e.message); process.exitCode = 1; });
