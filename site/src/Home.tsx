import { motion, useInView, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import styled from "styled-components";

import { Link, ease, motionPresets, trackFilm } from "@axolotl/kit";

import { Branch, Node, StageProvider, Status, nodeCss, statusCss, useStage } from "./canvas";
import { CONTEXT, ContextDemo } from "./context";
import { AskDemo, CheckDemo, RemoteDemo, SplitDemo } from "./demos";
import { hit } from "./design";
import { Apple, GITHUB, GitHubLogo, Icon, Linux, Mark, RELEASES, Windows, Wordmark, useL, useLang, useScheme, type GlyphName } from "./graphics";
import { OndraLayout, type Counts } from "./Layout";
import { app, shots, type ShotName } from "./shots";

const { rise, enter, item } = motionPresets;
const FILM = "/projects/ondra/film";

const stages: Counts[] = [
  { run: 3, ask: 1, done: 2 },
  { run: 3, ask: 0, done: 0 },
  { run: 2, ask: 1, done: 0 },
  { run: 2, ask: 0, done: 1 },
  { run: 3, ask: 0, done: 1 },
  { run: 1, ask: 0, done: 4 },
  { run: 0, ask: 0, done: 6 },
];

export function OndraHome() {
  const [stage, setStage] = useState(0);
  const set = useCallback((i: number) => setStage(i), []);
  return (
    <StageProvider value={set}>
      <OndraLayout counts={stages[stage]}>
        <Page>
          <HeroSection />
          <Tree>
            <MainNode />
            <SplitBranch />
            <AskBranch />
            <CheckBranch />
            <RemoteBranch />
            <ResultsBranch />
            <ContextBranch />
            <BenchBranch />
            <DownloadBranch />
          </Tree>
          <FaqSection />
          <EndingSection />
        </Page>
      </OndraLayout>
    </StageProvider>
  );
}

const Page = styled.div`
  ${statusCss}
  ${nodeCss}
  padding-bottom: 24px;
`;

type Asset = { name: string; browser_download_url: string };
type Release = { tag_name: string; assets: Asset[] };

let releaseCache: Promise<Release | null> | null = null;
function fetchRelease() {
  releaseCache ??= fetch("https://api.github.com/repos/3x-haust/ondra/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
    .then((r) => (r.ok ? (r.json() as Promise<Release>) : null))
    .catch(() => null);
  return releaseCache;
}

function useDownloads() {
  const [rel, setRel] = useState<Release | null>(null);
  useEffect(() => {
    let live = true;
    fetchRelease().then((r) => live && setRel(r));
    return () => {
      live = false;
    };
  }, []);
  const find = (re: RegExp) => rel?.assets.find((a) => re.test(a.name))?.browser_download_url ?? RELEASES;
  return {
    version: rel?.tag_name,
    mac: find(/_aarch64\.dmg$/),
    win: find(/_x64-setup\.exe$/),
    deb: find(/_amd64\.deb$/),
    rpm: find(/\.x86_64\.rpm$/),
  };
}

function DownIcon() {
  return (
    <svg className="btn-ico" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.5v10M3.5 8 8 12.5 12.5 8" />
    </svg>
  );
}

function HeroSection() {
  const L = useL();
  const lang = useLang();
  const dl = useDownloads();
  const ref = useStage(0);
  const video = useRef<HTMLVideoElement>(null);
  const visible = useInView(video);
  const reduced = useReducedMotion();
  const [sound, setSound] = useState(false);
  const watch = () => {
    const v = video.current;
    if (!v) return;
    v.muted = false;
    v.loop = false;
    v.currentTime = 0;
    v.controls = true;
    void v.play();
    setSound(true);
    trackFilm("play");
  };
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.muted = true;
    v.loop = true;
    v.controls = false;
    setSound(false);
  }, [lang]);
  useEffect(() => {
    const v = video.current;
    if (!v || sound) return;
    if (visible && !reduced) void v.play().catch(() => {});
    else v.pause();
  }, [lang, visible, reduced, sound]);

  return (
    <Hero ref={ref as React.RefObject<HTMLElement>} aria-labelledby="hero-title">
      <motion.div className="hero-copy" {...enter(0)}>
        <h1 id="hero-title">
          {L("여러 에이전트를", "One chat for")}
          <br />
          {L("채팅 하나로.", "all your agents.")}<span className="cursor" aria-hidden="true" />
        </h1>
        <p className="sub">{L("할 일을 한 번만 적어 주세요. Ondra가 일을 나눠 동시에 진행하고, 내가 결정할 때만 물어봐요.", "Describe the job once. Ondra splits it into tasks, runs them in parallel and asks when it needs a decision.")}</p>
        <div className="cta">
          <a className="btn btn-dark btn-lg" href={dl.mac} data-download="mac">
            <Apple />
            {L("Mac용 다운로드", "Download for Mac")}
          </a>
          <a className="btn btn-line btn-lg" href={GITHUB}>
            <GitHubLogo />
            GitHub
          </a>
        </div>
        <p className="meta">
          {L("무료 · MIT 오픈소스 · ", "Free · MIT open source · ")}
          <Link href="#download">Windows · Linux</Link>
        </p>
      </motion.div>
      <motion.div className="hero-film" {...enter(1)}>
        <Node icon="play" title={L("소개 영상", "Intro film")} meta={L("영상 속 화면은 모두 실제 앱", "Every screen is the real app")} className="film-node">
          <div className="film">
            <video
              key={lang}
              ref={video}
              src={`${FILM}/ondra-film-${lang}.mp4`}
              poster={`${FILM}/ondra-film-${lang}-poster.jpg`}
              muted
              loop
              playsInline
              preload="none"
              aria-label={L("Ondra 소개 영상", "Ondra intro film")}
              onEnded={() => trackFilm("complete")}
            />
            {!sound && (
              <button type="button" className="watch" onClick={watch}>
                <Icon name="sound" className="watch-ico" />
                {L("소리 켜고 처음부터", "Watch with sound")}
              </button>
            )}
          </div>
        </Node>
      </motion.div>
    </Hero>
  );
}

