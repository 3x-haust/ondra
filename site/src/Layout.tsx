import { AnimatePresence, motion } from "motion/react";
import { useEffect, type ReactNode } from "react";
import styled, { createGlobalStyle } from "styled-components";

import { fonts, Link, SiteFooter, useRoute, usePrefs } from "@axolotl/kit";

import { hit, ondra, ondraCss } from "./design";
import { GITHUB, Wordmark, useL, useLang, useScheme } from "./graphics";

function useInitialHash() {
  useEffect(() => {
    const hash = useRoute.getState().hash;
    if (hash.length > 1 && history.state?.y == null) requestAnimationFrame(() => document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView());
  }, []);
}

export type Counts = { run: number; ask: number; done: number };

function Chip({ kind, n, label }: { kind: "run" | "ask" | "done"; n: number; label: string }) {
  return (
    <span className={`chip chip-${kind}`}>
      <i className="chip-dot" />
      {label}
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.b key={n} initial={{ y: 8, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -8, opacity: 0 }} transition={{ duration: 0.25 }}>
          {n}
        </motion.b>
      </AnimatePresence>
    </span>
  );
}

export function OndraLayout({ children, counts }: { children: ReactNode; counts: Counts }) {
  const scheme = useScheme();
  const lang = useLang();
  const L = useL();
  const setLang = usePrefs((s) => s.setLang);
  const other = lang === "ko" ? "en" : "ko";
  useInitialHash();

  return (
    <Root data-scheme={scheme} data-lang={lang}>
      <PageStyle $scheme={scheme} $lang={lang} />
      <Link className="skip" href="#main">
        {L("본문 바로가기", "Skip to content")}
      </Link>
      <header className="top">
        <div className="top-in">
          <Link className="brand" href="/ondra">
            <Wordmark />
          </Link>
          <div className="chips" aria-hidden="true">
            <span className="seg">
              <span className="seg-on">{L("캔버스", "Canvas")}</span>
            </span>
            <Chip kind="run" n={counts.run} label={L("진행 중", "Running")} />
            <Chip kind="ask" n={counts.ask} label={L("응답 필요", "Needs you")} />
            <Chip kind="done" n={counts.done} label={L("완료", "Done")} />
          </div>
          <nav className="nav" aria-label={L("사이트", "Site")}>
            <Link className="nav-x" href="/ondra#features">
              {L("기능", "Features")}
            </Link>
            <Link className="nav-x" href="/ondra#faq">
              {L("자주 묻는 질문", "FAQ")}
            </Link>
            <a className="nav-x" href={GITHUB}>
              GitHub
            </a>
            <button type="button" className="lang" lang={other} onClick={() => setLang(other)}>
              {lang === "ko" ? "EN" : "한국어"}
            </button>
            <Link className="btn btn-dark btn-sm" href="/ondra#download">
              {L("다운로드", "Download")}
            </Link>
          </nav>
        </div>
      </header>
      <main id="main">{children}</main>
      <SiteFooter
        lang={lang}
        width={1256}
        brand={
          <Link className="foot-brand" href="/ondra" aria-label="Ondra">
            <Wordmark />
          </Link>
        }
        line={L("에이전트 탭은 이제 닫아도 돼요.", "Stop babysitting your agents.")}
        nav={
          <>
            <Link href="/ondra#features">{L("기능", "Features")}</Link>
            <Link href="/ondra#faq">{L("자주 묻는 질문", "FAQ")}</Link>
            <a href={`${GITHUB}/releases`}>{L("릴리스 노트", "Releases")}</a>
            <a href={GITHUB}>{L("소스 코드", "Source code")}</a>
            <button type="button" lang={other} onClick={() => setLang(other)}>
              {lang === "ko" ? "English" : "한국어"}
            </button>
          </>
        }
        aside={<Link href="/">{L("아홀로틀이 만들어요", "Made by Axolotl")}</Link>}
      />
    </Root>
  );
}

const PageStyle = createGlobalStyle<{ $scheme: "light" | "dark"; $lang: "ko" | "en" }>`
  html, body { overflow-x: clip; }
  html body {
    background-color: ${(p) => ondra[p.$scheme].page};
    background-image: radial-gradient(${(p) => ondra[p.$scheme].dot} 1px, transparent 1.2px);
    background-size: 22px 22px;
    background-position: -11px -11px;
    color: ${(p) => ondra[p.$scheme].ink};
    font: 16px/1.55 ${fonts.text};
    text-rendering: optimizeLegibility;
    word-break: ${(p) => (p.$lang === "ko" ? "keep-all" : "normal")};
    overflow-wrap: ${(p) => (p.$lang === "ko" ? "anywhere" : "normal")};
  }
`;

