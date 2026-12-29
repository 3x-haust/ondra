import { createEffect, For, Match, on, Show, Switch } from "solid-js";
import { groupIssues, issueAt, issueKey, issueRow, issuesAt, jobOfIssue, loadIssue, loadIssues, matchIssue, workOnIssue, type IssuePlace, type IssueRow, type IssueState } from "../state/issues";
import { openTask, toast } from "../state/ui";
import { ago } from "../ui/bits";
import { Icon } from "../ui/Icon";
import { linkMenu, linkMenuItems, openLink } from "../ui/links";
import { Markdown } from "../ui/Markdown";
import { Face, Labels } from "../ui/PullBits";
import { githubBody } from "../engine/prView";
import type { MenuEntry } from "../ui/taskMenu";
import { t } from "../i18n";
import { Empty, Failed, MoreButton } from "../ui/kit";

const MINUTE = 60_000;
export const ISSUE_STATES: [IssueState, string][] = [["open", "열린 이슈"], ["closed", "닫힌 이슈"], ["all", "모든 이슈"]];

export function IssueGlyph(props: { url: string; open: boolean; size?: number }) {
  return (
    <span class="pl-glyph" data-tone={props.open ? "ok" : "merged"} role="img" aria-label={props.open ? t("열림") : t("닫힘")}>
      <Icon name={props.open ? "issue" : "done"} size={props.size ?? 16} />
    </span>
  );
}

function IssueItem(props: { r: IssueRow; on: boolean; open: () => void }) {
  const r = () => props.r;
  return (
    <button class="pulls-row" classList={{ on: props.on }} aria-current={props.on} onClick={props.open} onContextMenu={linkMenu(r().url)}>
      <IssueGlyph url={r().url} open={r().open} />
      <span class="pulls-lines">
        <span class="pulls-one">
          <span class="pulls-title">{r().title}</span>
          <span class="pulls-num">#{r().number}</span>
        </span>
        <span class="pulls-two">{[r().repo, r().author, r().at ? ago(r().at) : ""].filter(Boolean).join(" · ")}</span>
      </span>
      <span class="iss-tags"><Labels labels={r().labels} max={2} /></span>
    </button>
  );
}

export function IssueList(props: { places: IssuePlace[]; which: IssueState; words: string; me: string; at?: string; open: (url: string) => void }) {
  const key = () => issueKey(props.places, props.which);
  const list = () => issuesAt(key());
  const reload = () => void loadIssues(props.places, props.which);
  createEffect(on(key, () => props.places.length && Date.now() - list().at > MINUTE && reload()));
  const shown = () => (list().rows ?? []).filter((r) => matchIssue(r, props.words));
  const groups = () => groupIssues(shown(), props.me, (url) => !!jobOfIssue(url));
  return (
    <>
      <Switch>
        <Match when={!props.places.length}><Empty>{t("프로젝트 없음")}</Empty></Match>
        <Match when={list().err && !list().rows?.length}>
          <Failed title={t("이슈를 불러오지 못했어요")} error={list().err} retry={reload} />
        </Match>
        <Match when={!list().rows}><Empty>{t("불러오는 중…")}</Empty></Match>
        <Match when={!shown().length}><Empty>{props.words.trim() ? t("찾는 이슈가 없어요") : t("이슈 없음")}</Empty></Match>
      </Switch>
      <For each={groups()}>
        {(g) => (
          <section class="pulls-group" aria-label={t(g.label)}>
            <Show when={groups().length > 1}><h2>{t(g.label)}<span>{g.rows.length}</span></h2></Show>
            <For each={g.rows}>{(r) => <IssueItem r={r} on={props.at === r.url} open={() => props.open(r.url)} />}</For>
          </section>
        )}
      </For>
    </>
  );
}

export function IssueView(props: { url: string }) {
  const url = props.url;
  const row = () => issueRow(url);
  const one = () => issueAt(url);
  const job = () => jobOfIssue(url);
  createEffect(on(row, (r) => r && !one().v && void loadIssue(r)));
  const start = async () => {
    const j = job();
    if (j) return openTask(j.id);
    const r = row();
    if (r) openTask(await workOnIssue(r).catch((e) => (toast(String(e), "bad"), Promise.reject(e))));
  };
  const menu = (): MenuEntry[] => [{ id: "again", label: t("새로고침"), icon: "refresh", run: () => row() && void loadIssue(row()!) }, "sep", ...linkMenuItems(url).filter((x) => x !== "sep")];
  return (
    <section class="pull" aria-label={row()?.title ?? t("이슈")}>
      <header class="pull-head issue-head">
        <div class="pull-top">
          <div class="pull-crumb">
            <button onClick={(e) => void openLink(url.split("/").slice(0, 5).join("/"), { event: e })}>{url.split("/").slice(3, 5).join("/")}</button>
            <button class="pull-crumb-n" data-tone={row()?.open === false ? "merged" : "ok"} title={t("GitHub에서 열기")} onClick={(e) => void openLink(url, { event: e })} onContextMenu={linkMenu(url)}>#{url.split("/").pop()}</button>
          </div>
          <span class="spacer" />
          <Show when={row() && (job() || row()!.open)}><button class="btn sm" classList={{ primary: !job() }} onClick={() => void start()}>{job() ? t("작업 보기") : t("작업 만들기")}</button></Show>
          <MoreButton id={`issue:${url}`} items={menu} />
        </div>
        <Show when={row()}>
          {(r) => (
            <>
              <h1 class="pull-title">{r().title}</h1>
              <div class="pull-meta"><span class="pull-who">{r().author}</span><Show when={r().at}><time>{ago(r().at)}</time></Show><span class="iss-tags"><Labels labels={r().labels} /></span></div>
            </>
          )}
        </Show>
      </header>
      <div class="pull-body issue-body">
        <Show
          when={one().v}
          fallback={
            <Show when={row() && !one().err} fallback={<Failed title={t("이슈를 불러오지 못했어요")} error={one().err} retry={row() ? () => void loadIssue(row()!) : undefined} />}><Empty>{t("불러오는 중…")}</Empty></Show>
          }
        >
          {(v) => (
            <>
              <Show when={githubBody(v().body)} fallback={<p class="pl-none">{t("설명이 없어요")}</p>}>{(text) => <Markdown github text={text()} class="pull-about" />}</Show>
              <Show when={v().notes.length}>
                <section class="issue-notes">
                  <h2>{t("코멘트 {n}개", { n: v().notes.length })}</h2>
                  <div class="pl-cards">
                    <For each={v().notes}>
                      {(n) => (
                        <article class="pl-card">
                          <header><Face who={n.who} size={18} /><b>{n.who}</b><Show when={n.at}><time>{ago(n.at)}</time></Show></header>
                          <Markdown github text={githubBody(n.body)} class="pl-text" />
                        </article>
                      )}
                    </For>
                  </div>
                </section>
              </Show>
            </>
          )}
        </Show>
      </div>
    </section>
  );
}