const Hero = styled.section`
  padding: clamp(56px,6vw,104px) 0 clamp(56px,7vw,112px);
  .hero-copy {
    display: grid; grid-template-columns: minmax(0,1.25fr) 1fr; align-items: center;
    column-gap: 4vw; margin-bottom: clamp(38px,4vw,68px);
  }
  h1 { grid-row: span 3; font: 660 clamp(52px,5.4vw,82px)/1.02 var(--display); letter-spacing: -.06em; }
  [data-lang="ko"] & h1 { line-height: 1.15; }
  .cursor { display: inline-block; vertical-align: -.08em; height: 1em; width: .055em; margin-left: .09em; background: var(--accent); }
  .sub { max-width: 30em; color: var(--ink-2); font-size: clamp(17px,1.32vw,20px); line-height: 1.55; text-wrap: pretty; }
  .cta { margin-top: 22px; }
  .meta { margin-top: 12px; color: var(--ink-2); font-size: 14px; }
  .meta a { text-underline-offset: 3px; }
  .hero-film { max-width: 1100px; margin: auto; }
  .film-node { overflow: hidden; }
  .film-node .node-body { border-top: 1px solid var(--line); }
  .film { position: relative; aspect-ratio: 16 / 9; background: #000; }
  .film video { width: 100%; height: 100%; object-fit: cover; }
  .watch { position: absolute; left: 14px; bottom: 14px; display: inline-flex; align-items: center; gap: 8px; height: 36px; padding: 0 14px 0 11px; border: 0; border-radius: 9px; background: rgb(255 255 255 / 0.9); color: #18181b; font-size: 13.5px; font-weight: 600; cursor: pointer; -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px); box-shadow: 0 4px 16px -6px rgb(0 0 0 / 0.4); transition: background 0.15s, transform 0.15s; }
  .watch:hover { background: #fff; transform: translateY(-1px); }
  .watch-ico { width: 17px; height: 17px; }
  @media (max-width: 960px) {
    .hero-copy { grid-template-columns: 1fr; padding-inline: 1vw; }
    h1 { grid-row: auto; font-size: clamp(35px,8.6vw,64px); margin-bottom: 20px; }
    .sub { max-width: 38em; }
  }
  @media (max-width: 640px) {
    padding-top: 46px;
    .sub { font-size: 16.5px; }
    .meta a { ${hit(6)} }
    .watch { left: 10px; bottom: 10px; height: 32px; font-size: 12.5px; ${hit(6, false)} }
  }
`;

const Tree = styled.div`
  position: relative;
  padding-bottom: 24px;
`;

function MainNode() {
  const L = useL();
  return (
    <MainBox {...rise}>
      <Node icon="chat" title={L("메인", "Main")} meta={L("모든 일을 말하는 대화 하나", "One chat for all your work")} className="main-node">
        <div className="talk">
          <p className="me">
            {L(
              "요즘 에이전트를 탭 열 개에 띄워 놓고 일하는데, 정작 내 시간은 탭을 하나씩 열어 보며 “끝났나? 나한테 뭐 물어봤나?” 확인하는 데 다 가.",
              "I run agents in ten tabs, and my day goes to opening each one to see whether it finished or is waiting on me.",
            )}
          </p>
          <div className="ai">
            <Mark className="ai-mark" />
            <p>
              {L("그건 일을 맡긴 게 아니라 지켜보는 거예요. 할 일은 여기 다 말해 주세요. 나눠서 동시에 하고, 정할 것만 물을게요.", "That's babysitting, not handing work off. Tell me everything here. I'll split it up, run it side by side, and only ask what's yours to decide.")}
            </p>
          </div>
        </div>
      </Node>
    </MainBox>
  );
}

const MainBox = styled(motion.div)`
  position: relative;
  z-index: 1;
  max-width: 720px;
  padding-top: 24px;
  .main-node .node-head { min-height: 52px; }
  .talk { display: grid; gap: 16px; padding: 20px; }
  .me { justify-self: end; max-width: 86%; padding: 12px 16px; border-radius: 14px; background: var(--sunk); font-size: 16px; line-height: 1.6; }
  .ai { display: grid; grid-template-columns: 20px 1fr; gap: 10px; font-size: 16px; line-height: 1.6; }
  .ai-mark { width: 18px; height: 18px; margin-top: 4px; color: var(--ink); }
`;

function Copy({ title, body, children }: { title: ReactNode; body: string; children?: ReactNode }) {
  return (
    <div className="copy">
      <h2>{title}</h2>
      <p className="lede">{body}</p>
      {children}
    </div>
  );
}

function Points({ items }: { items: [GlyphName, string, string][] }) {
  return (
    <ul className="points">
      {items.map(([g, b, s]) => (
        <li key={b}>
          <Icon name={g} />
          <span>
            <b>{b}</b> {s}
          </span>
        </li>
      ))}
    </ul>
  );
}

