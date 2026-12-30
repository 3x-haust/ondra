import { onMount, Show } from "solid-js";
import { loadReleases, notesFor, notesOn, releases, releasesFailed, releasesLoading, setNotesFor } from "../engine/releaseNotes";
import { Markdown } from "./Markdown";
import { Sheet } from "./Sheet";
import "./releaseNotes.css";
import { lang, t } from "../i18n";
import { isBeta } from "../lib/beta";

const day = (t?: number) => (t ? new Date(t).toLocaleDateString(lang() === "en" ? "en-US" : "ko-KR", { year: "numeric", month: "long", day: "numeric" }) : "");

export function ReleaseNotes(props: { current: string }) {
  onMount(() => void loadReleases());
  const entry = () => releases().find((r) => r.version === notesFor());
  return (
    <Sheet title={t("릴리스 노트")} class="rn-sheet" onClose={() => setNotesFor(null)}>
      <Show
        when={entry()}
        fallback={
          <div class="rn-empty">
            <Show when={!releasesLoading()} fallback={t("불러오는 중…")}>
              <Show when={releasesFailed()} fallback={t("내용 없음")}>
                {t("불러오지 못했어요")}
                <button class="btn sm" onClick={() => void loadReleases()}>{t("다시 시도")}</button>
              </Show>
            </Show>
          </div>
        }
      >
        {(r) => (
          <section class="rn-entry">
            <header class="rn-head">
              <b>{r().version}</b>
              <Show when={isBeta(r().version)}><span class="beta-chip">{t("베타")}</span></Show>
              <Show when={r().version === (notesOn() ?? props.current)}><span class="rn-now">{t("현재 버전")}</span></Show>
              <span class="rn-date">{day(r().date)}</span>
            </header>
            <Show when={r().notes} fallback={<p class="rn-none">{t("내용 없음")}</p>}>
              <Markdown class="rn-md" text={r().notes} />
            </Show>
          </section>
        )}
      </Show>
    </Sheet>
  );
}
