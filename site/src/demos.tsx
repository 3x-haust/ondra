import { useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import styled from "styled-components";

import { Status, statusCss } from "./canvas";
import { Icon, Mark, useL } from "./graphics";

export function useLoop(length: number, still: number) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { margin: "-15% 0px -15% 0px" });
  const reduce = useReducedMotion();
  const [t, setT] = useState(reduce ? still : 0);
  useEffect(() => {
    if (reduce) return setT(still);
    if (!inView) return;
    let raf = 0;
    let start = performance.now() - t * 1000;
    const tick = (now: number) => {
      const s = (now - start) / 1000;
      if (s >= length) start = now;
      setT(s % length);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [inView, reduce]);
  return [ref, t] as const;
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const span = (t: number, a: number, b: number) => clamp((t - a) / (b - a));
export const ease = (x: number) => 1 - Math.pow(1 - x, 3);

function Win({ title, right, children, className = "" }: { title: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`win ${className}`}>
      <div className="win-bar">
        <span className="win-title">{title}</span>
        {right && <span className="win-right">{right}</span>}
      </div>
      <div className="win-body">{children}</div>
    </div>
  );
}

function typed(text: string, p: number) {
  const n = Math.round(text.length * p);
  return text.slice(0, n);
}

export function SplitDemo() {
  const L = useL();
  const [ref, t] = useLoop(11, 7);
  const ask = L("로그인 리다이렉트 고치고, 설정에 다크 모드 넣고, 경쟁사 가격도 조사해 줘.", "Fix the login redirect, add dark mode to settings, and look into competitor pricing.");
  const tasks = [
    { title: L("로그인 리다이렉트 고치기", "Fix the login redirect"), where: "app", steps: [L("원인 찾는 중", "Finding the cause"), L("router.ts 고치는 중", "Editing router.ts"), L("앱에서 확인 중", "Checking in the app")], at: 3.1, speed: 0.17 },
    { title: L("설정에 다크 모드", "Dark mode in settings"), where: "app", steps: [L("Settings.tsx 읽는 중", "Reading Settings.tsx"), L("theme.css 고치는 중", "Editing theme.css"), L("테스트 돌리는 중", "Running tests")], at: 3.4, speed: 0.14 },
    { title: L("경쟁사 가격 조사", "Competitor pricing"), where: L("프로젝트 없음", "No project"), steps: [L("acme.com/pricing 여는 중", "Opening acme.com/pricing"), L("가격표 정리하는 중", "Putting prices in a table"), L("출처 확인하는 중", "Checking sources")], at: 3.7, speed: 0.12 },
  ];
  const typing = span(t, 0.3, 2.1);
  const sent = t > 2.3;
  const replied = t > 2.7;
  return (
    <Split ref={ref} aria-hidden="true">
      <Win className="chat" title={<><Icon name="chat" />{L("메인", "Main")}</>}>
        <div className="chat-log">
          {sent && <p className="bubble">{ask}</p>}
          {replied && (
            <div className="reply">
              <p className="reply-line">
                <Mark className="reply-mark" />
                {L("세 가지로 나눠서 동시에 시작할게요.", "Splitting this into three tasks, all at once.")}
              </p>
              <ul>
                {tasks.map((k, i) => (
                  <li key={k.title} style={{ opacity: ease(span(t, k.at - 0.3, k.at)), transform: `translateY(${(1 - ease(span(t, k.at - 0.3, k.at))) * 6}px)` }}>
                    <Status s={t > k.at + 6.2 - i * 0.6 ? "done" : "run"} />
                    <b>{k.title}</b>
                    <span>{k.where}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className="input">
          <span className={sent ? "ph" : "typing"}>{sent ? L("하고 싶은 일을 말하세요", "Say what you want done") : typed(ask, typing)}</span>
          <span className="send">
            <svg viewBox="0 0 16 16"><path d="M8 12.5v-9M4 7l4-4 4 4" /></svg>
          </span>
        </div>
      </Win>
      <div className="tasks">
        {tasks.map((k, i) => {
          const local = t - k.at;
          const appear = ease(span(t, k.at, k.at + 0.5));
          const done = t > k.at + 6.2 - i * 0.6;
          const p = done ? 1 : clamp(local * k.speed + 0.04);
          const step = k.steps[Math.min(2, Math.floor(p * 3))];
          return (
            <div key={k.title} className="task" style={{ opacity: appear, transform: `translateX(${(1 - appear) * 24}px)` }}>
              <div className="task-top">
                <Status s={done ? "done" : "run"} />
                <b>{k.title}</b>
                <span className="where">{k.where}</span>
              </div>
              <div className="bars">
                {[0, 1, 2].map((j) => (
                  <i key={j}>
                    <i style={{ width: `${clamp(p * 3 - j) * 100}%` }} />
                  </i>
                ))}
              </div>
              <p className={done ? "now done" : "now"}>{done ? L("끝남 · 확인함", "Done · checked") : step}</p>
            </div>
          );
        })}
      </div>
    </Split>
  );
}

export const demoBase = () => `
  font-size: 14px;
  line-height: 1.45;
  color: var(--ink);
  .win { border-radius: 12px; background: var(--win); box-shadow: var(--win-shadow); overflow: hidden; }
  .win-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; height: 42px; padding: 0 16px; border-bottom: 1px solid var(--line); background: var(--win-bar); font-size: 13.5px; }
  .win-title { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; min-width: 0; white-space: nowrap; overflow: hidden; }
  .win-title .ico { width: 16px; height: 16px; color: var(--ink-2); }
  .win-right { flex: none; color: var(--ink-3); font-size: 12.5px; white-space: nowrap; }
  ${statusCss}
`;

const Split = styled.div`
  ${demoBase()}
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.92fr);
  gap: 16px;
  align-items: center;
  .chat { display: flex; flex-direction: column; height: 400px; }
  .chat .win-body { flex: 1; display: flex; flex-direction: column; justify-content: space-between; padding: 16px; }
  .chat-log { display: grid; gap: 14px; align-content: start; }
  .bubble { justify-self: end; max-width: 88%; padding: 10px 14px; border-radius: 14px; background: var(--panel); }
  .reply { display: grid; gap: 10px; }
  .reply-line { display: flex; gap: 8px; align-items: center; }
  .reply-mark { width: 16px; height: 16px; flex: none; color: var(--ink); }
  .reply ul { display: grid; gap: 6px; }
  .reply li { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 9px; padding: 9px 12px; border-radius: 10px; box-shadow: inset 0 0 0 1px var(--line); }
  .reply li b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .reply li span { color: var(--ink-3); font-size: 12.5px; }
  .input { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 48px; padding: 8px 8px 8px 14px; border-radius: 14px; box-shadow: inset 0 0 0 1px var(--line-2); }
  .input .ph { color: var(--ink-3); }
  .input .typing::after { content: ""; display: inline-block; width: 1.5px; height: 1.05em; margin-left: 1px; vertical-align: -2px; background: var(--accent); animation: blink 1s steps(1) infinite; }
  @keyframes blink { 50% { opacity: 0; } }
  .send { display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 50%; background: var(--accent); }
  .send svg { width: 14px; height: 14px; fill: none; stroke: #fff; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .tasks { display: grid; gap: 12px; }
  .task { padding: 14px 16px; border-radius: 12px; background: var(--win); box-shadow: var(--win-shadow); }
  .task-top { display: flex; align-items: center; gap: 9px; }
  .task-top b { flex: 1; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .where { color: var(--ink-3); font-size: 12.5px; white-space: nowrap; }
  .bars { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; margin: 12px 0 9px; }
  .bars > i { position: relative; height: 3px; border-radius: 2px; background: var(--line-2); overflow: hidden; }
  .bars > i > i { position: absolute; inset: 0 auto 0 0; background: var(--accent); border-radius: 2px; }
  .now { color: var(--ink-2); font-size: 13px; }
  .now.done { color: var(--ok); font-weight: 500; }
  @media (max-width: 640px) {
    grid-template-columns: 1fr;
    .chat { height: 360px; }
  }
`;

export function AskDemo() {
  const L = useL();
  const [ref, t] = useLoop(9, 4.6);
  const pressed = t > 3.4;
  const done = t > 6.6;
  const opts = [
    [L("시스템 설정 따르기", "Follow the system"), L("추천", "Suggested")],
    [L("항상 어둡게", "Always dark"), ""],
    [L("항상 밝게", "Always light"), ""],
  ];
  const others = [
    { title: L("로그인 리다이렉트 고치기", "Fix the login redirect"), p: 0.35 + t * 0.06 },
    { title: L("경쟁사 가격 조사", "Competitor pricing"), p: 0.2 + t * 0.07 },
  ];
  return (
    <Ask ref={ref} aria-hidden="true">
      <div className={done ? "card is-done" : pressed ? "card is-picked" : "card"}>
        <div className="card-top">
          <Status s={done ? "done" : pressed ? "run" : "ask"} />
          <b>{L("설정에 다크 모드", "Dark mode in settings")}</b>
          <span className={done ? "tag tag-ok" : pressed ? "tag tag-run" : "tag"}>{done ? L("끝남", "Done") : pressed ? L("진행 중", "Running") : L("응답 필요", "Needs you")}</span>
        </div>
        <p className="q">{L("다크 모드 기본값을 어떻게 할까요?", "What should dark mode default to?")}</p>
        <p className="ctx">{L("지금 앱은 밝은 화면만 있어요. 처음 켰을 때 무엇을 보여 줄지 정해 주세요.", "The app only has a light theme today. Pick what people see the first time.")}</p>
        <ol className="opts">
          {opts.map(([label, note], i) => (
            <li key={label} className={i === 0 && pressed ? "on" : i === 0 ? "hint" : ""}>
              <kbd className={i === 0 && t > 3.2 && t < 3.6 ? "down" : ""}>{i + 1}</kbd>
              <span>{label}</span>
              {note && <em>{note}</em>}
            </li>
          ))}
          <li className="own">
            <kbd>4</kbd>
            <span>{L("직접 적기", "Write your own")}</span>
          </li>
        </ol>
        <p className="keys">
          <kbd>1</kbd>–<kbd>4</kbd> {L("또는", "or")} <kbd>Enter</kbd>
        </p>
      </div>
      <div className="side">
        {others.map((o) => (
          <div key={o.title} className="mini">
            <Status s="run" />
            <span>{o.title}</span>
            <i>
              <i style={{ width: `${clamp(o.p) * 100}%` }} />
            </i>
          </div>
        ))}
        <p className="side-note">{L("묻는 동안에도 다른 작업은 계속 돌아요.", "The other tasks keep going while it asks.")}</p>
      </div>
    </Ask>
  );
}

const Ask = styled.div`
  ${demoBase()}
  display: grid;
  gap: 14px;
  max-width: 520px;
  margin: 0 auto;
  .card { padding: 18px 18px 14px; border-radius: 12px; background: var(--win); box-shadow: var(--win-shadow), inset 0 0 0 1.5px var(--amber); transition: box-shadow 0.4s; }
  .card.is-picked { box-shadow: var(--win-shadow), inset 0 0 0 1.5px var(--live); }
  .card.is-done { box-shadow: var(--win-shadow), inset 0 0 0 1px var(--line); }
  .card-top { display: flex; align-items: center; gap: 9px; }
  .card-top b { flex: 1; font-weight: 600; }
  .tag { padding: 2px 8px; border-radius: 999px; background: var(--amber-soft); color: var(--amber); font-size: 12px; font-weight: 600; }
  .tag-run { background: var(--accent-soft); color: var(--live); }
  .tag-ok { background: var(--ok-soft); color: var(--ok); }
  .q { margin-top: 16px; font-size: 17px; font-weight: 600; }
  .ctx { margin-top: 4px; color: var(--ink-2); font-size: 13.5px; }
  .opts { display: grid; gap: 4px; margin-top: 14px; }
  .opts li { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 10px; transition: background 0.25s; }
  .opts li.hint { background: var(--sunk); }
  .opts li.on { background: var(--accent-soft); }
  .opts li span { flex: 1; }
  .opts li.own span { color: var(--ink-3); }
  .opts em { font-style: normal; font-size: 12px; font-weight: 600; color: var(--accent); }
  kbd { display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 6px; background: var(--surface); box-shadow: inset 0 0 0 1px var(--line-2), 0 1px 0 var(--line-2); font: 600 12px/1 var(--font); color: var(--ink-2); transition: transform 0.12s, background 0.12s; }
  .on kbd { background: var(--accent); color: #fff; box-shadow: none; }
  kbd.down { transform: translateY(1px) scale(0.94); }
  .keys { margin-top: 10px; color: var(--ink-3); font-size: 12px; display: flex; gap: 5px; align-items: center; }
  .keys kbd { min-width: 18px; height: 18px; font-size: 11px; }
  .side { display: grid; gap: 8px; }
  .mini { display: grid; grid-template-columns: auto 1fr 80px; align-items: center; gap: 9px; padding: 10px 14px; border-radius: 12px; background: var(--win); box-shadow: var(--win-shadow); font-size: 13px; }
  .mini > i { position: relative; height: 3px; border-radius: 2px; background: var(--line-2); overflow: hidden; }
  .mini > i > i { position: absolute; inset: 0 auto 0 0; background: var(--accent); }
  .side-note { margin-top: 2px; text-align: center; color: var(--ink-3); font-size: 12.5px; }
  @media (max-width: 640px) {
    .card { padding: 16px 14px 14px; }
    .keys { font-size: 12.5px; }
    .keys kbd { min-width: 20px; height: 20px; font-size: 12px; }
    .mini { grid-template-columns: auto 1fr 64px; padding: 10px 12px; }
  }
`;

export function CheckDemo() {
  const L = useL();
  const [ref, t] = useLoop(10, 9);
  const cursorP = ease(span(t, 0.6, 1.8));
  const clicked = t > 2.0;
  const dash = t > 2.5;
  const flash = t > 3.0 && t < 3.35;
  const rows = [
    { ok: true, k: L("테스트", "Tests"), v: "pnpm vitest run auth", mono: true, r: L("7개 통과", "7 passed"), at: 4.0 },
    { ok: true, k: L("파일", "Files"), v: "router.ts · session.ts", mono: true, r: L("기록과 일치", "Matches the log"), at: 4.5 },
    { ok: true, k: L("화면", "Screen"), v: L("로그인 후 /dashboard", "After sign-in: /dashboard"), r: L("스크린샷", "Screenshot"), at: 5.0 },
    { ok: false, k: L("못 봄", "Not checked"), v: L("소셜 로그인 경로", "Social sign-in path"), r: L("확인 못 함", "Not checked"), at: 5.5 },
  ];
  const cx = 30 + cursorP * 38;
  const cy = 78 - cursorP * 14;
  return (
    <Check ref={ref} aria-hidden="true">
      <Win className="browser" title={<><span className="dots"><i /><i /><i /></span><span className="url">localhost:5174/{dash ? "dashboard" : "login"}</span></>} right={<span className="copy">{L("이 일의 앱 사본", "This task's own copy")}</span>}>
        <div className={flash ? "page flash" : "page"}>
          {!dash ? (
            <div className="login">
              <b>Acme</b>
              <span className="field">demo@acme.dev</span>
              <span className="field">••••••••</span>
              <span className={clicked ? "go pressed" : "go"}>{L("로그인", "Sign in")}</span>
            </div>
          ) : (
            <div className="dash">
              <b>{L("다시 오셨네요, Demo", "Welcome back, Demo")}</b>
              <div className="kpis">
                <span><i>{L("매출", "Revenue")}</i>$48.2k</span>
                <span><i>{L("활성 사용자", "Active")}</i>2,914</span>
                <span><i>{L("이탈", "Churn")}</i>1.8%</span>
              </div>
              <svg className="chart" viewBox="0 0 300 70" preserveAspectRatio="none">
                <path d="M0 60 C40 52 60 40 100 44 S160 30 190 34 S250 18 300 8 V70 H0z" className="area" />
                <path d="M0 60 C40 52 60 40 100 44 S160 30 190 34 S250 18 300 8" className="line" />
              </svg>
            </div>
          )}
          {!dash && (
            <svg className="cursor" style={{ left: `${cx}%`, top: `${cy}%` }} viewBox="0 0 16 16">
              <path d="M3 1.5 13 8l-4.3 1L6.4 13.4z" />
            </svg>
          )}
        </div>
      </Win>
      <div className="report">
        <div className="r-top">
          <Status s={t > 5.9 ? "done" : "run"} />
          <b>{L("로그인 리다이렉트 고치기", "Fix the login redirect")}</b>
        </div>
        <p className="r-say">{L("“로그인하면 대시보드로 가요. 앱에서 직접 해 봤어요.”", "“Sign-in now lands on the dashboard. I tried it in the app.”")}</p>
        <ul>
          {rows.map((r) => (
            <li key={r.k} className={r.ok ? "" : "miss"} style={{ opacity: ease(span(t, r.at, r.at + 0.35)) }}>
              <span className="mk">{r.ok ? <Icon name="check" /> : <i />}</span>
              {r.mono ? <code>{r.v}</code> : <span className="v">{r.v}</span>}
              <span className="r">{r.r}</span>
            </li>
          ))}
        </ul>
        <p className="r-foot">{L("Ondra가 작업 기록과 대조했어요", "Ondra checked this against the task log")}</p>
      </div>
    </Check>
  );
}

const Check = styled.div`
  ${demoBase()}
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 0.95fr) minmax(0, 1.05fr);
  gap: 16px;
  align-items: center;
  .dots { display: inline-flex; gap: 5px; margin-right: 4px; }
  .dots i { width: 9px; height: 9px; border-radius: 50%; background: var(--line-2); }
  .url { min-width: 0; overflow: hidden; text-overflow: ellipsis; font: 500 12.5px var(--mono); color: var(--ink-2); }
  .copy { padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-weight: 600; font-size: 11.5px; }
  .page { position: relative; height: 300px; background: #f6f7f9; color: #16171b; transition: filter 0.2s; }
  .page.flash { filter: brightness(1.25); }
  .login { position: absolute; left: 50%; top: 50%; display: grid; gap: 8px; width: 200px; transform: translate(-50%, -50%); padding: 20px; border-radius: 12px; background: #fff; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.07), 0 10px 24px -12px rgb(0 0 0 / 0.2); font-size: 12.5px; }
  .login b { font-size: 15px; margin-bottom: 4px; }
  .field { padding: 7px 9px; border-radius: 7px; box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.12); color: #5d6169; }
  .go { margin-top: 4px; padding: 8px; border-radius: 7px; background: #1f6fd8; color: #fff; text-align: center; font-weight: 600; transition: transform 0.1s; }
  .go.pressed { transform: scale(0.97); background: #1a61c2; }
  .cursor { position: absolute; width: 20px; height: 20px; filter: drop-shadow(0 1px 1px rgb(0 0 0 / 0.3)); }
  .cursor path { fill: #111; stroke: #fff; stroke-width: 1.2; stroke-linejoin: round; }
  .dash { padding: 20px 22px; display: grid; gap: 14px; }
  .dash b { font-size: 18px; }
  .kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
  .kpis span { display: grid; padding: 10px 12px; border-radius: 10px; background: #fff; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.06); font-weight: 700; font-size: 16px; }
  .kpis i { font-style: normal; font-weight: 500; font-size: 11px; color: #7a7e86; }
  .chart { width: 100%; height: 110px; border-radius: 10px; background: #fff; box-shadow: 0 0 0 1px rgb(0 0 0 / 0.06); }
  .chart .area { fill: rgb(31 111 216 / 0.1); }
  .chart .line { fill: none; stroke: #1f6fd8; stroke-width: 2; vector-effect: non-scaling-stroke; }
  .report { padding: 18px; border-radius: 12px; background: var(--win); box-shadow: var(--win-shadow); }
  .r-top { display: flex; align-items: center; gap: 9px; }
  .r-top b { font-weight: 600; }
  .r-say { margin: 12px 0 14px; padding-left: 12px; color: var(--ink-2); font-size: 13.5px; box-shadow: inset 1px 0 0 var(--line-2); }
  .report ul { display: grid; gap: 4px; }
  .report li { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 9px; background: var(--sunk); font-size: 12.5px; }
  .report li.miss { background: var(--amber-soft); }
  .mk { display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; background: var(--ok); color: #fff; }
  .mk .ico { width: 11px; height: 11px; stroke-width: 2.6; }
  .miss .mk { background: none; box-shadow: inset 0 0 0 1.6px var(--amber); }
  .k { color: var(--ink-3); }
  .report code, .report .v { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .report .v { font-size: 12.5px; }
  .r { color: var(--ok); font-weight: 600; font-size: 12px; white-space: nowrap; }
  .miss .r { color: var(--amber); }
  .r-foot { margin-top: 12px; color: var(--ink-3); font-size: 12px; }
  @media (max-width: 760px) {
    grid-template-columns: 1fr;
    .page { height: 260px; }
  }
  @media (max-width: 640px) {
    .copy { font-size: 12px; }
    .dash { padding: 16px; gap: 12px; }
    .dash b { font-size: 17px; }
    .kpis span { padding: 9px 10px; font-size: 15px; white-space: nowrap; }
    .kpis i { font-size: 12px; }
    .chart { height: 96px; }
    .report { padding: 16px 14px; }
  }
`;

export function RemoteDemo() {
  const L = useL();
  const [ref, t] = useLoop(6, 2);
  const packets = [0, 1, 2].map((i) => ((t / 2 + i / 3) % 1));
  const back = [0, 1].map((i) => ((t / 2.4 + i / 2) % 1));
  return (
    <Remote ref={ref} aria-hidden="true">
      <div className="mac here">
        <div className="screen">
          <div className="side">
            <span className="s-h">{L("프로젝트", "Projects")}</span>
            <span className="s-row"><Icon name="folder" />blog</span>
            <span className="s-row s-remote">
              <Icon name="desktop" />
              home-server
            </span>
            <span className="s-row s-task"><Status s="run" />{L("백업 스크립트 고치기", "Fix the backup script")}</span>
            <span className="s-row s-task"><Status s={t % 6 > 3 ? "ask" : "run"} />{L("로그 정리", "Clean up logs")}</span>
          </div>
        </div>
        <span className="base" />
        <p className="label"><b>MacBook</b> · {L("지금 들고 있는 Mac", "The Mac in your hands")}</p>
      </div>
      <div className="wire">
        <svg viewBox="0 0 200 40" preserveAspectRatio="none">
          <path d="M0 14 H200" className="line" />
          <path d="M0 26 H200" className="line" />
          {packets.map((p, i) => (
            <circle key={`a${i}`} cx={200 - p * 200} cy="14" r="2.6" className="pk" />
          ))}
          {back.map((p, i) => (
            <circle key={`b${i}`} cx={p * 200} cy="26" r="2.6" className="pk pk-2" />
          ))}
        </svg>
        <span className="lock">
          <Icon name="lock" />
          {L("종단간 암호화", "End-to-end encrypted")}
        </span>
      </div>
      <div className="mac there">
        <div className="screen dark">
          <pre>
            {`${L("백업 스크립트 고치기", "Fix the backup script")}
› ${L("읽는 중", "reading")} backup.sh
› ${L("고치는 중", "editing")} backup.sh
› ${L("돌려 보는 중", "running")} ./backup.sh
✓ ${L("백업 3개 확인", "3 backups verified")}`
              .split("\n")
              .slice(0, 2 + Math.floor((t % 6) / 1.3))
              .join("\n")}
          </pre>
        </div>
        <span className="stand" />
        <p className="label"><b>Mac mini</b> · {L("책상 위, 파일과 계정이 있는 곳", "On the desk, where the files live")}</p>
      </div>
    </Remote>
  );
}

const Remote = styled.div`
  ${demoBase()}
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(120px, 0.5fr) minmax(0, 1fr);
  align-items: center;
  gap: 8px;
  .mac { display: grid; justify-items: center; }
  .screen { width: 100%; aspect-ratio: 1.55; border-radius: 12px; background: var(--win); box-shadow: var(--win-shadow); overflow: hidden; }
  .here .screen { border: 6px solid #1b1c20; border-bottom-width: 9px; }
  .base { width: 114%; height: 9px; margin-top: -1px; border-radius: 0 0 10px 10px; background: linear-gradient(180deg, #c9ccd2, #a5a9b1); }
  [data-scheme="dark"] & .base { background: linear-gradient(180deg, #45484f, #2a2c31); }
  .stand { width: 18%; height: 22px; background: linear-gradient(90deg, #b7bbc3, #d7dae0, #b7bbc3); clip-path: polygon(20% 0, 80% 0, 100% 100%, 0 100%); }
  [data-scheme="dark"] & .stand { background: linear-gradient(90deg, #2e3036, #4a4d55, #2e3036); }
  .label { margin-top: 14px; color: var(--ink-2); font-size: 13px; text-align: center; }
  .label b { color: var(--ink); font-weight: 600; }
  .side { display: grid; gap: 2px; padding: 12px; font-size: 12px; }
  .s-h { color: var(--ink-3); font-size: 11px; margin-bottom: 4px; }
  .s-row { display: flex; align-items: center; gap: 7px; padding: 5px 6px; border-radius: 7px; white-space: nowrap; overflow: hidden; }
  .s-row .ico { width: 14px; height: 14px; color: var(--ink-2); }
  .s-row em { margin-left: auto; font-style: normal; font-size: 10.5px; color: var(--accent); background: var(--accent-soft); padding: 1px 6px; border-radius: 999px; }
  .s-remote { background: var(--host-soft); color: var(--host); font-weight: 600; }
  .s-remote .ico { color: var(--host); }
  .s-task { padding-left: 18px; color: var(--ink-2); }
  .s-task .st { width: 12px; height: 12px; }
  .dark { background: #0f1013; }
  pre { margin: 0; padding: 14px; color: #c9ccd3; font-size: 11.5px; line-height: 1.7; white-space: pre-wrap; }
  .wire { position: relative; display: grid; place-items: center; height: 100px; margin-top: -40px; }
  .wire svg { width: 100%; height: 40px; }
  .line { stroke: var(--line-2); stroke-width: 1.5; stroke-dasharray: 3 4; fill: none; vector-effect: non-scaling-stroke; }
  .pk { fill: var(--host); }
  .pk-2 { fill: var(--ok); }
  .lock { position: absolute; bottom: 0; display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: 999px; background: var(--surface); box-shadow: inset 0 0 0 1px var(--line); color: var(--ink-2); font-size: 11.5px; white-space: nowrap; }
  .lock .ico { width: 13px; height: 13px; }
  @media (max-width: 760px) {
    grid-template-columns: 1fr;
    gap: 0;
    .screen { width: 88%; }
    .base { width: 96%; }
    .wire { height: 120px; margin: 4px 0; }
    .wire > svg { position: absolute; left: 50%; top: 50%; width: 120px; height: 40px; transform: translate(-50%, -50%) rotate(90deg); }
    .lock { bottom: auto; }
  }
  @media (max-width: 640px) {
    .side { font-size: 13px; }
    .s-h { font-size: 12px; }
    pre { font-size: 12.5px; }
    .lock { padding: 4px 12px; font-size: 12.5px; }
  }
`;
