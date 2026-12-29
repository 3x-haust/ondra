import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, untrack } from "solid-js";
import { canSend, noteSpot, printOf, reviewOf, spotOf, spotsIn, type LineNote, type MergeWay, type Verdict } from "../engine/pulls";
import { Markdown } from "../ui/Markdown";
import { githubBody, type PrCommit, type PrItem, type PrThread, type PrView } from "../engine/prView";
import { ghPrMerge, ghPrReply, ghPrReview, inTauri } from "../lib/native";
import { fetchPull, loadPull, loadPulls, pullAt, pullEnv, rowOf, showPull } from "../state/pulls";
import { projectsIn, state } from "../state/store";
import { toast } from "../state/ui";
import { kept } from "../state/viewState";
import { expand } from "../engine/rpc";
import { ago } from "../ui/bits";
import { Icon } from "../ui/Icon";
import { linkMenu, linkMenuItems, openLink } from "../ui/links";
import { confirmAsk, type MenuEntry } from "../ui/taskMenu";
import { NoteBox, Thread } from "../ui/PrPane";
import { CheckIcon, checkWord, Face, Labels, Section } from "../ui/PullBits";
import { DiffCard, parsePatch, type Line } from "../ui/Review";
import { t } from "../i18n";
import { startNewTask } from "./MainView";
import { Empty, Failed, MoreButton, Seg } from "../ui/kit";

const VERDICTS: [Verdict, string][] = [["COMMENT", "코멘트"], ["APPROVE", "승인"], ["REQUEST_CHANGES", "수정 요청"]];
const WAYS: Record<MergeWay, string> = { squash: "커밋 하나로 합쳐서 병합", merge: "그대로 병합", rebase: "리베이스로 병합" };
const MINUTE = 60_000;
const last = (e: string) => e.trim().split("\n").pop() ?? e;
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Tab = "sum" | "time" | "code";

