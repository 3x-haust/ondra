const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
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
const headings = new Map();
helper.request = async (...args) => {
  const r = await request(...args).catch(e => { console.log(args[0], e.code); throw e; });
  if (args[0] === "live-frame" && r.data && process.argv.includes("--changing")) {
    headings.set(r.revision, JSON.stringify(r.tree).match(/Choose (Lime|Plum|Pear)/)?.[1]);
  }
  if (args[0] === "act") console.log("act ms",r.actionMs, r.settleMs);
  if (r.envBefore && !r.backgroundPreserved) console.log("changed",Object.keys(r.envBefore).filter(k=>JSON.stringify(r.envBefore[k])!==JSON.stringify(r.env[k])),r.userInput, r.env.frontmostPid===(args[1].pid ?? r.pid));
  return r;
};
const session = new ComputerHostSession(helper);
const staleTest = process.argv.find(flag => ["--before-prepare", "--before-press", "--expired"].includes(flag));
async function invalidateTicket(pid) {
  process.kill(pid, "SIGUSR2");
  await sleep(200);
  assert.ok((await session.observe(true)).text.includes("Choose Lime"));
  const stage = staleTest === "--before-prepare" ? "prepare" : "act";
  const original = helper.request;
  let attempted = false, rejected = false;
  helper.request = async (...args) => {
    if (attempted || args[0] !== stage || !args[1]?.action?.liveTicket) return original(...args);
    attempted = true;
    if (staleTest === "--expired") await sleep(750);
    else {
      process.kill(pid, "SIGUSR2");
      await sleep(160);
    }
    try { return await original(...args); }
    catch (error) {
      rejected = error.code === "LIVE_CHANGED";
      throw error;
    }
  };
  const buttons = ["Lime", "Plum", "Pear"];
  const report = await session.live({ buttons, cues: buttons.map(b => "Choose " + b) });
  assert.ok(attempted && rejected && report.discarded >= 1);
  assert.equal(report.actions.length, 1);
  const [name] = report.actions;
  if (staleTest === "--expired") assert.equal(name, "Lime");
  else assert.ok(["Plum", "Pear"].includes(name));
  assert.ok((await session.observe(true)).text.includes("Chose " + name + " on Choose " + name));
  console.log(staleTest, "discarded", report.discarded, "selected", name);
}

async function changing(pid) {
  process.kill(pid, "SIGUSR2");
  await sleep(200);
  assert.ok((await session.observe(true)).text.includes("Choose Lime"));
  const { connectedVision } = require(path.join(root, "react/computer-live-connected.js"));
  const buttons = ["Lime", "Plum", "Pear"], seen = [], interrupted = [];
  const model = connectedVision({
    model: { provider: "test", id: "fixture", input: ["image"] },
    modelRegistry: {
      isUsingOAuth: () => true,
      streamSimple(_, input, { signal }) {
        const [label, image] = input.messages[0].content;
        const { frame } = JSON.parse(label.text);
        const choice = buttons.indexOf(headings.get(frame)) + 1;
        assert.equal(image.mimeType, "image/png");
        assert.ok(choice && image.data.length > 480);
        seen.push(headings.get(frame));
        if (seen.length === 1) process.kill(pid, "SIGUSR2");
        return {
          result: async () => {
            try { await sleep(1000, undefined, { signal }); }
            catch (e) { interrupted.push(frame); throw e; }
            return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify({ frame, choice }) }] };
          },
        };
      },
    },
  });
  const region = { x: 0.05, y: 0.14, width: 0.9, height: 0.45 };
  const report = await session.live({ buttons, region, goal: "Select the indicated fruit" }, undefined, model);
  console.log({ seen, interrupted, report });
  assert.deepEqual(report.actions, ["Pear"]);
  assert.ok((await session.observe(true)).text.includes("Chose Pear on Choose Pear"));
  assert.equal(seen[0], "Lime");
  assert.equal(seen.at(-1), "Pear");
  assert.ok(interrupted.length > 0 && interrupted.length === report.cancelled);
}

async function coordinates(pid) {
  process.kill(pid, "SIGUSR2");
  await sleep(210);
  assert.ok((await session.observe(true)).text.includes("Choose Lime"));
  const click = { kind: "click-at", x: 297, y: 95 };
  const drag = { kind: "drag", from: { x: 45, y: 170 }, to: { x: 296, y: 92 } };
  const look = await session.look();
  assert.equal(look.width, 480);
  assert.ok(look.height >= 260 && !look.staged);
  process.kill(pid, "SIGUSR2");
  await sleep(180);
  await assert.rejects(session.act(click), /NEEDS_LOOK/);
  await assert.rejects(session.act(click), /NEEDS_LOOK/);
  await session.look();
  await sleep(550);
  await assert.rejects(session.act(drag), /NEEDS_LOOK/);
  await session.look();
  await session.act(click);
  await session.look();
  await session.act(drag);
}

async function test() {
  helper.start();
  try {
    const before = (await helper.request("selfcheck")).env;
    const first = await session.start(app, undefined, !!staleTest || process.argv.includes("--changing"));
    if (!first.mode?.startsWith("background:")) throw new Error("Requires Ondra background display");
    const screen = await session.observe(true);
    assert.ok(screen.text.includes("Ondra live fixture"));
    assert.ok(Number.isInteger(first.pid) && first.pid > 1);
    const fixture = execFileSync("/bin/ps", ["-p", String(first.pid), "-o", "comm="], {encoding:"utf8"}).trim();
    assert.ok(fixture.endsWith("/OndraLiveFixture.app/Contents/MacOS/Fixture"));
    if (staleTest || process.argv.includes("--changing") || process.argv.includes("--coordinates")) {
      if (staleTest) await invalidateTicket(first.pid);
      else if (process.argv.includes("--changing")) await changing(first.pid);
      else await coordinates(first.pid);
      const after = JSON.parse(execFileSync(path.join(root, "cu-decide"), [], {
        input: JSON.stringify({ id: "check", op: "selfcheck" }) + "\n", encoding: "utf8",
      })).result.env;
      assert.equal(before.frontmostPid, after.frontmostPid);
    } else if (process.argv.includes("--model")) {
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
