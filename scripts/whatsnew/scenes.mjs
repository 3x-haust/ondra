import { readFileSync } from "node:fs";
import { join } from "node:path";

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

const FILM = "/x/promo/presto.mp4";
const promoJob = (ko) => {
  const now = Date.now();
  const ask = ko ? "Presto 모션그래픽 영상 하나 만들어 줘. 20초쯤, 노래도 넣어서" : "Make a motion graphics film for Presto. About 20 seconds, with music";
  const step = (id, ago, name, kind, target) => ({ id, at: now - ago, kind: "tool", tool: { name, kind, target, ok: true, endedAt: now - ago + 900 } });
  return {
    id: "promo", space: "work", topic: "presto", title: ko ? "Presto 모션그래픽" : "Presto motion graphics", ask, cwd: "~/presto",
    status: "running", priority: 2, weight: "light", accountId: "default", createdAt: now - 900000, startedAt: now - 900000, now: "", plan: [], legs: [{ startedAt: now - 900000 }], shells: [], inbox: [],
    entries: [
      { id: "u", at: now - 900000, kind: "user", text: ask },
      { id: "a", at: now - 800000, kind: "text", text: ko ? "노래를 먼저 골랐어요. 160 BPM 로커빌리예요. 드럼이 들어오는 4.5초에 로그인 칸이 채워지게 할게요." : "I picked the song first: rockabilly at 160 BPM. The sign-in fields fill at 4.5 seconds, when the drums come in." },
      step("w", 500000, "write", "edit", "film.src.html"),
      step("r", 90000, "bash", "bash", "node export-film.mjs film.src.html presto.mp4"),
    ],
  };
};

export const scenes = {
  "promo-film": async (s) => {
    const ko = s.lang === "ko";
    const film = readFileSync(join(import.meta.dirname, `promo.${s.lang}.mp4`)).toString("base64");
    const add = (entry) => s.run(`window.__ui.store.setState("tasks", (t) => t.id === "promo", "entries", (l) => [...l, { at: Date.now(), ...${JSON.stringify(entry)} }])`);
    await s.run(`window.__ui.native.sampleFiles.set("presto.mp4", "data:video/mp4;base64,${film}"); window.__ui.store.setState("tasks", (l) => [...l, ${JSON.stringify(promoJob(ko))}])`);
    await s.open({ name: "task", id: "promo" });
    await s.wait(1);
    await add({ id: "t", kind: "text", text: ko ? "20초 영상이 나왔어요. 장면이 바뀌는 곳은 전부 박자에 맞췄어요." : "The 20-second film is ready. Every scene change lands on the beat." });
    await add({ id: "l", kind: "block", block: { type: "link", kind: "video", title: ko ? "Presto 모션그래픽" : "Presto motion graphics", ref: FILM } });
    await s.run(`window.__ui.store.setState("tasks", (t) => t.id === "promo", { status: "done", finishedAt: Date.now() })`);
    await s.wait(0.7);
    await s.click(".blk-link");
    await s.move({ x: 250, y: 600, w: 60, h: 20 });
    await s.camera(".pv-video", { pad: 28, seconds: 0.8 });
    await s.wait(3.1);
    await s.camera("all", { seconds: 0.7 });
    await s.wait(1);
  },
};