export function Pull(props: { url: string }) {
  const url = props.url;
  const space = state.space;
  const key = (what: string) => `pull/${url}/${what}`;
  const [tab, setTab] = kept<Tab>(key("tab"), "sum");
  const [notes, setNotes] = kept<LineNote[]>(key("notes"), []);
  const [text, setText] = kept(key("text"), "");
  const [event, setEvent] = kept<Verdict>(key("event"), "COMMENT");
  const [seen, setSeen] = kept<Record<string, string>>(key("seen"), {});
  const [aim, setAim] = createSignal<string>();
  const [newer, setNewer] = createSignal<PrView>();
  const [sending, setSending] = createSignal(false);
  const one = () => pullAt(url);
  const v = () => one().v;
  const row = () => rowOf(url);
  const [saying, setSaying] = createSignal(false);
  const [small, setSmall] = createSignal(false);
  const files = createMemo(() => parsePatch(v()?.patch ?? ""));
  const own = () => !!v() && v()!.author === v()!.me;
  const checks = () => {
    const c = v()?.checks.filter((x) => x.state !== "skip") ?? [];
    return { all: c.length, ok: c.filter((x) => x.state === "ok").length, bad: c.filter((x) => x.state === "bad").length, run: c.filter((x) => x.state === "run").length };
  };
  const peekNew = async () => {
    if (Date.now() - one().at < MINUTE / 2 || one().busy) return;
    const old = v();
    if (!old) return void loadPull(space, url);
    const now = await fetchPull(space, url).catch(() => undefined);
    if (!now) return;
    if (now.sha !== old.sha) setNewer(now);
    else showPull(url, now);
  };
  onMount(() => {
    if (!untrack(v)) void loadPull(space, url);
    else void peekNew();
    const f = () => void peekNew();
    window.addEventListener("focus", f);
    onCleanup(() => window.removeEventListener("focus", f));
  });
  const send = async () => {
    const x = v();
    if (!x || sending() || !canSend(own() ? "COMMENT" : event(), text(), notes().length)) return false;
    setSending(true);
    try {
      await ghPrReview(url, reviewOf(x.sha, files(), notes(), text(), own() ? "COMMENT" : event()), await pullEnv(space));
      setNotes([]);
      setText("");
      setEvent("COMMENT");
      if (tab() === "code") setTab("sum");
      toast(inTauri ? t("리뷰를 보냈어요") : t("데모예요. GitHub에는 보내지 않았어요"));
      void loadPull(space, url);
      void loadPulls(space);
      return true;
    } catch (e) {
      toast(last(textOf(e)), "bad");
      return false;
    } finally {
      setSending(false);
    }
  };
  const reply = async (id: number, body: string) => {
    try {
      await ghPrReply(url, id, body, await pullEnv(space));
      void loadPull(space, url);
      return true;
    } catch (e) {
      toast(last(textOf(e)), "bad");
      return false;
    }
  };
  const way = () => row()?.ways[0];
  const canMerge = () => !!v() && v()!.state === "OPEN" && !v()!.draft && !v()!.conflict && !!way() && !newer();
  const warns = () => [checks().bad && t("실패한 검사 {n}개", { n: checks().bad }), checks().run && t("아직 도는 검사 {n}개", { n: checks().run }), v()?.decision === "CHANGES_REQUESTED" && t("수정 요청이 남아 있어요")].filter(Boolean).join(" · ");
  const merge = () =>
    confirmAsk({
      title: t("이 PR을 병합할까요?"),
      body: `${v()!.head} → ${v()!.base} · ${t(WAYS[way()!])}${warns() ? `\n${warns()}` : ""}`,
      action: t("병합"),
      run: async () => {
        try {
          await ghPrMerge(url, way()!, v()!.sha, await pullEnv(space));
          toast(inTauri ? t("병합했어요") : t("데모예요. GitHub에는 보내지 않았어요"));
        } catch (e) {
          toast(last(textOf(e)), "bad");
        }
        void loadPull(space, url);
        void loadPulls(space);
      },
    });
  const talk = (more = "") => {
    const folder = row()?.folder;
    const p = folder ? projectsIn(space).find((x) => expand(x.folder) === folder) : undefined;
    startNewTask(p?.id, `${url}\n${more}`);
  };
  const lostNotes = createMemo(() => {
    const here = spotsIn(files());
    return notes().filter((n) => !here.has(noteSpot(n)));
  });
  const fixThread = (th: PrThread) => talk(`${th.path}${th.line ? `:${th.line}` : ""}\n${th.notes.map((n) => `> ${n.who}: ${n.body.replace(/\n/g, "\n> ")}`).join("\n")}\n`);
  const held = () => checks().bad > 0 || !!v()?.conflict || v()?.decision === "CHANGES_REQUESTED";
  const cards = () => v()?.items ?? [];
  const canApprove = () => !!v() && v()!.state === "OPEN" && !v()!.draft && !own() && v()!.reviewers.find((r) => r.who === v()!.me)?.state !== "APPROVED";
  let body: HTMLDivElement | undefined;
  const shrink = () => {
    if (!body) return;
    if (small()) {
      if (body.scrollTop <= 2) setSmall(false);
    } else if (body.scrollTop > 32 && body.scrollHeight - body.clientHeight > 180) setSmall(true);
  };
  const menu = (): MenuEntry[] => [
      ...(canMerge() && canApprove() ? [{ id: "merge", label: t("병합"), icon: "merge", run: merge }] : []),
      { id: "again", label: t("새로고침"), icon: "refresh", run: () => void loadPull(space, url) },
      ...(v() ? [{ id: "branch", label: t("브랜치 이름 복사"), icon: "branch", run: () => void navigator.clipboard.writeText(v()!.head).then(() => toast(t("복사했어요"))) }] : []),
      "sep",
      ...linkMenuItems(url).filter((x) => x !== "sep"),
    ];
  const jump = (path: string) => (setAim(path), setTab("code"));
  const seenN = () => files().filter((f) => seen()[f.path] === printOf(f)).length;
  const checksWord = () => (checks().bad ? t("검사 {n}개 실패", { n: checks().bad }) : checks().run ? t("검사 {n}개 도는 중", { n: checks().run }) : t("검사 모두 통과"));
  const TABS: [Tab, string][] = [["sum", "요약"], ["time", "타임라인"], ["code", "코드"]];
  return (
    <section class="pull" aria-label={v()?.title ?? "PR"}>
      <header class="pull-head" classList={{ small: small() }}>
        <div class="pull-top">
          <div class="pull-crumb">
            <Show when={small()} fallback={<button onClick={(e) => void openLink(url.split("/").slice(0, 5).join("/"), { event: e })}>{url.split("/").slice(3, 5).join("/")}</button>}>
              <span class="pull-crumb-title">{v()?.title}</span>
            </Show>
            <button class="pull-crumb-n" data-tone={v()?.state === "MERGED" ? "merged" : v()?.state === "CLOSED" ? "bad" : v()?.draft ? "" : "ok"} title={t("GitHub에서 열기")} onClick={(e) => void openLink(url, { event: e })} onContextMenu={linkMenu(url)}>#{url.split("/").pop()}<Icon name="external" size={11} /></button>
          </div>
          <span class="spacer" />
          <Show when={canApprove()}><button class="btn sm" onClick={() => (setEvent("APPROVE"), setSaying(true))}><Icon name="check" size={14} />{t("승인")}</button></Show>
          <Show when={canMerge() && !canApprove()}><button class="btn sm" classList={{ primary: !held() }} onClick={merge}><Icon name="merge" size={14} />{t("병합")}</button></Show>
          <button class="icon-btn sm" title={t("이 PR로 대화")} aria-label={t("이 PR로 대화")} onClick={() => talk()}><Icon name="message" size={16} /></button>
          <MoreButton id={`pull:${url}`} items={menu} />
        </div>
        <Show when={v()}>
          {(x) => {
            const When = () => <Show when={x().at || row()?.at}>{(at) => <time>{ago(at())}</time>}</Show>;
            const Way = () => <code title={`${x().base} ← ${x().head}`}><span>{x().base}</span><Icon name="back" size={12} /><span>{x().head}</span></code>;
            const Size = () => <><span class="pull-files" title={t("파일 {n}개", { n: x().files.length })}><Icon name="diff" size={13} />{x().files.length}</span><span class="pl-diff"><span class="add">+{x().add}</span><span class="del">−{x().del}</span></span></>;
            return (
              <Show when={!small()} fallback={<div class="pull-meta slim"><Face who={x().author} /><When /><i class="pull-rule" /><Way /><span class="spacer" /><Size /></div>}>
                <h1 class="pull-title">{x().title}</h1>
                <div class="pull-meta"><span class="pull-who">{x().author}</span><When /><i class="pull-rule" /><Way /><span class="spacer" /><Size /></div>
              </Show>
            );
          }}
        </Show>
        <Show when={v()}>
          <div class="pull-tabs">
            <Seg sm tabs value={tab()} options={TABS.map(([id, label]) => [id, t(label)] as const)} pick={(id) => (setTab(id), setSmall(false), body && (body.scrollTop = 0))} />
            <span class="spacer" />
            <Switch>
              <Match when={newer()}>
                <button class="btn sm" onClick={() => (showPull(url, newer()!), setNewer(undefined))}><Icon name="refresh" size={14} />{t("새 커밋 불러오기")}</button>
              </Match>
              <Match when={tab() === "sum" && checks().all}>
                <span class="pull-side"><CheckIcon state={checks().bad ? "bad" : checks().run ? "run" : "ok"} />{checksWord()}</span>
              </Match>
              <Match when={tab() === "time"}>
                <span class="pull-side"><Icon name="message" size={13} />{cards().length}<Icon name="commit" size={13} />{v()!.commits.length}</span>
              </Match>
              <Match when={tab() === "code"}><span class="pull-side">{t("{a}/{b} 봤음", { a: seenN(), b: files().length })}</span></Match>
            </Switch>
          </div>
        </Show>
      </header>
      <Show
        when={v()}
        fallback={
          <Show when={one().err} fallback={<Empty>{t("불러오는 중…")}</Empty>}><Failed title={t("PR을 불러오지 못했어요")} error={one().err} retry={() => void loadPull(space, url)} /></Show>
        }
      >
        <div class="pull-body" ref={body} classList={{ patches: tab() === "code" }} onScroll={shrink}>
          <Switch>
            <Match when={tab() === "sum"}>
              <dl class="pull-facts">
                <Show when={v()!.reviewers.length || DECIDED[v()!.decision]}><div>
                  <dt><Icon name="users" size={14} />{t("리뷰어")}</dt>
                  <dd>
                    <Show when={v()!.reviewers.length} fallback={<span class="muted">{t("없음")}</span>}>
                      <span class="faces"><For each={v()!.reviewers}>{(r) => <Face who={r.who} state={r.state} size={20} />}</For></span>
                    </Show>
                    <Show when={DECIDED[v()!.decision]}>{(d) => <span class="pl-wait" data-tone={d()[1]}><Icon name={d()[0]} size={14} />{t(d()[2])}</span>}</Show>
                  </dd>
                </div></Show>
                <Show when={v()!.labels.length}>
                  <div><dt><Icon name="tag" size={14} />{t("라벨")}</dt><dd><Labels labels={v()!.labels} /></dd></div>
                </Show>
              </dl>
              <Section id={key("s-body")} title={t("설명")}>
                <Show when={githubBody(v()!.body)} fallback={<p class="pl-none">{t("설명이 없어요")}</p>}>{(text) => <Markdown github text={text()} class="pull-about" />}</Show>
              </Section>
              <Section id={key("s-checks")} title={checks().all ? t("검사 {ok}/{all}", { ok: checks().ok, all: checks().all }) : t("검사")} open={checks().bad > 0}>
                <Show when={v()!.checks.length} fallback={<p class="pl-none">{t("검사가 없어요")}</p>}>
                  <For each={[...v()!.checks].sort((a, b) => ORDER[a.state] - ORDER[b.state])}>
                    {(c) => (
                      <div class="pl-check">
                        <button disabled={!c.url} onClick={(e) => c.url && void openLink(c.url, { event: e })} onContextMenu={linkMenu(c.url)}><CheckIcon state={c.state} /><span>{c.name}</span><em>{checkWord(c.state)}</em></button>
                        <Show when={c.state === "bad"}><button class="pl-fix" onClick={() => talk(`${c.name} ${t("검사가 실패해요. 고쳐 주세요.")}${c.url ? `\n${c.url}` : ""}`)}><Icon name="hammer" size={13} />{t("대화로 고치기")}</button></Show>
                      </div>
                    )}
                  </For>
                </Show>
              </Section>
              <Section id={key("s-notes")} title={t("코멘트 {n}개", { n: cards().length })}>
                <Show when={cards().length} fallback={<p class="pl-none">{t("아직 코멘트가 없어요")}</p>}>
                  <div class="pl-cards"><For each={cards()}>{(x) => <Card x={x} jump={jump} reply={reply} fix={fixThread} />}</For></div>
                </Show>
              </Section>
            </Match>
            <Match when={tab() === "time"}><Timeline v={v()!} jump={jump} reply={reply} fix={fixThread} /></Match>
            <Match when={tab() === "code"}>
              <Show when={v()!.cut}><p class="pl-none pull-cut">{t("변경이 커서 앞부분만 보여요")}</p></Show>
              <Show when={lostNotes().length}>
                <div class="pull-lost">
                  <span>{t("코드가 바뀌어 줄을 잃은 코멘트예요. 보낼 때 본문에 붙어요.")}</span>
                  <For each={lostNotes()}>{(n) => <NoteCard n={n} where edit={(body) => setNotes(notes().map((x) => (x === n ? { ...n, body } : x)))} drop={() => setNotes(notes().filter((x) => x !== n))} />}</For>
                </div>
              </Show>
              <Code files={files()} threads={v()!.threads} url={url} me={v()!.me} notes={notes()} setNotes={setNotes} seen={seen()} setSeen={setSeen} reply={reply} can={v()!.state === "OPEN"} aim={aim()} aimed={() => setAim(undefined)} />
            </Match>
          </Switch>
        </div>
        <Show when={v()!.state === "OPEN"}>
          <Say on={saying()} setOn={setSaying} text={text()} setText={setText} event={own() ? "COMMENT" : event()} setEvent={setEvent} own={own()} notes={notes().length} busy={sending()} send={send} />
        </Show>
      </Show>
    </section>
  );
}
const ORDER = { bad: 0, run: 1, ok: 2, skip: 3 };
const DECIDED: Record<string, [string, string, string]> = { APPROVED: ["userOk", "ok", "승인됨"], CHANGES_REQUESTED: ["userNo", "ask", "수정 요청"], REVIEW_REQUIRED: ["user", "", "리뷰 대기"] };
const SAID: Record<string, [string, string]> = { APPROVED: ["승인", "ok"], CHANGES_REQUESTED: ["수정 요청", "ask"], DISMISSED: ["취소됨", ""] };

