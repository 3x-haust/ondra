#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CHROME_VARIANT, CHROME_VERSION, chromeZip } from "./chrome.mjs";

const root = join(import.meta.dirname, "..");
const media = join(root, "src/whatsnew/media");
const LANGS = ["ko", "en"];
const THEMES = ["light", "dark"];
const FPS = 60;
const VIEW = { width: 1120, height: 700 };
const OUT = { width: 1440, height: 900 };
const MAX_BYTES = 1_500_000;
const MAX_CARDS = 5;
const FIXES = { ko: "수정된 문제", en: "Fixes" };

export const readNews = () => JSON.parse(readFileSync(join(root, "src/whatsnew/news.json"), "utf8")).releases;
const line = (version) => version.split(".").slice(0, 2).join(".");
const order = (a, b) => a.split(".").map(Number).reduce((d, n, i) => d || n - Number(b.split(".")[i]), 0);

export function problems(news = readNews(), files = existsSync(media) ? readdirSync(media).map((f) => [f, statSync(join(media, f)).size]) : []) {
  const found = [];
  const sizes = new Map(files.filter(([f]) => f.endsWith(".mp4")));
  const ids = news.flatMap((r) => r.cards.flatMap((c) => c.id ?? []));
  if (new Set(ids).size !== ids.length) found.push("two cards share an id");
  news.forEach((r, i) => {
    if (!/^\d+\.\d+\.\d+$/.test(r.version)) return void found.push(`version ${r.version} is not x.y.z`);
    if (i && order(news[i - 1].version, r.version) <= 0) found.push(`${r.version}: keep the newest release first`);
    if (line(r.version) !== line(news[0].version)) found.push(`${r.version}: only ${line(news[0].version)}.x stays, delete it with its videos and scenes`);
    if (!r.cards.length || r.cards.length > MAX_CARDS) found.push(`${r.version}: ${r.cards.length} cards, keep 1 to ${MAX_CARDS}`);
    if (r.cards.slice(0, -1).some((c) => c.fixes)) found.push(`${r.version}: one fixes card, the last`);
  });
  for (const c of news.flatMap((r) => r.cards)) for (const l of LANGS) {
    const who = c.fixes ? "fixes" : c.id;
    const most = c.fixes ? 3 : 2;
    if (!who || (c.fixes && c.id)) found.push("a card needs an id, or fixes: true");
    if (c.fixes ? c[l]?.title !== FIXES[l] : !c[l]?.title?.trim()) found.push(`${who}: ${c.fixes ? `the ${l} title is ${FIXES[l]}` : `no ${l} title`}`);
    if (!c[l]?.points?.length || c[l].points.length > most || c[l].points.some((p) => !p.trim())) found.push(`${who}: ${l} needs 1 to ${most} points`);
    if (c.fixes) continue;
    for (const theme of THEMES) {
      const name = `${c.id}.${l}.${theme}.mp4`;
      if (!sizes.has(name)) found.push(`${name} is missing: node scripts/whatsnew.mjs record ${c.id}`);
      else if (sizes.get(name) > MAX_BYTES) found.push(`${name} is ${(sizes.get(name) / 1e6).toFixed(1)} MB: keep it under ${MAX_BYTES / 1e6} MB`);
      sizes.delete(name);
    }
  }
  for (const f of sizes.keys()) found.push(`${f} belongs to no card: delete it`);
  return found;
}

export function releaseProblem(version, news = readNews()) {
  const [newest] = news;
  if (newest?.version !== version) return `${version} has no news: the newest in src/whatsnew/news.json is ${newest?.version ?? "missing"}. Follow .agents/skills/whats-new, or pass --no-news`;
  if (version.endsWith(".0") && newest.cards.every((c) => c.fixes)) return `${version} is a feature release: give it a card with a video, or pass --no-news`;
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const freePort = () => new Promise((done) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => done(port));
  });
});