const Body = styled.div<{ $flip?: boolean }>`
  display: grid;
  grid-template-columns: ${(p) => (p.$flip ? "minmax(0, 1.25fr) minmax(0, 0.75fr)" : "minmax(0, 0.75fr) minmax(0, 1.25fr)")};
  gap: clamp(28px, 4vw, 56px);
  align-items: center;
  padding: clamp(24px, 3.4vw, 48px);
  .copy { order: ${(p) => (p.$flip ? 2 : 0)}; }
  h2 { font-family: var(--display); font-size: clamp(28px, 2.8vw, 42px); line-height: 1.12; letter-spacing: -0.035em; font-weight: 700; }
  [data-lang="ko"] & h2 { line-height: 1.28; letter-spacing: -0.025em; }
  .lede { margin-top: 18px; font-size: 16.5px; }
  .points { display: grid; gap: 10px; margin-top: 24px; color: var(--ink-2); font-size: 14.5px; }
  .points li { display: grid; grid-template-columns: 20px 1fr; gap: 8px; align-items: start; }
  .points .ico { width: 17px; height: 17px; margin-top: 2px; color: var(--ink-2); }
  .points b { color: var(--ink); font-weight: 600; }
  .demo { min-width: 0; padding: clamp(12px, 1.5vw, 24px); }
  @media (max-width: 1100px) {
    grid-template-columns: 1fr;
    .copy { order: 0; }
  }
  @media (max-width: 640px) {
    padding: 20px 16px;
    .points { font-size: 15px; }
    .demo { padding: 14px 10px; margin: 0 -6px; }
  }
`;

function SplitBranch() {
  const L = useL();
  return (
    <Branch stage={1} id="features" project="app" projectMeta={L("진행 중 2", "Running 2")} state="run" title={L("한 번 말하면 알아서 나눠요", "Say it once. It splits the work.")} meta={<><b>{L("진행 중", "Running")}</b> · {L("작업 3개", "3 tasks")}</>}>
      <Body>
        <Copy
          title={
            <>
              {L("한 번 말하면", "Say it once.")}
              <br />
              {L("알아서 나눠요.", "It splits the work.")}
            </>
          }
          body={L(
            "할 일을 한 줄로 적으면 메인이 작업으로 나눠 동시에 돌려요. 작업마다 자기 세션과 브라우저를 갖고, 원하면 자기 워크트리에서 일해요.",
            "One line becomes separate tasks that run side by side. Each has its own session and browser, and its own worktree if you want.",
          )}
        >
          <Points
            items={[
              ["folder", L("프로젝트마다 대화", "A chat per project"), L("거기서 맡긴 일은 그 폴더에서 돌아요.", "Work started there runs in that folder.")],
              ["repeat", L("이어가기", "Carry on"), L("긴 작업은 한 일과 다음 단계를 새 세션에 넘겨요.", "Long tasks hand their progress to a fresh session.")],
            ]}
          />
        </Copy>
        <div className="demo">
          <SplitDemo />
        </div>
      </Body>
    </Branch>
  );
}

function AskBranch() {
  const L = useL();
  return (
    <Branch stage={2} id="ask" project="blog" projectMeta={L("응답 필요 1", "Needs you 1")} state="ask" title={L("내가 정할 일만 물어봐요", "It asks only when it's your call")} meta={<><b>{L("응답 필요", "Needs you")}</b> · {L("2분째", "2 min")}</>}>
      <Body $flip>
        <Copy
          title={
            <>
              {L("내가 정할 일만", "It asks only")}
              <br />
              {L("물어봐요.", "when it's your call.")}
            </>
          }
          body={L(
            "의도나 취향이 필요한 순간에만 맥락과 선택지를 붙여 물어요. 숫자 하나 누르면 끝이고, 그동안 다른 작업은 멈추지 않아요.",
            "When your intent or taste matters, the question comes with context and numbered choices. Press 1 and it moves on. The other tasks never stop.",
          )}
        >
          <Points
            items={[
              ["memory", L("한 번 정한 건 기억해요.", "It remembers."), L("같은 질문에 같은 답을 하면 다음부턴 안 물어요.", "Answer the same way twice and it stops asking.")],
              ["merge", L("합칠지는 내가 정해요.", "You decide what merges."), L("바뀐 파일은 합치기, PR, 버리기 중에 골라요.", "Merge, open a PR, or throw it away.")],
            ]}
          />
        </Copy>
        <div className="demo">
          <AskDemo />
        </div>
      </Body>
    </Branch>
  );
}

function CheckBranch() {
  const L = useL();
  return (
    <Branch stage={3} id="check" project="app" projectMeta={L("완료 1", "Done 1")} state="done" title={L("끝났다고 하기 전에 직접 써 봐요", "Before it says done, it tries it")} meta={<><b>{L("완료", "Done")}</b> · {L("확인함", "checked")}</>}>
      <Body>
        <Copy
          title={
            <>
              {L("끝났다고 하기 전에", "Before it says done,")}
              <br />
              {L("직접 써 봐요.", "it tries it.")}
            </>
          }
          body={L(
            "앱을 고친 작업은 자기 앱 사본을 띄워서 직접 로그인하고 눌러 봐요. 본 건 스크린샷과 로그로 남기고, 못 본 건 “확인 못 함”이라고 따로 적어요.",
            "A task that changes your app starts its own copy, signs in and clicks through. What it saw is kept as screenshots and logs. What it couldn't check is marked “not checked”, not hidden.",
          )}
        >
          <Points
            items={[
              ["phone", L("모바일도", "Mobile too"), L("iOS 시뮬레이터와 Android 에뮬레이터에서 확인해요.", "It checks in the iOS Simulator and Android Emulator.")],
              ["cursor", L("Mac 앱도", "Mac apps too"), L("내 커서는 그대로 두고 뒤에서 앱을 써요.", "It uses apps in the background and leaves your cursor alone.")],
            ]}
          />
        </Copy>
        <div className="demo">
          <CheckDemo />
        </div>
      </Body>
    </Branch>
  );
}

