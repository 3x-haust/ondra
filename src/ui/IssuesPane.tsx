import { createMemo, createSignal, Show } from "solid-js";
import type { Task } from "../state/types";
import { issuePlaces, loadIssues, type IssuePlace } from "../state/issues";
import { projectById, state } from "../state/store";
import { view } from "../state/ui";
import { viewerIn } from "../state/pulls";
import { expand } from "../engine/rpc";
import { kept } from "../state/viewState";
import { IssueList, IssueView } from "../views/Issues";
import { Icon } from "./Icon";
import { t } from "../i18n";

export function IssuesPane(props: { t?: Task }) {
  const places = createMemo((): IssuePlace[] => {
    if (props.t) return [{ dir: expand(props.t.cwd), space: props.t.space, project: props.t.project, host: props.t.host }];
    const v = view();
    const p = v.name === "main" && v.project ? projectById(v.project, state.space) : undefined;
    return p ? [{ dir: expand(p.folder), space: p.space, project: p.id, host: p.host }] : issuePlaces(state.space);
  }, [], { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const [at, setAt] = kept<string | undefined>(() => `issues/${JSON.stringify(places())}`, undefined);
  const [words, setWords] = createSignal("");
  return (
    <div class="iss">
      <Show
        when={at()}
        keyed
        fallback={
          <div class="iss-in">
            <div class="pulls-bar">
              <label class="pulls-find">
                <Icon name="search" size={15} />
                <input placeholder={t("이슈 찾기")} aria-label={t("이슈 찾기")} spellcheck={false} value={words()} onInput={(e) => setWords(e.currentTarget.value)} />
              </label>
              <div class="pulls-tools">
                <button class="btn" title={t("새로고침")} aria-label={t("새로고침")} onClick={() => void loadIssues(places(), "open")}><Icon name="refresh" size={15} /></button>
              </div>
            </div>
            <IssueList places={places()} which="open" words={words()} me={viewerIn(state.space)} open={setAt} />
          </div>
        }
      >
        {(url) => (
          <>
            <button class="iss-back" onClick={() => setAt(undefined)}><Icon name="back" size={14} />{t("이슈")}</button>
            <IssueView url={url} />
          </>
        )}
      </Show>
    </div>
  );
}
