import { createResource, createSignal, For, Match, Show, Switch } from "solid-js";
import type { PrCheck } from "../engine/prView";
import { jobState, parseRun, stepLog, stepName, type CiStep } from "../engine/ciRun";
import { ghRunLog, ghRunView } from "../lib/native";
import { pullEnv } from "../state/pulls";
import type { SpaceId } from "../state/types";
import { t } from "../i18n";
import { short } from "./bits";
import { Fold } from "./Fold";
import { Icon } from "./Icon";
import { linkMenu, openLink } from "./links";
import { CheckIcon, checkWord } from "./PullBits";
import { Term } from "./Term";

const JOB = /github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)/;
const LOOK = { done: "ok", failed: "bad", running: "run", queued: "run", cancelled: "skip", skipped: "skip" } as const;
const took = (s: CiStep) => (s.startedAt && s.completedAt && s.completedAt - s.startedAt >= 1000 ? short(s.completedAt - s.startedAt) : "");

function Steps(props: { space: SpaceId; repo: string; run: string; job: string; bad: boolean }) {
  const [job] = createResource(async () => parseRun(await ghRunView("", props.run, props.repo, "jobs", await pullEnv(props.space)))?.jobs.find((j) => j.id === props.job));
  const [log] = createResource(() => props.bad, async () => ghRunLog(props.job, props.repo, await pullEnv(props.space)));
  const steps = () => job.latest?.steps ?? [];
  return (
    <div class="pl-steps">
      <Switch>
        <Match when={job.loading}><p class="pl-none">{t("불러오는 중…")}</p></Match>
        <Match when={job.error || !steps().length}><p class="pl-none">{t("단계를 불러오지 못했어요")}</p></Match>
        <Match when={true}>
          <For each={steps()}>
            {(s) => (
              <>
                <div class="pl-step"><CheckIcon state={LOOK[jobState(s)]} /><span>{stepName(s.name)}</span><em>{took(s)}</em></div>
                <Show when={jobState(s) === "failed"}>
                  <Term text={log.error || !log.latest ? "" : stepLog(log.latest, s)} empty={log.loading ? t("로그를 불러오는 중…") : t("로그를 불러오지 못했어요")} />
                </Show>
              </>
            )}
          </For>
        </Match>
      </Switch>
    </div>
  );
}

export function CheckRow(props: { c: PrCheck; space: SpaceId; fix: () => void }) {
  const at = () => JOB.exec(props.c.url ?? "");
  const [open, setOpen] = createSignal(false);
  return (
    <div class="pl-check" classList={{ open: open() }}>
      <div class="pl-check-row">
        <button
          disabled={!props.c.url}
          aria-expanded={at() ? open() : undefined}
          onClick={(e) => (at() ? setOpen(!open()) : props.c.url && void openLink(props.c.url, { event: e }))}
          onContextMenu={linkMenu(props.c.url)}
        >
          <CheckIcon state={props.c.state} />
          <span>{props.c.name}</span>
          <em>{checkWord(props.c.state)}</em>
          <Show when={props.c.url}><Icon name={at() ? "chevron" : "external"} size={12} class="pl-turn" /></Show>
        </button>
        <Show when={props.c.state === "bad"}><button class="btn sm" onClick={() => props.fix()}>{t("대화로 고치기")}</button></Show>
      </div>
      <Show when={at()}>
        {(m) => (
          <Fold open={open()}>
            <Steps space={props.space} repo={m()[1]} run={m()[2]} job={m()[3]} bad={props.c.state === "bad"} />
            <button class="pl-out" onClick={(e) => void openLink(props.c.url!, { event: e })}>{t("GitHub에서 열기")}<Icon name="external" size={12} /></button>
          </Fold>
        )}
      </Show>
    </div>
  );
}
