export const words = {
  "로그인 리다이렉트 수정": "Fix login redirect",
  "보안 입력 판별 분석": "Secure input check",
  "대시보드 문구 다듬기": "Tighten dashboard copy",
  "로그인 후 이동 고치기": "Fix post-login page",
  "요금제 페이지 점검": "Check pricing page",
  "스테이징 배포": "Deploy to staging",
  "배포 스크립트 점검": "Check deploy script",
  "4월 회고 초안": "April retro draft",
  "iOS 시뮬레이터 스크린샷": "iOS simulator shots",
  "README 정리": "Tidy the README",
  "로고 색 바꾸기": "Change logo color",
};

const PLAN = "/x/release.excalidraw";
const drawJob = (ko) => {
  const now = Date.now();
  const ask = ko ? "릴리즈 전에 테스트를 넣고, 실패하면 PR로 돌아가게 그려 줘" : "Add tests before the release. When they fail, go back to the PR";
  return {
    id: "draw", space: "work", topic: "ondra", project: "ondra", title: ko ? "릴리즈 순서 그림" : "Release flow drawing", ask, cwd: "~/ondra",
    status: "running", priority: 2, weight: "light", accountId: "default", createdAt: now - 20000, startedAt: now - 20000, now: "", plan: [], legs: [{ startedAt: now - 20000 }], shells: [], inbox: [],
    entries: [
      { id: "u", at: now - 20000, kind: "user", text: ask },
      { id: "r", at: now - 9000, kind: "tool", tool: { name: "drawing", kind: "read", target: "release.excalidraw", detail: PLAN, ok: true, endedAt: now - 8000 } },
    ],
  };
};