function RemoteBranch() {
  const L = useL();
  return (
    <Branch stage={4} id="remote" project="home-server" projectIcon="desktop" projectMeta="Mac mini" projectState="host" state="host" title={L("책상 위 Mac의 일도 여기서 시켜요", "Your desk Mac, from right here")} meta={<><b>{L("다른 Mac", "Other Mac")}</b> · {L("종단간 암호화", "end-to-end encrypted")}</>}>
      <Body $flip>
        <Copy
          title={
            <>
              {L("책상 위 Mac의 일도", "Your desk Mac,")}
              <br />
              {L("여기서 시켜요.", "from right here.")}
            </>
          }
          body={L(
            "집에 있는 Mac mini를 링크 한 번으로 연결하면, 밖에서 노트북으로 그 Mac의 프로젝트에 일을 시킬 수 있어요. 작업은 그 Mac의 파일과 계정으로 돌고, 진행 상황과 질문은 지금 든 Mac으로 와요.",
            "Link your Mac mini once. From your laptop you can hand work to its projects. Tasks run there with its files and accounts, and the progress and questions come to the Mac in your hands.",
          )}
        >
          <Points items={[["lock", L("직접, 안 되면 릴레이로", "Direct, or through a relay"), L("어느 쪽이든 종단간 암호화예요.", "End-to-end encrypted either way.")]]} />
        </Copy>
        <div className="demo">
          <RemoteDemo />
        </div>
      </Body>
    </Branch>
  );
}

function Shot({ name, alt }: { name: ShotName; alt: string }) {
  const lang = useLang();
  return <img src={shots[name][lang]} width={1320} height={825} alt={alt} loading="lazy" decoding="async" />;
}

function ResultsBranch() {
  const L = useL();
  const lang = useLang();
  const scheme = useScheme();
  const cards: [ShotName, GlyphName, string, string][] = [
    ["browser", "globe", L("작업마다 자기 브라우저", "A browser per task"), L("로그인은 같이 쓰고, 비밀번호는 키체인이 넣어서 모델에는 안 보여요.", "Sign-ins are shared, and the Keychain types passwords so the model never sees them.")],
    ["research", "search", L("출처가 붙은 조사", "Research with sources"), L("질문을 나눠 원문을 읽고, 인용이 맞는지 확인해서 보고서와 PDF로 줘요.", "It splits the question, reads the sources, checks every quote, and hands you a report and a PDF.")],
    ["board", "shapes", L("말로 부족하면 그려서", "Drawn when words fall short"), L("단계별 그림, 차트, 다이어그램, 슬라이드로 설명해요.", "Step-by-step drawings, charts, diagrams and slides.")],
    ["3d", "shapes", L("돌려 보는 3D", "3D you can turn"), L("구조가 궁금하면 돌려 볼 수 있는 모델로 보여 줘요.", "When structure matters, it builds a model you can spin.")],
    ["devices", "phone", L("시뮬레이터와 에뮬레이터", "Simulators and emulators"), L("작업이 자기 기기를 만들어 앱을 확인하고 화면을 남겨요.", "Tasks make their own devices, check the app and keep the screens.")],
    ["memory", "memory", L("메모리", "Memory"), L("규칙, 취향, 배운 점을 남겨요. 규칙을 두 번 말하면 자동 검사로 만들어요.", "Rules, taste and lessons stay. Say a rule twice and it becomes an automatic check.")],
  ];
  const more: [GlyphName, string, string][] = [
    ["repeat", L("루틴", "Routines"), L("매일 하는 일은 채팅에서 바로 루틴으로", "Daily chores become routines, from the chat")],
    ["btw", "/btw", L("하던 일을 안 멈추고 옆에서 질문", "Side questions without stopping the task")],
    ["search", L("검색과 단축키", "Search and shortcuts"), L("작업, 메모리, 명령을 바로", "Jump to any task, memory or command")],
    ["bolt", L("훅", "Hooks"), L("원하는 순간에 셸 명령 실행", "Your own shell commands at any step")],
    ["folder", L("워크스페이스", "Workspaces"), L("회사와 개인의 계정·로그인 분리", "Work and personal kept apart")],
    ["pet", L("펫", "A pet"), L("일이 끝나면 기뻐하고, 답이 필요하면 불러요", "Cheers when work is done, calls when it needs you")],
  ];
  return (
    <Branch stage={5} project={L("결과물", "Results")} projectIcon="memory" projectMeta={L("12개", "12 items")} projectState="done" state="done" title={L("일을 끝까지 하는 데 필요한 건 다 있어요", "Everything a task needs to finish the job")} meta={<><b>{L("앱 화면 그대로", "Straight from the app")}</b></>}>
      <Results>
        <figure className="canvas-shot">
          <div className="canvas-frame">
            <img src={app[scheme][lang]} width={1440} height={900} alt={L("Ondra 캔버스: 메인, 프로젝트, 작업이 이어진 모습과 각 작업의 진행 상황", "The Ondra canvas: Main, projects and tasks, with each task's progress")} loading="lazy" decoding="async" />
          </div>
          <figcaption>{L("앱의 캔버스. 이 페이지가 이 화면을 닮았어요.", "The canvas in the app. This page is modelled on it.")}</figcaption>
        </figure>
        <ul className="cards">
          {cards.map(([name, glyph, title, body], i) => (
            <motion.li key={name} {...item(i % 3)}>
              <div className="node card">
                <div className="node-head">
                  <Icon name={glyph} className="ico node-ico" />
                  <span className="node-title">{title}</span>
                </div>
                <div className="frame">
                  <Shot name={name} alt={title} />
                </div>
              </div>
              <span>{body}</span>
            </motion.li>
          ))}
        </ul>
        <ul className="more" aria-label={L("그 밖에", "Also")}>
          {more.map(([g, t, b], i) => (
            <motion.li key={t} className="node" {...item(i)}>
              <Icon name={g} className="ico more-ico" />
              <span>
                <b>{t}</b>
                <i>{b}</i>
              </span>
            </motion.li>
          ))}
        </ul>
      </Results>
    </Branch>
  );
}