type Answer = (id: number, body: string) => Promise<boolean>;
interface CardProps { jump: (path: string) => void; reply: Answer; fix: (th: PrThread) => void }

function Card(props: CardProps & { x: PrItem; bare?: boolean }) {
  const [on, setOn] = createSignal(false);
  const th = () => (props.x.kind === "thread" ? props.x.thread : undefined);
  const head = () => (props.x.kind === "thread" ? props.x.thread.notes[0] : props.x);
  const said = () => (props.x.kind === "review" ? SAID[props.x.state] : undefined);
  return (
    <article class="pl-card">
      <header>
        <Show when={!props.bare}><Face who={head().who} size={18} /></Show>
        <b>{head().who}</b>
        <Show when={said()}>{(s) => <span class="pl-said" data-tone={s()[1]}>{t(s()[0])}</span>}</Show>
        <time>{ago(head().at)}</time>
        <span class="spacer" />
        <Show when={th()}>{(x) => <button class="pl-fix" onClick={() => props.fix(x())}><Icon name="hammer" size={13} />{t("대화로 고치기")}</button>}</Show>
      </header>
      <Show when={th()}>{(x) => <button class="pl-where" onClick={() => props.jump(x().path)}>{x().path}{x().line ? `:${x().line}` : ""}</button>}</Show>
      <Show when={head().body.trim()}><Markdown github text={githubBody(head().body)} class="pl-text" /></Show>
      <Show when={th()}>
        {(x) => (
          <>
            <For each={x().notes.slice(1)}>
              {(n) => (
                <div class="pl-answer">
                  <header><Face who={n.who} size={18} /><b>{n.who}</b><time>{ago(n.at)}</time></header>
                  <Markdown github text={githubBody(n.body)} class="pl-text" />
                </div>
              )}
            </For>
            <div class="pl-reply">
              <Show when={on()} fallback={<button class="prv-reply" onClick={() => setOn(true)}>{t("답글 달기")}</button>}>
                <NoteBox action={t("답글 달기")} hint={t("답글")} close={() => setOn(false)} save={async (body) => { if (await props.reply(x().id, body)) setOn(false); }} />
              </Show>
            </div>
          </>
        )}
      </Show>
    </article>
  );
}