const Root = styled.div`
  ${ondraCss}

  color: var(--ink);
  font: 16px/1.55 var(--font);
  text-rendering: optimizeLegibility;

  h1, h2, h3 { margin: 0; font-weight: 600; text-wrap: balance; }
  p { margin: 0; text-wrap: pretty; }
  a { color: inherit; text-decoration: underline; }
  a:focus-visible, summary:focus-visible, button:focus-visible { outline: 2px solid var(--accent-2); outline-offset: 3px; border-radius: 8px; }
  strong, b { font-weight: 600; }
  ul, ol { margin: 0; padding: 0; list-style: none; }
  code, pre { font-family: var(--mono); }
  img, video { display: block; max-width: 100%; height: auto; }
  button { font: inherit; color: inherit; }

  .skip { position: absolute; left: -999px; top: 8px; background: var(--ink); color: var(--page); padding: 8px 12px; border-radius: 8px; z-index: 10; }
  .skip:focus { left: 8px; }

  .top { position: sticky; top: 0; z-index: 20; background: color-mix(in srgb, var(--page) 86%, transparent); backdrop-filter: saturate(1.4) blur(14px); -webkit-backdrop-filter: saturate(1.4) blur(14px); box-shadow: 0 1px 0 var(--line); }
  .top-in { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 16px; max-width: 1360px; height: 60px; margin: 0 auto; padding: 0 28px; }
  .top-in .nav { justify-self: end; }
  .chips { display: flex; align-items: center; gap: 14px; font-size: 13.5px; color: var(--ink-2); white-space: nowrap; }
  .seg { display: inline-flex; padding: 3px; border-radius: 9px; background: var(--btn); box-shadow: inset 0 0 0 1px var(--line); margin-right: 2px; }
  .seg-on { padding: 3px 10px; border-radius: 7px; background: var(--surface); color: var(--ink); font-weight: 600; box-shadow: 0 0 0 1px var(--line), 0 1px 2px rgb(0 0 0 / 0.05); }
  .chip { display: inline-flex; align-items: center; gap: 6px; }
  .chip b { display: inline-block; min-width: 0.7em; color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
  .chip-dot { width: 12px; height: 12px; border-radius: 50%; box-shadow: inset 0 0 0 1.6px currentColor; }
  .chip-run .chip-dot { color: var(--live); background: linear-gradient(90deg, transparent 50%, var(--live) 50%); }
  .chip-ask .chip-dot { color: var(--amber); background: radial-gradient(var(--amber) 32%, transparent 36%); }
  .chip-done .chip-dot { color: var(--ok); background: var(--ok); }
  .brand { display: inline-flex; color: var(--ink); }
  .wordmark { display: block; height: 24px; width: auto; }
  .nav { display: flex; align-items: center; gap: 2px; }
  .nav a:not(.btn), .nav .lang { text-decoration: none; font-size: 14.5px; padding: 6px 11px; border-radius: 9px; color: var(--ink-2); }
  .nav .lang { margin: 0; border: 0; background: none; font-family: inherit; font-weight: inherit; line-height: inherit; cursor: pointer; }
  .nav a:not(.btn):hover, .nav .lang:hover { color: var(--ink); background: var(--btn); }
  .nav .btn { margin-left: 10px; }

  .btn { display: inline-flex; align-items: center; gap: 8px; height: 42px; padding: 0 18px; border: 0; border-radius: 10px; background: var(--btn); color: var(--ink); font-size: 15px; font-weight: 600; text-decoration: none; white-space: nowrap; cursor: pointer; transition: background 0.15s; }
  .btn:hover { background: var(--btn-hover); }
  .btn-dark { background: var(--ink); color: var(--page); }
  .btn-line { background: var(--surface); box-shadow: inset 0 0 0 1px var(--line-2); }
  .btn-line:hover { background: var(--btn); }
  .btn-dark:hover { background: color-mix(in srgb, var(--ink) 85%, var(--panel)); }
  .btn-blue { background: var(--accent); color: #fff; }
  .btn-blue:hover { background: color-mix(in srgb, var(--accent) 88%, #000); }
  .btn-sm { height: 34px; padding: 0 15px; font-size: 14px; }
  .btn-lg { height: 48px; padding: 0 22px; font-size: 16.5px; }
  .btn-ico { width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .btn .logo { width: 17px; height: 17px; fill: currentColor; margin-top: -2px; }
  .cta { display: flex; flex-wrap: wrap; gap: 8px; }

  main { max-width: 1360px; margin: 0 auto; padding: 0 28px; isolation: isolate; }

  .appicon { display: grid; place-items: center; width: 64px; height: 64px; border-radius: 22.5%; background: #16171b; color: #fff; box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.1), 0 10px 24px -10px rgb(16 21 40 / 0.45); }
  .appicon .mark { width: 62%; height: 62%; }

  .block { max-width: 1200px; margin: 0 auto; padding: clamp(80px, 10vw, 150px) 32px; }
  .block h2, .feature h2 { font-family: var(--display); font-size: clamp(32px, 3.6vw, 52px); line-height: 1.1; letter-spacing: -0.035em; font-weight: 650; }
  &[data-lang="ko"] .block h2, &[data-lang="ko"] .feature h2 { line-height: 1.25; letter-spacing: -0.025em; }
  .eyebrow { margin-bottom: 14px; font: 500 12.5px var(--mono); color: var(--ink-3); }
  .lede { margin-top: 24px; color: var(--ink-2); font-size: 18px; max-width: 27em; }

  .ico { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; flex: none; }

  @media (max-width: 1180px) {
    .chips .seg, .chips .chip-done { display: none; }
  }
  @media (max-width: 960px) {
    .top-in { padding: 0 20px; grid-template-columns: auto 1fr auto; }
    .nav .nav-x { display: none; }
    .chips { justify-self: center; gap: 10px; font-size: 12.5px; }
    .block { padding-left: 24px; padding-right: 24px; }
  }
  @media (max-width: 640px) {
    main { padding: 0 14px; }
    .chips { display: none; }
    .top-in { grid-template-columns: auto 1fr; }
    .nav .lang { display: none; }
    .top-in { padding: 0 max(14px, env(safe-area-inset-right)) 0 max(14px, env(safe-area-inset-left)); }
    .wordmark { height: 21px; }
    .brand { ${hit(4)} }
    .nav .btn { ${hit(0)} }
    .block { padding: 72px 16px; }
    .lede { font-size: 17px; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; }
  }
`;