const Results = styled.div`
  display: grid;
  gap: 40px;
  padding: clamp(20px, 3vw, 40px);
  .canvas-shot { margin: 0; }
  .canvas-shot img { width: 100%; border-radius: 10px; box-shadow: 0 0 0 1px var(--line); }
  figcaption { margin-top: 10px; color: var(--ink-3); font-size: 13px; }
  .cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px 18px; }
  .cards li { display: grid; gap: 12px; align-content: start; }
  .card { overflow: hidden; }
  .card .node-head { min-height: 42px; padding: 0 14px; font-size: 14px; }
  .frame { aspect-ratio: 16 / 10; border-top: 1px solid var(--line); background: #0d0e10; overflow: hidden; }
  .frame img { width: 100%; height: 100%; object-fit: cover; object-position: left top; transition: transform 0.6s cubic-bezier(0.22, 1, 0.36, 1); }
  .cards li:hover .frame img { transform: scale(1.03); }
  .cards li > span { color: var(--ink-2); font-size: 14.5px; padding: 0 2px; }
  .more { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .more li { display: grid; grid-template-columns: 20px 1fr; gap: 10px; align-items: start; padding: 12px 14px; }
  .more-ico { width: 17px; height: 17px; margin-top: 2px; color: var(--ink-2); }
  .more b { display: block; font-size: 14.5px; font-weight: 600; }
  .more i { display: block; font-style: normal; color: var(--ink-2); font-size: 13.5px; }
  @media (max-width: 1100px) {
    .cards, .more { grid-template-columns: repeat(2, 1fr); }
  }
  @media (max-width: 640px) {
    padding: 16px;
    gap: 32px;
    .canvas-frame { aspect-ratio: 1; overflow: hidden; border-radius: 10px; box-shadow: 0 0 0 1px var(--line); }
    .canvas-shot img { width: 243%; max-width: none; margin: -14% 0 0 -60.8%; border-radius: 0; box-shadow: none; }
    .cards, .more { grid-template-columns: 1fr; }
    .cards { gap: 28px; }
    .cards li > span { font-size: 15px; }
  }
`;

function ContextBranch() {
  const L = useL();
  return (
    <Branch stage={5} id="context" project={L("컨텍스트", "Context")} projectIcon="repeat" projectMeta={L("이어가는 중", "Carrying on")} projectState="run" state="run" title={L("컨텍스트는 알아서 챙겨요", "Context is handled for you")} meta={<><b>{CONTEXT.before}K</b> → {CONTEXT.after}K</>}>
      <Body>
        <Copy
          title={
            <>
              {L("컨텍스트는", "Context is")}
              <br />
              {L("알아서 챙겨요.", "handled for you.")}
            </>
          }
          body={L(
            `대화가 길어지면 에이전트는 그 긴 걸 매번 다시 읽어요. Ondra는 다 차기 전에 인계 카드 한 장만 쓰고 새 세션으로 넘어가요. ${CONTEXT.before}K까지 쌓인 컨텍스트가 ${CONTEXT.after}K로 줄고, 일은 그대로 이어져요.`,
            `The longer a chat gets, the more an agent rereads on every step. Before the window fills up, Ondra writes one handoff card and moves to a fresh session. ${CONTEXT.before}K of context becomes ${CONTEXT.after}K, and the work carries on.`,
          )}
        >
          <Points
            items={[
              ["check", L("한 일은 다시 안 해요", "Nothing gets redone"), L("한 일, 알아낸 것, 다음 할 일이 카드에 있어요.", "The card says what's done, what it found and what's next.")],
              ["chat", L("메인 대화도 가볍게", "The main chat stays light"), L("길어지면 비우고, 최근 대화와 하던 일만 다시 챙겨요.", "When it gets long it starts over with the recent messages and your running tasks.")],
              ["bolt", L(`${CONTEXT.cached}%는 캐시에서`, `${CONTEXT.cached}% from cache`), L("한 번 읽은 건 캐시에서 다시 써요.", "What it has read once is reused from cache.")],
            ]}
          />
          <Paper href="https://arxiv.org/abs/2611.05306" target="_blank" rel="noreferrer">
            <span>{L("NVIDIA 논문 · 2026년 11월", "NVIDIA paper · November 2026")}</span>
            <b lang="en">You don’t need long context</b>
            <p>
              {L(
                "Ondra를 만드는 중에 나온 논문이에요. 컨텍스트를 자주 정리해서 짧게 써도 최신 모델은 정확도가 거의 그대로였어요.",
                "It came out while we were building this. Frontier models kept nearly all their accuracy when their context was compacted often and kept short.",
              )}
            </p>
          </Paper>
        </Copy>
        <div className="demo">
          <ContextDemo />
          <ContextNote>
            {L(
              `Ondra가 실제로 일한 기록에서 쟀어요. ${CONTEXT.before}K와 ${CONTEXT.after}K는 세션을 넘기기 직전과 직후의 중앙값(${CONTEXT.handoffs}번), 캐시는 모델 호출 약 1만 9천 번의 합계예요. 카드 크기는 추정치. 모델마다 달라요. 자체 측정, 2026년 12월 22일.`,
              `Measured on real Ondra work. ${CONTEXT.before}K and ${CONTEXT.after}K are medians right before and after a handoff (${CONTEXT.handoffs} of them); cache is the total over about 19,000 model calls. Card size is an estimate. Varies by model. Measured by us, December 22, 2026.`,
            )}
          </ContextNote>
        </div>
      </Body>
    </Branch>
  );
}