function Timeline(props: CardProps & { v: PrView }) {
  type Row = { at: number; item?: PrItem; commit?: PrCommit; mark?: "made" | "merged" };
  const rows = createMemo<Row[]>(() =>
    [
      ...(props.v.madeAt ? [{ at: props.v.madeAt, mark: "made" as const }] : []),
      ...props.v.commits.map((commit) => ({ at: commit.at, commit })),
      ...props.v.items.map((item) => ({ at: item.at, item })),
      ...(props.v.mergedAt ? [{ at: props.v.mergedAt, mark: "merged" as const }] : []),
    ].sort((a, b) => a.at - b.at),
  );
  const who = (x: PrItem) => (x.kind === "thread" ? x.thread.notes[0].who : x.who);
  return (
    <ol class="pull-time">
      <For each={rows()}>
        {(r) => (
          <li classList={{ said: !!r.item }}>
            <span class="pl-node">
              <Switch>
                <Match when={r.item}>{(x) => <Face who={who(x())} size={24} />}</Match>
                <Match when={r.commit}><Icon name="commit" size={14} /></Match>
                <Match when={r.mark}><span class="pl-tone" data-tone={r.mark === "merged" ? "merged" : "ok"}><Icon name={r.mark === "merged" ? "merge" : "pr"} size={14} /></span></Match>
              </Switch>
            </span>
            <Switch>
              <Match when={r.item}>{(x) => <Card bare x={x()} jump={props.jump} reply={props.reply} fix={props.fix} />}</Match>
              <Match when={r.commit}>{(c) => <div class="pl-event"><span>{c().title}</span><small><code>{c().sha.slice(0, 7)}</code>{c().who}<time>{ago(c().at)}</time></small></div>}</Match>
              <Match when={r.mark}><div class="pl-event"><span>{r.mark === "merged" ? t("병합했어요") : t("PR을 열었어요")}</span><small>{r.mark === "made" ? props.v.author : ""}<time>{ago(r.at)}</time></small></div></Match>
            </Switch>
          </li>
        )}
      </For>
    </ol>
  );
}