const pricing = (ko) => {
  const card = (x, dark, name, price) => `<rect x="${x}" y="112" width="150" height="210" rx="12" fill="${dark ? "#1b2129" : "#f6f7f9"}"/><text x="${x + 75}" y="150" font-size="13" text-anchor="middle" fill="${dark ? "#b8c4d2" : "#4d5765"}">${name}</text><text x="${x + 75}" y="186" font-size="24" font-weight="700" text-anchor="middle" fill="${dark ? "#fff" : "#1b2129"}">${price}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" font-family="-apple-system, sans-serif"><rect width="640" height="400" fill="#fff"/><text x="320" y="72" font-size="24" font-weight="700" text-anchor="middle" fill="#1b2129">${ko ? "요금제" : "Pricing"}</text>${card(70, false, ko ? "무료" : "Free", ko ? "₩0" : "$0")}${card(245, true, ko ? "프로" : "Pro", ko ? "₩19,000" : "$19")}${card(420, false, ko ? "팀" : "Team", ko ? "문의" : "Ask us")}<rect x="268" y="276" width="104" height="30" rx="8" fill="#2a7bc0"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};
const browseJob = (ko) => {
  const now = Date.now();
  const ask = ko ? "acme.dev 요금제 페이지에서 결제 버튼이 되는지 확인해 줘" : "Check that the buy button works on the acme.dev pricing page";
  const step = (id, ago, target) => ({ id, at: now - ago, kind: "tool", tool: { name: "browser", kind: "browser", target, ok: true, endedAt: now - ago + 900 } });
  return {
    id: "browse", space: "work", topic: "acme", title: ko ? "결제 버튼 확인" : "Check the buy button", ask, cwd: "~/acme",
    status: "running", priority: 2, weight: "light", accountId: "default", createdAt: now - 20000, startedAt: now - 20000, now: "", browser: true, shot: pricing(ko), plan: [], legs: [{ startedAt: now - 20000 }], shells: [], inbox: [],
    entries: [
      { id: "u", at: now - 20000, kind: "user", text: ask },
      step("o", 15000, "open https://acme.dev/pricing"),
      { id: "t", at: now - 9000, kind: "text", text: ko ? "요금제 페이지를 열었어요. 이제 결제 버튼을 눌러 볼게요." : "The pricing page is open. Next I'll press the buy button." },
    ],
  };
};

export const scenes = {
  "browser-preview": async (s) => {
    const ko = s.lang === "ko";
    await s.run(`window.__ui.store.setState("tasks", (l) => [...l, ${JSON.stringify(browseJob(ko))}])`);
    await s.open({ name: "task", id: "browse" });
    await s.wait(0.7);
    await s.drag(".pip", { x: 90, y: 560, w: 180, h: 40 });
    await s.wait(0.6);
    await s.camera({ x: 0, y: 350, w: 560, h: 350 }, { pad: 0, seconds: 0.7 });
    await s.click(".pip-acts .pip-btn");
    await s.wait(0.15);
    await s.move(".pip.mini");
    await s.wait(0.9);
    await s.click(".pip.mini");
    await s.wait(0.6);
    await s.camera("all", { seconds: 0.7 });
    await s.wait(1.2);
  },
  drawing: async (s) => {
    const ko = s.lang === "ko";
    const draws = [
      { add: [{ id: "pr", x: 0, y: 0, text: "PR" }, { id: "out", x: 0, y: 370, text: ko ? "릴리즈" : "Release", fill: "green" }, { id: "go", type: "arrow", from: "pr", to: "out" }] },
      { remove: ["go"], add: [{ id: "test", x: 0, y: 170, text: ko ? "테스트" : "Tests" }, { id: "a", type: "arrow", from: "pr", to: "test" }] },
      { add: [{ id: "b", type: "arrow", from: "test", to: "out", text: ko ? "통과" : "Pass" }] },
      { add: [{ id: "back", type: "arrow", from: "test", to: "pr", via: [[240, 210], [240, 40]], text: ko ? "실패" : "Fail", color: "red" }] },
    ];
    const steps = [];
    for (const draw of draws) steps.push(await s.run(`window.__ui.drawings.drawingHands(${JSON.stringify({ path: PLAN, ...draw })}).then((r) => { if (r.error) throw new Error(r.error); return window.__ui.native.fsRead("${PLAN}"); }).then((f) => f.text)`));
    const show = (n) => s.run(`window.__ui.native.fsWrite("${PLAN}", ${JSON.stringify(steps[n])})`);
    const task = (js) => s.run(`window.__ui.store.setState("tasks", (t) => t.id === "draw", ${js})`);
    await show(0);
    await s.run(`window.__ui.store.setState("tasks", (l) => [...l, ${JSON.stringify(drawJob(ko))}])`);
    await s.open({ name: "task", id: "draw" });
    await s.run(`window.__ui.ui.previewFile("${PLAN}"); new Promise((r) => setTimeout(r, 4000))`);
    await s.wait(0.8);
    await task(`"entries", (l) => [...l, { id: "d", at: Date.now(), kind: "tool", tool: { name: "drawing", kind: "edit", target: "release.excalidraw", detail: "${PLAN}" } }]`);
    await show(1);
    await s.camera({ x: 320, y: 125, w: 800, h: 500 }, { pad: 0 });
    for (const n of [2, 3]) {
      await show(n);
      await s.wait(1);
    }
    await task(`"entries", (e) => e.id === "d", "tool", { ok: true, endedAt: Date.now() }`);
    await task(`"entries", (l) => [...l, { id: "t", at: Date.now(), kind: "text", text: ${JSON.stringify(ko ? "릴리즈 앞에 테스트를 넣고, 실패하면 PR로 돌아가게 했어요." : "Tests now run before the release, and a failure goes back to the PR.")} }]`);
    await task(`{ status: "done", finishedAt: Date.now() }`);
    await s.wait(0.5);
    await s.drag({ x: 751, y: 560, w: 80, h: 24 }, { x: 610, y: 560, w: 80, h: 24 });
    await s.wait(0.8);
    await s.camera("all");
    await s.wait(1.5);
  },
};