const Paper = styled.a`
  display: grid;
  gap: 4px;
  margin-top: 26px;
  padding: 14px 16px;
  border-radius: 12px;
  background: var(--win);
  box-shadow: 0 0 0 1px var(--line), var(--node-shadow);
  color: var(--ink-2);
  font-size: 13.5px;
  line-height: 1.55;
  transition: box-shadow 0.15s;
  && { text-decoration: none; }
  &:hover { box-shadow: 0 0 0 1px var(--line-2), var(--node-shadow); }
  span { color: var(--ink-3); font-size: 12.5px; }
  b { color: var(--ink); font-size: 16px; font-weight: 600; letter-spacing: -0.01em; }
`;

const ContextNote = styled.p`
  && { margin-top: 18px; }
  color: var(--ink-3);
  font-size: 12.5px;
  line-height: 1.55;
`;

const BENCH = { right: 489, total: 500 };

function BenchBranch() {
  const L = useL();
  const grid = useRef<HTMLDivElement>(null);
  const seen = useInView(grid, { once: true, margin: "-20% 0px" });
  const pct = ((100 * BENCH.right) / BENCH.total).toFixed(1);
  return (
    <Branch stage={5} id="memory" project={L("메모리", "Memory")} projectIcon="memory" projectMeta="LongMemEval" projectState="done" state="done" title={L("긴 대화도 기억해요", "It remembers long conversations")} meta={<><b>{pct}%</b> · {L(`${BENCH.total}문항`, `${BENCH.total} questions`)}</>}>
      <Body>
        <Copy
          title={
            <>
              {L("긴 대화도", "It remembers")}
              <br />
              {L("기억해요.", "long conversations.")}
            </>
          }
          body={L(
            `LongMemEval은 긴 대화 기록을 주고 ${BENCH.total}문항을 물어요. 기록을 Ondra 메모리에 넣고 채팅으로 물었더니 Claude Opus 5.5가 ${BENCH.right}문항을 맞혔어요.`,
            `LongMemEval hands over a long chat history and asks ${BENCH.total} questions about it. With the history in Ondra's memory and the questions asked in the chat, Claude Opus 5.5 got ${BENCH.right} right.`,
          )}
        >
          <Points
            items={[
              ["search", L("필요하면 더 찾아요", "It looks further when it needs to"), L("여러 대화에 흩어진 일은 메모리를 다시 찾아서 모아요.", "When the answer is spread over many chats, it searches memory again and gathers it.")],
              ["check", L("바뀐 건 최신으로", "The latest wins"), L("나중에 바뀐 사실은 바뀐 쪽으로 답해요.", "When something changed later, it answers with the change.")],
            ]}
          />
        </Copy>
        <Bench className="demo">
          <p className="big" aria-hidden="true">
            {pct}
            <small>%</small>
          </p>
          <div className="legend">
            <span><i className="on" /><b>{BENCH.right}</b> {L("정답", "right")}</span>
            <span><i /><b>{BENCH.total - BENCH.right}</b> {L("오답", "wrong")}</span>
          </div>
          <div ref={grid} className={seen ? "grid seen" : "grid"} role="img" aria-label={L(`${BENCH.total}문항 중 ${BENCH.right}문항 정답, ${pct}%`, `${BENCH.right} of ${BENCH.total} questions right, ${pct}%`)}>
            {Array.from({ length: BENCH.total }, (_, i) => (
              <i key={i} className={i < BENCH.right ? "on" : undefined} style={{ "--n": i } as React.CSSProperties} />
            ))}
          </div>
          <p className="note">
            {L(
              "LongMemEval-S 전체 500문항. 대화 기록을 그대로 Ondra 메모리에 넣고, 질문은 Ondra 채팅에 물었어요. 벤치마크 공식 프롬프트로 GPT-6.2 Astra가 채점. 버전을 바꿔 가며 세 번 재서 97.2~97.8%였고, 위 숫자는 마지막 결과예요. 자체 측정, 2026년 12월 22일.",
              "All 500 questions of LongMemEval-S. The chat history went into Ondra's memory as is, and each question was asked in Ondra's chat. Graded by GPT-6.2 Astra with the benchmark's official prompts. Three full runs on successive versions scored 97.2% to 97.8%; the number above is the latest. Measured by us, December 22, 2026.",
            )}
          </p>
        </Bench>
      </Body>
    </Branch>
  );
}

const Bench = styled.div`
  display: grid;
  gap: 18px;
  .big { font-family: var(--display); font-size: clamp(64px, 7.5vw, 104px); line-height: 0.9; letter-spacing: -0.045em; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--ink); }
  .big small { font-size: 0.38em; letter-spacing: 0; margin-left: 4px; color: var(--ink-3); font-weight: 600; }
  .legend { display: flex; gap: 18px; color: var(--ink-2); font-size: 13.5px; }
  .legend span { display: inline-flex; align-items: center; gap: 6px; }
  .legend b { color: var(--ink); font-weight: 600; font-variant-numeric: tabular-nums; }
  .legend i { width: 9px; height: 9px; border-radius: 2px; background: var(--line-2); }
  .legend i.on { background: var(--ok); }
  .grid { display: grid; grid-template-columns: repeat(50, 1fr); gap: 2px; padding: 14px; border-radius: 10px; background: var(--surface); box-shadow: 0 0 0 1px var(--line); }
  .grid i { aspect-ratio: 1; border-radius: 1.5px; background: var(--line); }
  .grid i.on { transition: background-color 0.3s ease calc(var(--n) * 1.6ms); }
  .grid.seen i.on { background: var(--ok); }
  .note { color: var(--ink-3); font-size: 12.5px; line-height: 1.55; }
  @media (prefers-reduced-motion: reduce) {
    .grid i.on { transition: none; background: var(--ok); }
  }
  @media (max-width: 640px) {
    .grid { grid-template-columns: repeat(25, 1fr); gap: 2.5px; padding: 10px; }
  }
`;