function Say(props: { on: boolean; setOn: (on: boolean) => void; text: string; setText: (s: string) => void; event: Verdict; setEvent: (e: Verdict) => void; own: boolean; notes: number; busy: boolean; send: () => Promise<boolean> }) {
  let el!: HTMLTextAreaElement;
  let host!: HTMLDivElement;
  const on = () => props.on;
  const setOn = (x: boolean) => props.setOn(x);
  const ready = () => canSend(props.event, props.text, props.notes) && !props.busy;
  const go = async () => {
    if (ready() && (await props.send())) setOn(false);
  };
  createEffect(() => on() && requestAnimationFrame(() => el?.focus({ preventScroll: true })));
  const away = (e: PointerEvent) => !host.contains(e.target as Node) && setOn(false);
  onMount(() => document.addEventListener("pointerdown", away));
  onCleanup(() => document.removeEventListener("pointerdown", away));
  return (
    <div
      class="pull-say"
      ref={host}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.isComposing || !on()) return;
        e.preventDefault();
        e.stopPropagation();
        setOn(false);
        host.querySelector<HTMLElement>(".pull-say-open")?.focus();
      }}
    >
      <Show when={on()}>
        <div class="pull-say-pop" role="dialog" aria-label={props.own ? t("코멘트 남기기") : t("리뷰 남기기")}>
          <div class="pull-say-head">
            <Show when={!props.own} fallback={<b>{t("코멘트")}</b>}>
              <Seg sm value={props.event} options={VERDICTS.map(([id, label]) => [id, t(label)] as const)} pick={(id) => props.setEvent(id)} />
            </Show>
            <span class="spacer" />
            <Show when={props.notes}><span class="pull-say-n">{t("코드 코멘트 {n}개", { n: props.notes })}</span></Show>
          </div>
          <textarea
            ref={el}
            rows={4}
            value={props.text}
            placeholder={props.event === "REQUEST_CHANGES" ? t("무엇을 고치면 될까요?") : t("남길 말")}
            onInput={(e) => props.setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.isComposing) return;
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), void go());
            }}
          />
          <div class="pull-say-foot">
            <button class="btn sm primary" title="⌘↵" disabled={!ready()} onClick={() => void go()}><Show when={props.busy}><span class="spin xs" /></Show>{props.own ? t("코멘트 보내기") : t("리뷰 보내기")}</button>
          </div>
        </div>
      </Show>
      <button class="pull-say-open" aria-expanded={on()} title={props.own ? t("코멘트 남기기") : t("리뷰 남기기")} aria-label={props.own ? t("코멘트 남기기") : t("리뷰 남기기")} onClick={() => setOn(!on())}>
        <Icon name="pencil" size={16} />
        <Show when={props.notes}><span>{props.notes}</span></Show>
      </button>
    </div>
  );
}

