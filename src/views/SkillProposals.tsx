import { createSignal, For, Show } from "solid-js";
import { applyEdits, applyProposal, dismissProposal, lineDiff, openProposals } from "../engine/skillReflect";
import { openTask } from "../state/ui";
import type { SkillProposal } from "../state/types";
import type { Line } from "../ui/diffModel";
import { Icon } from "../ui/Icon";
import { Woven } from "../ui/Woven";
import { agoIn } from "../ui/bits";
import { t } from "../i18n";
import { GroupTitle } from "./Settings";
import "../styles/skill-proposals.css";

export interface ProposalSource {
  list: () => SkillProposal[];
  apply: (id: string) => Promise<unknown>;
  dismiss: (id: string) => void;
  openJob?: (taskId: string) => void;
}
const localProposals: ProposalSource = { list: openProposals, apply: applyProposal, dismiss: dismissProposal, openJob: openTask };

function Proposal(props: { p: SkillProposal; src: ProposalSource }) {
  const [busy, setBusy] = createSignal(false);
  const diff = () => {
    const after = applyEdits(props.p.base, props.p.edits);
    const out: Line[][] = [[]];
    for (const d of after == null ? [] : lineDiff(props.p.base, after)) {
      if (d.kind === "gap") out.push([]);
      else out[out.length - 1].push({ kind: d.kind === "same" ? "ctx" : d.kind, text: d.text });
    }
    return out.filter((h) => h.length);
  };
  return (
    <div class="sp-card">
      <div class="sp-head">
        <Icon name="skill" size={15} class="muted" />
        <b>{props.p.skill}</b>
        <span class="sp-when">{agoIn(props.p.at)}</span>
      </div>
      <p class="sp-diag">{props.p.diagnosis}</p>
      <div class="sp-jobs">
        <For each={props.p.lessons}>
          {(l) => (
            <button class="sp-job" disabled={!props.src.openJob} onClick={() => props.src.openJob?.(l.taskId)}>
              <span class="sp-job-title">{l.title ?? t("작업")}</span>
              <span class="sp-job-why">{l.problem.split(" · ").map((x) => t(x)).join(" · ")}</span>
            </button>
          )}
        </For>
      </div>
      <Show when={diff().length}>
        <div class="sp-diff" aria-label={t("바뀌는 내용")}>
          <For each={diff()}>{(h, i) => <><Show when={i()}><div class="dv-gap">⋯</div></Show><Woven lines={h} /></>}</For>
        </div>
      </Show>
      <Show when={props.p.why}>
        <p class="sp-why">
          <Icon name="arrow" size={13} />
          {props.p.why}
        </p>
      </Show>
      <div class="sp-foot">
        <span class="spacer" />
        <button class="btn ghost sm" disabled={busy()} onClick={() => props.src.dismiss(props.p.id)}>{t("무시")}</button>
        <button class="btn primary sm" disabled={busy()} onClick={() => (setBusy(true), void props.src.apply(props.p.id).finally(() => setBusy(false)))}>{t("적용")}</button>
      </div>
    </div>
  );
}

export function SkillProposals(props: { src?: ProposalSource }) {
  const src = () => props.src ?? localProposals;
  const list = () => [...src().list()].sort((a, b) => b.at - a.at);
  return (
    <Show when={list().length}>
      <GroupTitle title={t("다듬기 제안")} />
      <div class="sp-list">
        <For each={list()}>{(p) => <Proposal p={p} src={src()} />}</For>
      </div>
    </Show>
  );
}
