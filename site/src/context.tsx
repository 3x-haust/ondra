import styled from "styled-components";

import { demoBase, ease, span, useLoop } from "./demos";
import { Icon, useL } from "./graphics";

export const CONTEXT = { before: 122, after: 30, card: 0.8, cached: 96.8, handoffs: 46 };

const CALLS = 16;
const GROW = 3;
const PASS = 1.7;
const LEAD = 0.3;
const LAST = 11;
const LENGTH = 15;
const wobble = [0, 0.4, -0.3, 0.5, 0.1, -0.5, 0.3, 0.6, -0.2, 0.2, -0.4, 0.5, 0, 0.3, -0.3, 0];

const sizeAt = (i: number) => {
  const x = i / (CALLS - 1);
  return CONTEXT.before * (CONTEXT.after / CONTEXT.before + (1 - CONTEXT.after / CONTEXT.before) * Math.pow(x, 0.92)) + wobble[i] * 5;
};
const bars = [0, 1, 2].flatMap((session) => Array.from({ length: session === 2 ? LAST : CALLS }, (_, i) => ({ session, i, size: sizeAt(i), start: LEAD + session * (GROW + PASS) + (i / CALLS) * GROW })));
const TOP = CONTEXT.before * 1.06;

export function ContextDemo() {
  const L = useL();
  const [ref, t] = useLoop(LENGTH, LENGTH - 0.5);
  const session = t < LEAD + GROW + PASS ? 0 : t < LEAD + 2 * (GROW + PASS) ? 1 : 2;
  const into = t - LEAD - session * (GROW + PASS);
  const passing = session < 2 ? span(into, GROW, GROW + PASS) : 0;
  const shown = bars.filter((b) => b.start <= t).length;
  const current = shown ? bars[shown - 1].size : CONTEXT.after;
  const count = passing > 0 ? CONTEXT.before + (CONTEXT.after - CONTEXT.before) * ease(span(passing, 0.45, 0.95)) : Math.min(CONTEXT.before, Math.max(CONTEXT.after, current));
  const card = passing > 0 ? session : session - 1;
  const write = passing > 0 ? span(passing, 0, 0.45) : 1;
  const cards = [
    [
      [L("한 일", "Done"), L("router.ts에서 이동 경로를 고쳤어요", "Fixed the redirect in router.ts")],
      [L("알아낸 것", "Found"), L("세션 쿠키가 늦게 저장돼요", "The session cookie is saved late")],
      [L("다음", "Next"), L("쿠키 저장을 기다렸다가 이동하기", "Wait for the cookie, then redirect")],
    ],
    [
      [L("한 일", "Done"), L("쿠키를 저장한 뒤에 이동해요", "It redirects after the cookie is saved")],
      [L("알아낸 것", "Found"), L("테스트 24개가 통과했어요", "24 tests pass")],
      [L("다음", "Next"), L("앱에서 직접 로그인해 보기", "Sign in once in the app")],
    ],
  ];
  const rows = cards[Math.max(card, 0)];
  return (
    <Box ref={ref} aria-hidden="true">
      <div className="tally">
        <p className="count">
          {Math.round(count)}
          <small>K</small>
        </p>
        <p className="who">
          <b>{L(`세션 ${session + 1}`, `Session ${session + 1}`)}</b>
          {passing > 0 ? L("새 세션으로 넘기는 중", "Handing off") : L("컨텍스트 토큰", "tokens in context")}
        </p>
      </div>
      <div className="plot">
        {[0, 1, 2].map((s) => (
          <div key={s} className={s < session ? "run past" : "run"}>
            {Array.from({ length: CALLS }, (_, i) => {
              const b = bars.find((x) => x.session === s && x.i === i);
              const on = b && b.start <= t;
              return (
                <i key={i} style={{ height: on ? `${(b.size / TOP) * 100}%` : 0 }}>
                  <u style={{ height: i ? "3.2%" : "19%" }} />
                </i>
              );
            })}
          </div>
        ))}
      </div>
      <div className={passing > 0 ? "card live" : "card"}>
        <p className="card-top">
          <Icon name="repeat" />
          <b>{L("인계 카드", "Handoff card")}</b>
          <span>{L(`약 ${CONTEXT.card}K`, `about ${CONTEXT.card}K`)}</span>
        </p>
        <dl>
          {rows.map(([k, v], i) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd style={{ clipPath: `inset(0 ${card < 0 ? 100 : (1 - span(write, i / 3, (i + 1) / 3)) * 100}% 0 0)` }}>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="cache">
        <p>
          <span><i className="old" />{L("캐시에서 다시 씀", "Reused from cache")} <b>{CONTEXT.cached}%</b></span>
          <span><i className="new" />{L("새로 읽음", "Read fresh")} <b>{(100 - CONTEXT.cached).toFixed(1)}%</b></span>
        </p>
        <div className="split">
          <i className="old" style={{ width: `${CONTEXT.cached}%` }} />
          <i className="new" />
        </div>
      </div>
    </Box>
  );
}

const Box = styled.div`
  ${demoBase()}
  --old: color-mix(in srgb, var(--accent) 24%, var(--win));
  display: grid;
  gap: 18px;
  .tally { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; }
  .count { font-family: var(--display); font-size: clamp(64px, 7.5vw, 104px); line-height: 0.9; letter-spacing: -0.045em; font-weight: 700; font-variant-numeric: tabular-nums; }
  .count small { margin-left: 4px; font-size: 0.38em; letter-spacing: 0; font-weight: 600; color: var(--ink-3); }
  .who { display: grid; justify-items: end; gap: 2px; color: var(--ink-2); font-size: 13.5px; white-space: nowrap; }
  .who b { color: var(--ink); font-size: 14.5px; font-weight: 600; }
  .plot { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; height: 168px; border-bottom: 1px solid var(--line-2); }
  .run { display: flex; align-items: flex-end; gap: 2px; height: 100%; transition: opacity 0.5s; }
  .run.past { opacity: 0.5; }
  .run i { position: relative; flex: 1; min-width: 0; border-radius: 2px 2px 0 0; background: var(--old); overflow: hidden; transition: height 0.28s cubic-bezier(0.22, 1, 0.36, 1); }
  .run u { position: absolute; inset: 0 0 auto; min-height: 2px; background: var(--accent); }
  .card { border-radius: 12px; background: var(--win); box-shadow: 0 0 0 1px var(--line), var(--node-shadow); transition: box-shadow 0.3s; }
  .card.live { box-shadow: 0 0 0 1.5px var(--accent), var(--node-shadow); }
  .card-top { display: flex; align-items: center; gap: 8px; padding: 12px 16px 0; }
  .card-top .ico { width: 16px; height: 16px; color: var(--ink-2); }
  .card.live .ico { color: var(--accent); }
  .card-top b { flex: 1; font-weight: 600; }
  .card-top span { color: var(--ink-3); font-size: 12.5px; font-variant-numeric: tabular-nums; }
  dl { display: grid; gap: 5px; padding: 9px 16px 14px; font-size: 13.5px; }
  dl div { display: grid; grid-template-columns: 68px minmax(0, 1fr); gap: 8px; }
  dt { color: var(--ink-3); }
  dd { margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cache { display: grid; gap: 9px; }
  .cache p { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 16px; color: var(--ink-2); font-size: 13.5px; }
  .cache span { display: inline-flex; align-items: center; gap: 6px; }
  .cache b { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
  .cache span i { width: 9px; height: 9px; border-radius: 2px; }
  .cache .old { background: var(--old); }
  .cache .new { background: var(--accent); }
  .split { display: flex; gap: 2px; height: 12px; border-radius: 4px; overflow: hidden; }
  .split .new { flex: 1; }
  @media (max-width: 640px) {
    .plot { height: 124px; gap: 8px; }
    .run { gap: 1px; }
    dl div { grid-template-columns: 60px minmax(0, 1fr); }
  }
  @media (prefers-reduced-motion: reduce) {
    .run, .run i, .card { transition: none; }
  }
`;