function DownloadBranch() {
  const L = useL();
  const dl = useDownloads();
  const rows: [ReactNode, string, string, string, string][] = [
    [<Apple key="a" className="plat-logo" />, "Mac", L("macOS 13 이상 · Apple silicon", "macOS 13+ · Apple silicon"), dl.mac, ".dmg"],
    [<Windows key="w" className="plat-logo" />, "Windows", "Windows 10 · 11 (x64)", dl.win, ".exe"],
    [<Linux key="l" className="plat-logo" />, "Linux", "Debian · Ubuntu (x64)", dl.deb, ".deb"],
    [<Linux key="r" className="plat-logo" />, "Linux", "Fedora · RHEL (x64)", dl.rpm, ".rpm"],
  ];
  return (
    <Branch stage={6} id="download" project={L("내 컴퓨터", "Your computer")} projectIcon="laptop" projectMeta={L("대기", "Waiting")} projectState="wait" state="wait" title={L("Ondra 받기", "Get Ondra")} meta={<>{dl.version ? `${dl.version} · ` : ""}{L("무료", "Free")}</>}>
      <Get>
        <div className="get-copy">
          <h2>
            {L("받아서 계정만", "Download it,")}
            <br />
            {L("연결하면 돼요.", "connect your account.")}
          </h2>
          <ol className="steps">
            <li>
              <Status s="done" />
              {L("앱을 받아서 열어요.", "Download and open the app.")}
            </li>
            <li>
              <Status s="run" />
              {L("설정에서 쓰던 AI 계정(ChatGPT·Codex, Claude 등)을 연결해요.", "In Settings, connect the AI account you already use (ChatGPT/Codex, Claude and more).")}
            </li>
            <li>
              <Status s="wait" />
              {L("프로젝트를 고르고 하고 싶은 일을 말해요.", "Pick a project and say what you want done.")}
            </li>
          </ol>
          <p className="free">
            {L("무료예요. 코드는 MIT 라이선스로 GitHub에 있고, 새 버전은 앱에서 알려 줘요. ", "It's free. The code is on GitHub under the MIT license, and the app tells you when there's a new version. ")}
            <a href={GITHUB}>GitHub</a>
          </p>
        </div>
        <ul className="plats">
          {rows.map(([logo, name, req, href, ext], i) => (
            <motion.li key={ext} {...item(i)}>
              {logo}
              <span className="plat-name">
                <strong>{name}</strong>
                <span>{req}</span>
              </span>
              <a className={i === 0 ? "btn btn-dark btn-sm" : "btn btn-line btn-sm"} href={href} data-download={name.toLowerCase()}>
                <DownIcon />
                {ext}
              </a>
            </motion.li>
          ))}
          <li className="all">
            <a href={`${GITHUB}/releases`}>{L("모든 릴리스", "All releases")}</a>
          </li>
        </ul>
      </Get>
    </Branch>
  );
}

const Get = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: clamp(28px, 4vw, 64px);
  padding: clamp(24px, 3.4vw, 48px);
  h2 { font-family: var(--display); font-size: clamp(28px, 2.8vw, 42px); line-height: 1.12; letter-spacing: -0.035em; font-weight: 700; }
  [data-lang="ko"] & h2 { line-height: 1.28; letter-spacing: -0.025em; }
  .steps { display: grid; gap: 12px; margin-top: 28px; color: var(--ink-2); font-size: 16px; }
  .steps li { display: grid; grid-template-columns: 22px 1fr; gap: 8px; align-items: start; }
  .steps .st { margin-top: 4px; }
  .free { margin-top: 28px; padding-top: 20px; border-top: 1px solid var(--line); color: var(--ink-2); font-size: 14.5px; }
  .free a { color: var(--ink); text-underline-offset: 3px; }
  .plats { display: grid; align-content: start; border-radius: 12px; box-shadow: 0 0 0 1px var(--line); overflow: hidden; }
  .plats li { display: grid; grid-template-columns: 22px 1fr auto; align-items: center; gap: 14px; padding: 14px 16px; }
  .plats li + li { border-top: 1px solid var(--line); }
  .plat-logo { width: 19px; height: 19px; fill: currentColor; }
  .plat-name { display: grid; }
  .plat-name strong { font-weight: 600; font-size: 15.5px; }
  .plat-name span { color: var(--ink-3); font-size: 13.5px; }
  .plats .btn { min-width: 86px; justify-content: center; }
  .plats .btn-ico { width: 14px; height: 14px; }
  .all { display: block !important; background: var(--sunk); font-size: 13.5px; }
  .all a { color: var(--ink-2); text-underline-offset: 3px; }
  @media (max-width: 960px) {
    grid-template-columns: 1fr;
  }
  @media (max-width: 640px) {
    padding: 20px 16px;
    .free { font-size: 15px; }
    .free a { ${hit(4)} }
    .plats li { gap: 12px; padding: 14px; }
    .plats .btn { ${hit(0)} }
    .all a { display: block; margin: -12px -14px; padding: 12px 14px; }
  }