async function chromeBin() {
  if (process.env.ONDRA_CHROME) return process.env.ONDRA_CHROME;
  const platform = { darwin: process.arch === "arm64" ? "mac-arm64" : "mac-x64", linux: "linux64" }[process.platform];
  if (!platform) throw new Error("set ONDRA_CHROME to a Chrome binary");
  const dir = join(homedir(), ".cache", "ondra-build", `${CHROME_VARIANT}-${CHROME_VERSION}`);
  const bin = join(dir, `${CHROME_VARIANT}-${platform}`, CHROME_VARIANT);
  if (!existsSync(bin)) {
    const zip = await chromeZip(platform, console.log);
    mkdirSync(dir, { recursive: true });
    execFileSync("unzip", ["-q", "-o", zip, "-d", dir]);
  }
  return bin;
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = () => no(new Error("Chrome did not answer"));
  });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    clearTimeout(w.timer);
    if (m.error) w.no(new Error(m.error.message));
    else w.ok(m.result);
  };
  const to = (sessionId) => (method, params = {}) => new Promise((ok, no) => {
    const n = ++id;
    waiting.set(n, { ok, no, timer: setTimeout(() => (waiting.delete(n), no(new Error(`Chrome did not answer ${method}`))), 20_000) });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return { browser: to(undefined), session: to, close: () => ws.close() };
}

async function shoot({ chrome, base, id, lang, theme, scene, words, sheet }) {
  const { browserContextId } = await chrome.browser("Target.createBrowserContext");
  const { targetId } = await chrome.browser("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await chrome.browser("Target.attachToTarget", { targetId, flatten: true });
  const send = chrome.session(sessionId);
  const js = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${id}.${lang}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { ...VIEW, deviceScaleFactor: 2, mobile: false });
  await send("Emulation.setLocaleOverride", { locale: lang === "ko" ? "ko-KR" : "en-US" });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `Object.defineProperty(navigator,"language",{get:()=>"${lang === "ko" ? "ko-KR" : "en-US"}"});Object.defineProperty(navigator,"languages",{get:()=>["${lang === "ko" ? "ko-KR" : "en-US"}"]});${readFileSync(join(root, "scripts/whatsnew/page.js"), "utf8")}`,
  });
  await send("Page.navigate", { url: `${base}/?fixture` });
  for (let i = 0; !(await js("!!window.__ui && !!document.querySelector('.app')").catch(() => false)); i++) {
    if (i > 150) throw new Error(`${id}.${lang}: the app did not open`);
    await sleep(200);
  }
  await js("document.fonts.ready.then(() => true)");
  await sleep(1500);

  const file = join(media, `${id}.${lang}.${theme}.mp4`);
  const ff = spawn("ffmpeg", [
    "-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-",
    "-vf", `scale=${OUT.width}:${OUT.height}:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`, "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-profile:v", "high",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-an", "-movflags", "+faststart", file,
  ], { stdio: ["pipe", "inherit", "inherit"] });
  const ended = new Promise((ok, no) => ff.on("close", (c) => (c ? no(new Error(`ffmpeg stopped with ${c}`)) : ok())));
  ended.catch(() => {});

  const cam = { x: 0, y: 0, w: VIEW.width };
  const mouse = { x: VIEW.width * 0.62, y: VIEW.height * 0.7 };
  const input = (event) => void send("Input.dispatchMouseEvent", event).catch(() => {});
  let press = 1;
  let rolling = false;
  let shots = 0;
  const frame = async () => {
    await js(`__clip.step(${1000 / FPS},${mouse.x},${mouse.y},${press})`);
    const h = (cam.w * OUT.height) / OUT.width;
    const { data } = await send("Page.captureScreenshot", { format: "jpeg", quality: 96, clip: { x: cam.x, y: cam.y, width: cam.w, height: h, scale: OUT.width / cam.w / 2 } });
    if (!ff.stdin.write(Buffer.from(data, "base64"))) await new Promise((r) => ff.stdin.once("drain", r));
    shots++;
  };
  const left = new Set();
  const play = async (seconds, each = () => {}) => {
    if (lang === "en") for (const s of await js("__clip.korean()")) left.add(s);
    const n = Math.max(1, Math.round(seconds * FPS));
    for (let i = 1; i <= n; i++) {
      await each(i / n);
      await frame();
    }
  };
  const boxOf = async (what) => {
    for (let i = 0; i < 30; i++) {
      const b = await js(`__clip.box(${JSON.stringify(what)})`);
      if (b) return b;
      if (rolling) await frame();
      await sleep(60);
    }
    throw new Error(`${id}.${lang}: nothing on screen for ${JSON.stringify(what)}`);
  };
  const framed = (b, pad) => {
    const ratio = OUT.width / OUT.height;
    const w = Math.min(VIEW.width, Math.max(b.w + pad * 2, (b.h + pad * 2) * ratio));
    const h = w / ratio;
    const within = (v, max) => Math.min(Math.max(0, v), max);
    return { x: within(b.x + b.w / 2 - w / 2, VIEW.width - w), y: within(b.y + b.h / 2 - h / 2, VIEW.height - h), w };
  };
  const start = async () => {
    if (rolling) return;
    if (lang === "en") await js(`__clip.words(${JSON.stringify(words)})`);
    await js("__clip.hold()");
    rolling = true;
  };
  const stage = {
    lang,
    open: async (view) => {
      await js(`window.__ui.setView(${JSON.stringify(view)})`);
      if (!rolling) await sleep(1200);
    },
    run: js,
    camera: async (what, { pad = 24, seconds = 0.9 } = {}) => {
      const to = what === "all" ? { x: 0, y: 0, w: VIEW.width } : framed(typeof what === "object" && "w" in what ? what : await boxOf(what), pad);
      if (!rolling) return void Object.assign(cam, to);
      const from = { ...cam };
      await play(seconds, (t) => {
        for (const k of ["x", "y", "w"]) cam[k] = from[k] + (to[k] - from[k]) * ease(t);
      });
    },
    wait: async (seconds) => {
      await start();
      await play(seconds);
    },
    move: async (what, { at = 0.5 } = {}) => {
      await start();
      const b = await boxOf(what);
      const to = { x: b.x + b.w * at, y: b.y + b.h / 2 };
      const from = { ...mouse };
      const far = Math.hypot(to.x - from.x, to.y - from.y);
      await play(Math.min(1, 0.35 + far / 1100), (t) => {
        mouse.x = from.x + (to.x - from.x) * ease(t);
        mouse.y = from.y + (to.y - from.y) * ease(t);
        input({ type: "mouseMoved", x: mouse.x, y: mouse.y });
      });
    },
    drag: async (what, onto, { dy = 0 } = {}) => {
      await stage.move(what);
      input({ type: "mousePressed", ...mouse, button: "left", clickCount: 1 });
      await play(0.2, (t) => void (press = 1 - 0.18 * t));
      const b = await boxOf(onto);
      const from = { ...mouse };
      const to = { x: b.x + Math.min(b.w / 2, 90), y: b.y + b.h / 2 + dy };
      await play(0.9, (t) => {
        mouse.x = from.x + (to.x - from.x) * ease(t);
        mouse.y = from.y + (to.y - from.y) * ease(t);
        input({ type: "mouseMoved", ...mouse, button: "left", buttons: 1 });
      });
      await play(0.25);
      input({ type: "mouseReleased", ...mouse, button: "left", clickCount: 1 });
      await sleep(150);
      await play(0.12, (t) => void (press = 0.82 + 0.18 * t));
    },
    click: async (what, opts) => {
      await stage.move(what, opts);
      const at = { ...mouse, button: "left", clickCount: 1 };
      await play(0.12, (t) => void (press = 1 - 0.18 * t));
      input({ type: "mousePressed", ...at });
      input({ type: "mouseReleased", ...at });
      await sleep(150);
      await play(0.12, (t) => void (press = 0.82 + 0.18 * t));
    },
    scroll: async (what, dy, { seconds = 1.2 } = {}) => {
      await stage.move(what);
      let done = 0;
      await play(seconds, (t) => {
        const to = Math.round(dy * ease(t));
        if (to !== done) input({ type: "mouseWheel", x: mouse.x, y: mouse.y, deltaX: 0, deltaY: to - done });
        done = to;
      });
    },
  };
  try {
    await scene(stage);
    for (const s of left) console.warn(`${id}.en: Korean on screen, add it to words: ${s}`);
  } finally {
    ff.stdin.end();
    await chrome.browser("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
  }
  await ended;
  console.log(`${id}.${lang}.${theme}.mp4  ${(shots / FPS).toFixed(1)}s  ${(statSync(file).size / 1e6).toFixed(2)} MB`);
  if (sheet) {
    mkdirSync(sheet, { recursive: true });
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", file, "-vf", `fps=${(12 / (shots / FPS)).toFixed(4)},scale=480:-1,tile=4x3:padding=6`, "-frames:v", "1", join(sheet, `${id}.${lang}.${theme}.png`)]);
  }
}