function NoteCard(props: { n: LineNote; where?: boolean; edit: (body: string) => void; drop: () => void }) {
  const [on, setOn] = createSignal(false);
  return (
    <Show when={!on()} fallback={<NoteBox action={t("저장")} hint={t("이 줄에 코멘트")} text={props.n.body} close={() => setOn(false)} save={(b) => (setOn(false), props.edit(b))} />}>
      <div class="pl-draft">
        <div class="pl-draft-head">
          <Show when={props.where}><code>{props.n.path}:{props.n.line}</code></Show>
          <span>{t("아직 안 보냄")}</span>
          <span class="spacer" />
          <button class="icon-btn sm" title={t("수정")} aria-label={t("수정")} onClick={() => setOn(true)}><Icon name="pencil" size={13} /></button>
          <button class="icon-btn sm" title={t("삭제")} aria-label={t("삭제")} onClick={props.drop}><Icon name="trash" size={13} /></button>
        </div>
        <p>{props.n.body}</p>
      </div>
    </Show>
  );
}

function Code(props: {
  files: ReturnType<typeof parsePatch>;
  threads: PrThread[];
  url: string;
  me: string;
  notes: LineNote[];
  setNotes: (n: LineNote[]) => void;
  seen: Record<string, string>;
  setSeen: (s: Record<string, string>) => void;
  reply: (id: number, body: string) => Promise<boolean>;
  can: boolean;
  aim?: string;
  aimed: () => void;
}) {
  const [writing, setWriting] = createSignal<string>();
  const prints = createMemo(() => new Map(props.files.map((f) => [f.path, printOf(f)])));
  const seen = (path: string) => props.seen[path] === prints().get(path);
  const changed = (path: string) => !!props.seen[path] && !seen(path);
  let room = 1500;
  const [open, setOpen] = createSignal(new Set(untrack(() => props.files.filter((f) => !seen(f.path) && (room -= f.add + f.del) > 0).map((f) => f.path))));
  const flip = (path: string, to = !open().has(path)) =>
    setOpen((s) => {
      const n = new Set(s);
      to ? n.add(path) : n.delete(path);
      return n;
    });
  const cards = new Map<string, HTMLElement>();
  onMount(() => {
    const path = untrack(() => props.aim);
    if (!path) return;
    flip(path, true);
    props.aimed();
    requestAnimationFrame(() => {
      const card = cards.get(path);
      (card?.querySelector(".prv-inline") ?? card)?.scrollIntoView({ block: "center" });
    });
  });
  const threads = createMemo(() => {
    const m = new Map<string, PrThread[]>();
    for (const th of props.threads) if (th.line !== undefined) {
      const k = `${th.path}:${th.side === "LEFT" ? "LEFT" : "RIGHT"}:${th.line}`;
      m.set(k, [...(m.get(k) ?? []), th]);
    }
    return m;
  });
  const drafts = createMemo(() => new Map(props.notes.map((n) => [noteSpot(n), n])));
  const put = (path: string, l: Line, body: string) => {
    const side = l.kind === "del" ? ("LEFT" as const) : ("RIGHT" as const);
    const n: LineNote = { path, side, line: (side === "LEFT" ? l.old : l.new)!, body };
    props.setNotes([...props.notes.filter((x) => noteSpot(x) !== noteSpot(n)), n]);
    setWriting(undefined);
  };
  const annot = (path: string) => (l: Line) => {
    const k = spotOf(path, l);
    return (
      <Show when={threads().has(k) || drafts().has(k) || writing() === k}>
        <div class="prv-inline">
          <For each={threads().get(k)}>{(th) => <Thread th={th} url={props.url} me={props.me} reply={props.reply} />}</For>
          <Show when={drafts().get(k)}>{(n) => <NoteCard n={n()} edit={(b) => put(path, l, b)} drop={() => props.setNotes(props.notes.filter((x) => noteSpot(x) !== k))} />}</Show>
          <Show when={writing() === k && !drafts().has(k)}><NoteBox action={t("코멘트")} hint={t("이 줄에 코멘트")} close={() => setWriting(undefined)} save={(b) => put(path, l, b)} /></Show>
        </div>
      </Show>
    );
  };
  return (
    <div class="rv-files">
      <For each={props.files}>
        {(f) => (
          <DiffCard
            f={f}
            root=""
            remote
            open={open().has(f.path)}
            toggle={() => flip(f.path)}
            ref={(el) => cards.set(f.path, el)}
            annot={annot(f.path)}
            pick={props.can ? (l) => setWriting(spotOf(f.path, l)) : undefined}
            badge={
              <button
                class="pull-seen"
                classList={{ on: seen(f.path) }}
                aria-pressed={seen(f.path)}
                onClick={(e) => {
                  e.stopPropagation();
                  const was = seen(f.path);
                  const { [f.path]: _, ...rest } = props.seen;
                  props.setSeen(was ? rest : { ...rest, [f.path]: prints().get(f.path)! });
                  flip(f.path, was);
                }}
              >
                <Show when={seen(f.path)}><Icon name="check" size={12} /></Show>
                {changed(f.path) ? t("바뀜") : t("봤음")}
              </button>
            }
          />
        )}
      </For>
    </div>
  );
}