`;

function FaqSection() {
  const L = useL();
  const items: [string, ReactNode][] = [
    [L("정말 무료예요?", "Is it really free?"), L("네. 요금제가 없고, 코드는 MIT 라이선스로 공개돼 있어요. 모델 사용료는 연결한 AI 계정의 요금제를 따라요.", "Yes. There's no plan to buy, and the code is MIT licensed. Model usage follows the plan of the AI account you connect.")],
    [L("어떤 AI 계정이 필요해요?", "Which AI account do I need?"), L("ChatGPT/Codex나 Claude처럼 이미 쓰는 계정을 설정에서 연결하면 돼요. 회사와 개인처럼 워크스페이스마다 계정을 따로 둘 수도 있어요.", "Connect an account you already use, like ChatGPT/Codex or Claude, in Settings. Each workspace, like work and personal, can have its own.")],
    [L("작업은 어디서 돌아가요?", "Where do tasks run?"), L("내 컴퓨터에서요. 다른 Mac을 연결했다면 그 Mac 프로젝트의 작업은 그 Mac에서 돌아요. 익명 사용 통계는 설정에서 끌 수 있어요.", "On your computer. If you've linked another Mac, tasks in its projects run there. You can turn off anonymous usage stats in Settings.")],
    [L("코드가 망가지지 않을까요?", "Will it wreck my code?"), L("작업별 워크트리를 켜면 작업마다 따로 일하고, 합칠지는 끝날 때 물어봐요. 권한은 매번 묻기, 위험한 것만 묻기, 전체 허용 중에 고를 수 있어요.", "Turn on per-task worktrees and each task works apart, then asks before anything merges. Permissions can be ask every time, ask only for risky steps, or allow all.")],
    [
      L("macOS가 처음 실행을 막아요.", "macOS won't open it the first time."),
      <>
        {L("Finder에서 앱을 오른쪽 클릭하고 열기를 고르세요. 그래도 막히면 GitHub 릴리스에서 받은 앱이 맞는지 확인하고, 터미널에서 ", "Right-click the app in Finder and choose Open. If it's still blocked, make sure it came from the GitHub releases, then run ")}
        <code>xattr -dr com.apple.quarantine /Applications/Ondra.app</code>
        {L("를 한 번 실행하세요.", " once in Terminal.")}
      </>,
    ],
    [L("Windows에서 SmartScreen이 막아요.", "Windows SmartScreen blocks it."), L("설치 파일에 아직 코드 서명이 없어서 그래요. 추가 정보를 누르고 실행을 고르세요.", "The installer isn't code-signed yet. Click More info, then Run anyway.")],
  ];
  return (
    <Faq {...rise} id="faq">
      <Node icon="chat" title={L("자주 묻는 질문", "FAQ")} meta={L(`${items.length}개`, `${items.length} questions`)}>
        <div className="faq-list">
          {items.map(([q, a]) => (
            <details key={q}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </Node>
    </Faq>
  );
}

const Faq = styled(motion.section)`
  max-width: 820px;
  margin: clamp(80px, 10vw, 140px) auto 0;
  scroll-margin-top: 80px;
  .faq-list { padding: 4px 20px; }
  details + details { border-top: 1px solid var(--line); }
  summary { list-style: none; cursor: pointer; padding: 18px 36px 18px 0; font-weight: 600; font-size: 16px; position: relative; }
  summary::-webkit-details-marker { display: none; }
  summary::before, summary::after { content: ""; position: absolute; right: 6px; top: 50%; width: 11px; height: 1.5px; background: var(--ink-3); transition: transform 0.2s ease; }
  summary::after { transform: rotate(90deg); }
  details[open] summary::after { transform: rotate(0deg); }
  details p { padding: 0 36px 20px 0; color: var(--ink-2); font-size: 15.5px; line-height: 1.7; }
  code { font-size: 13px; padding: 1px 6px; border-radius: 5px; background: var(--sunk); overflow-wrap: anywhere; }
  @media (max-width: 640px) {
    margin-top: 72px;
    .faq-list { padding: 4px 16px; }
    summary { padding: 16px 32px 16px 0; }
    details p { padding: 0 0 18px; }
  }
`;

function EndingSection() {
  const L = useL();
  const dl = useDownloads();
  return (
    <Ending {...rise} aria-label={L("다운로드", "Download")}>
      <motion.div className="close" initial={{ scale: 0.96, opacity: 0 }} whileInView={{ scale: 1, opacity: 1 }} viewport={{ once: true }} transition={{ duration: 0.6, ease }}>
        <span className="x" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <i key={i} style={{ animationDelay: `${i * 0.12}s` }} />
          ))}
        </span>
        <Wordmark className="ending-mark" />
      </motion.div>
      <p>{L("에이전트 탭은 이제 닫아도 돼요.", "Close the tabs. Ondra has it.")}</p>
      <div className="cta">
        <a className="btn btn-dark btn-lg" href={dl.mac} data-download="mac">
          <Apple />
          {L("Mac용 다운로드", "Download for Mac")}
        </a>
        <Link className="btn btn-line btn-lg" href="#download">
          Windows · Linux
        </Link>
      </div>
    </Ending>
  );
}

const Ending = styled(motion.section)`
  display: grid;
  justify-items: center;
  gap: 22px;
  padding: clamp(100px, 12vw, 170px) 24px;
  text-align: center;
  .close { display: grid; justify-items: center; gap: 28px; }
  .x { display: flex; gap: 6px; }
  .x i { width: 46px; height: 30px; border-radius: 7px 7px 0 0; background: var(--win); box-shadow: 0 0 0 1px var(--line); animation: tab-close 3.6s cubic-bezier(0.22, 1, 0.36, 1) infinite; }
  @keyframes tab-close { 0%, 20% { transform: none; opacity: 1; } 45%, 80% { transform: translateY(10px) scaleX(0.4); opacity: 0; } 100% { transform: none; opacity: 1; } }
  .ending-mark { height: 60px; width: auto; color: var(--ink); }
  p { font-size: 20px; color: var(--ink-2); }
  .cta { justify-content: center; margin-top: 8px; }
  @media (max-width: 640px) {
    padding: 88px 16px 72px;
    .ending-mark { height: 44px; }
    .x i { width: 34px; height: 22px; }
    .cta { flex-direction: column; align-items: stretch; width: 100%; max-width: 320px; }
    .cta .btn { justify-content: center; }
  }
`;