async function record(ids, langs, themes, sheet) {
  const { scenes, words } = await import("./whatsnew/scenes.mjs");
  const [newest] = readNews();
  const cards = readNews().flatMap((r) => r.cards.flatMap((c) => c.id ?? []));
  const want = ids.length ? ids : newest.cards.flatMap((c) => c.id ?? []);
  for (const id of want) {
    if (!cards.includes(id)) throw new Error(`${id} is not a card in src/whatsnew/news.json`);
    if (!scenes[id]) throw new Error(`no scene ${id} in scripts/whatsnew/scenes.mjs`);
  }
  mkdirSync(media, { recursive: true });
  const port = await freePort();
  const temp = mkdtempSync(join(tmpdir(), "ondra-news-"));
  const vite = join(root, "node_modules/vite/bin/vite.js");
  const app = join(temp, "app");
  const env = { ...process.env, NODE_ENV: "development" };
  console.log("building the app to film…");
  execFileSync(process.execPath, [vite, "build", "--mode", "development", "--outDir", app, "--logLevel", "error"], { cwd: root, stdio: "inherit", env });
  const server = spawn(process.execPath, [vite, "preview", "--outDir", app, "--host", "127.0.0.1", "--port", String(port), "--strictPort"], { cwd: root, stdio: "ignore", env });
  const chromeProcess = spawn(await chromeBin(), ["--remote-debugging-port=0", `--user-data-dir=${join(temp, "chrome")}`, "--hide-scrollbars", "--force-color-profile=srgb", "--no-first-run", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const stop = () => {
    server.kill();
    chromeProcess.kill();
  };
  process.once("SIGINT", () => (stop(), process.exit(130)));
  try {
    const address = await new Promise((ok, no) => {
      let text = "";
      chromeProcess.stderr.on("data", (d) => {
        text += d;
        const m = text.match(/ws:\/\/\S+/);
        if (m) ok(m[0]);
      });
      chromeProcess.on("exit", () => no(new Error(`Chrome stopped\n${text}`)));
    });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; !(await fetch(base).then((r) => r.ok, () => false)); i++) {
      if (i > 100) throw new Error("the app server did not start");
      await sleep(200);
    }
    const chrome = await connect(address);
    const jobs = want.flatMap((id) => langs.flatMap((lang) => themes.map((theme) => ({ chrome, base, id, lang, theme, scene: scenes[id], words, sheet }))));
    const lanes = Array.from({ length: Math.min(3, jobs.length) }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) await shoot(job);
    });
    const results = await Promise.allSettled(lanes);
    chrome.close();
    const bad = results.find((r) => r.status === "rejected");
    if (bad) throw bad.reason;
  } finally {
    stop();
    await sleep(300);
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const value = (k) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : undefined);
  const ids = rest.filter((a, i) => !a.startsWith("--") && !rest[i - 1]?.startsWith("--"));
  if (cmd === "record") {
    await record(ids, value("--lang") ? [value("--lang")] : LANGS, value("--theme") ? [value("--theme")] : THEMES, value("--sheet"));
  } else if (cmd !== "check") {
    console.error("usage: node scripts/whatsnew.mjs check\n       node scripts/whatsnew.mjs record [card…] [--lang ko|en] [--theme light|dark] [--sheet folder]");
    process.exit(2);
  }
  const found = problems();
  if (found.length) {
    console.error(found.join("\n"));
    process.exit(1);
  }
  console.log(readNews().map((r) => `what's new ${r.version}: ${r.cards.length} cards ready`).join("\n"));
}
