(() => {
  const RealDate = Date;
  const rawInterval = window.setInterval.bind(window);
  const rawNow = performance.now.bind(performance);
  const start = new RealDate();
  start.setHours(10, 5, 0, 0);
  const epoch = start.getTime();
  let now = 0;
  let live = true;
  let id = 1;
  const timers = new Map();
  let frames = new Map();
  const call = (fn, ...args) => {
    try {
      if (typeof fn === "function") fn(...args);
    } catch (e) {
      console.error(e);
    }
  };
  const add = (fn, ms, args, every) => {
    const wait = Math.max(every ? 4 : 0, Number(ms) || 0);
    timers.set(++id, { fn, at: now + wait, args, every: every ? wait : 0 });
    return id;
  };
  window.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false);
  window.setInterval = (fn, ms, ...args) => add(fn, ms, args, true);
  window.clearTimeout = window.clearInterval = (n) => void timers.delete(n);
  window.requestAnimationFrame = (fn) => (frames.set(++id, fn), id);
  window.cancelAnimationFrame = (n) => void frames.delete(n);
  performance.now = () => now;
  window.Date = new Proxy(RealDate, {
    construct: (D, args) => (args.length ? new D(...args) : new D(epoch + now)),
    apply: () => new RealDate(epoch + now).toString(),
    get: (D, k) => (k === "now" ? () => epoch + now : Reflect.get(D, k)),
  });
  const run = (to) => {
    for (let guard = 0; guard < 5000; guard++) {
      let due = null;
      for (const [n, t] of timers) if (t.at <= to && (!due || t.at < due[1].at)) due = [n, t];
      if (!due) break;
      const [n, t] = due;
      now = Math.max(now, t.at);
      if (t.every) t.at = now + t.every;
      else timers.delete(n);
      call(t.fn, ...t.args);
    }
    now = to;
    const due = frames;
    frames = new Map();
    for (const fn of due.values()) call(fn, now);
  };
  rawInterval(() => live && run(rawNow()), 8);

  const held = new WeakSet();
  const animate = (ms) => {
    for (const a of document.getAnimations()) {
      if (!held.has(a)) {
        held.add(a);
        a.pause();
        continue;
      }
      if (a.playState === "finished") continue;
      const end = a.effect?.getComputedTiming().endTime ?? 0;
      const to = Number(a.currentTime ?? 0) + ms;
      if (Number.isFinite(end) && to >= end) a.finish();
      else a.currentTime = to;
    }
  };

  let words = {};
  const HANGUL = /[가-힣]/;
  const swap = (s) => {
    let out = s;
    for (const [ko, en] of Object.entries(words)) out = out.split(ko).join(en);
    return out;
  };
  const translate = () => {
    if (!Object.keys(words).length || !document.body) return;
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (HANGUL.test(n.data)) {
      const to = swap(n.data);
      if (to !== n.data) n.data = to;
    }
  };

  const seen = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  };
  const find = (what) => {
    if (typeof what === "string") return [...document.querySelectorAll(what)].find(seen);
    const text = swap(what.text);
    const inside = [...document.querySelectorAll(what.in ?? "body")];
    const hits = inside.flatMap((box) => [...box.querySelectorAll("*")]).filter((e) => seen(e) && e.textContent.trim().includes(text));
    return hits.sort((a, b) => a.textContent.length - b.textContent.length || b.contains(a) - a.contains(b))[0];
  };

  const films = new Map();
  const film = (url) => {
    if (!films.has(url)) films.set(url, (async () => {
      const decoder = new ImageDecoder({ data: await (await fetch(url)).arrayBuffer(), type: "image/gif" });
      await decoder.tracks.ready;
      const list = [];
      for (let i = 0; i < decoder.tracks.selectedTrack.frameCount; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        const canvas = document.createElement("canvas");
        canvas.width = image.displayWidth;
        canvas.height = image.displayHeight;
        canvas.getContext("2d").drawImage(image, 0, 0);
        list.push({ src: canvas.toDataURL("image/png"), ms: image.duration / 1000 });
        image.close();
      }
      return { list, ms: list.reduce((sum, f) => sum + f.ms, 0) };
    })());
    return films.get(url);
  };
  const playing = new WeakMap();
  const gifs = async () => {
    for (const img of document.images) {
      if (/\.gif(\?|$)/.test(img.src)) playing.set(img, { url: img.src, from: now });
      const on = playing.get(img);
      if (!on) continue;
      const { list, ms } = await film(on.url);
      let left = (now - on.from) % ms;
      const at = list.find((f) => (left -= f.ms) < 0) ?? list[0];
      if (img.src === at.src) continue;
      img.src = at.src;
      await img.decode().catch(() => {});
    }
  };

  const reels = new WeakMap();
  const reel = async (ms) => {
    for (const v of document.querySelectorAll("video")) {
      if (!reels.has(v)) {
        v.pause();
        v.controls = false;
        reels.set(v, 0);
      }
      if (v.readyState < 1) await new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true }));
      const to = Math.min(reels.get(v) + ms / 1000, v.duration - 0.02);
      reels.set(v, to);
      if (Math.abs(v.currentTime - to) < 0.001) continue;
      const shown = new Promise((r) => v.addEventListener("seeked", r, { once: true }));
      v.currentTime = to;
      await shown;
    }
  };

  const inner = () => [...document.querySelectorAll("iframe")].flatMap((f) => {
    try {
      return f.contentWindow?.__clip ?? [];
    } catch {
      return [];
    }
  });

  let cursor;
  window.__clip = {
    hold() {
      live = false;
      const style = document.createElement("style");
      style.textContent = "*{caret-color:transparent!important;scroll-behavior:auto!important}::-webkit-scrollbar{display:none}";
      document.head.append(style);
      cursor = document.createElement("div");
      cursor.style.cssText = "position:fixed;left:0;top:0;width:20px;height:24px;z-index:2147483647;pointer-events:none;transform-origin:2px 2px;filter:drop-shadow(0 1px 2px rgb(0 0 0 / .35))";
      cursor.innerHTML = '<svg width="20" height="24" viewBox="0 0 20 24"><path d="M2 2v17l4.6-4.1 2.8 6.4 3-1.3-2.8-6.3H16z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
      document.documentElement.append(cursor);
    },
    async tick(ms) {
      live = false;
      run(now + ms);
      animate(ms);
      await gifs();
      await reel(ms);
      for (const clip of inner()) await clip.tick(ms);
    },
    async step(ms, x, y, press) {
      await this.tick(ms);
      translate();
      cursor.style.transform = `translate(${x - 2}px,${y - 2}px) scale(${press})`;
    },
    words(w) {
      words = w;
      translate();
    },
    box(what) {
      if (typeof what === "object" && "w" in what) return what;
      const e = find(what);
      if (!e) return null;
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    },
    korean() {
      translate();
      const out = new Set();
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if (HANGUL.test(n.data) && n.parentElement && seen(n.parentElement)) out.add(n.data.trim());
      return [...out];
    },
  };
})();
