export const words = {
  "로그인 리다이렉트 수정": "Fix login redirect",
  "보안 입력 판별 분석": "Secure input check",
  "대시보드 문구 다듬기": "Tighten dashboard copy",
  "로그인 후 이동 고치기": "Fix post-login page",
  "요금제 페이지 점검": "Check pricing page",
  "스테이징 배포": "Deploy to staging",
  "배포 스크립트 점검": "Check deploy script",
  "4월 회고 초안 써 줘": "Write the April retro draft",
  "4월 회고 초안": "April retro draft",
  "4월 회고 — 작게, 자주 내보내기": "April retro: ship small, ship often",
  "4월 회고 글": "April retro post",
  "iOS 시뮬레이터 스크린샷": "iOS simulator shots",
  "README 정리": "Tidy the README",
  "로고 색 바꾸기": "Change logo color",
  "퇴근하세요": "Time to go home",
  "회의 있어요 · 3층 큰 회의실": "Meeting · big room, 3rd floor",
  "초안을 블로그에 바로 게시할까요?": "Publish the draft to the blog now?",
  "회고 초안을 다 썼어요. 게시하면 구독자에게 메일이 바로 가서, 올리기 전에 확인받으려고요.": "The retro draft is done. Publishing emails every subscriber, so I'm checking first.",
  "바로 게시할까요?": "Publish it now?",
  "바로 게시": "Publish now",
  "지금 글 그대로 모두에게 보여요": "Everyone sees it as it is",
  "초안으로 저장": "Save as draft",
  "나만 볼 수 있고, 나중에 직접 올려요": "Only you see it, post it later yourself",
  "초안을 썼어요.": "The draft is written.",
  "이번 달엔 큰 기능 하나 대신 작은 개선을 열두 번 내보냈어요. 배포가 무섭지 않아지니 리뷰도 짧아졌고, 주말에 일하는 날이 사라졌어요. 다음 달엔 같은 방식으로 온보딩을 손볼 거예요.": "Instead of one big feature, we shipped twelve small improvements this month. Releases stopped being scary, reviews got shorter and weekend work went away. Next month, onboarding gets the same treatment.",
  "전체는": "The full text is in",
  "에 있어요.": ".",
  "요금제 비교표 정리": "Tidy the pricing table",
  "로그인이 풀리면 보던 화면으로 돌아오기": "Return to the same page after signing in",
  "결제 실패 문구를 쉽게": "Clearer payment errors",
  "이미지 늦게 불러오기": "Lazy-load images",
  "세션이 끝나면 늘 첫 화면으로 가던 문제예요.": "An expired session always sent people to the home page.",
  "만료와 손님을 나눴어요": "Expired and guest are separate now",
  "인사말과 카드 이름을 짧게 바꿨어요": "Shortened the greeting and card names",
  "로그인 뒤": "Signing in goes to",
  "로 돌아가요": "",
  "가 바깥 주소면 어떻게 돼요?": "could be an outside address. What then?",
};

const side = { x: 0, y: 0, w: 640, h: 400 };

export const scenes = {
  projects: async (s) => {
    await s.open({ name: "main" });
    await s.wait(0.6);
    await s.camera({ ...side, y: 270 }, { pad: 0 });
    await s.drag({ text: "iOS 시뮬레이터 스크린샷", in: ".sidebar" }, { text: "blog", in: ".sidebar" });
    await s.wait(0.9);
    await s.camera(side, { pad: 0 });
    await s.drag({ text: "대시보드 문구 다듬기", in: ".sidebar" }, "[data-head='projects']", { dy: -22 });
    await s.wait(0.8);
    await s.camera("all");
    await s.wait(1.4);
  },
  activity: async (s) => {
    await s.open({ name: "main" });
    await s.wait(0.6);
    await s.camera(side, { pad: 0 });
    await s.click('[data-shortcut="activity"]');
    await s.wait(1.6);
    await s.click({ text: "4월 회고 초안", in: ".sidebar" });
    await s.camera("all");
    await s.wait(1.8);
  },
  pulls: async (s) => {
    const panel = { x: 560, y: 0, w: 560, h: 350 };
    await s.open({ name: "prs" });
    await s.wait(0.6);
    await s.click({ text: "로그인이 풀리면 보던 화면으로 돌아오기", in: ".main" });
    await s.wait(0.6);
    await s.camera(panel, { pad: 0 });
    await s.wait(0.6);
    await s.click({ text: s.lang === "ko" ? "코드" : "Code", in: ".pulls aside" });
    await s.wait(1);
    await s.camera({ ...panel, y: 170 }, { pad: 0, seconds: 1.4 });
    await s.wait(1.8);
  },
};
