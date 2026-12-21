import { createSignal, Show } from "solid-js";
import { t } from "../i18n";
import { openLink } from "../ui/links";
import { setGuardAt } from "../engine/ruleGuards";
import type { Route, SpaceId } from "../state/types";
import { toast } from "../state/ui";
import { Icon } from "../ui/Icon";

type Guard = Extract<Route, { kind: "guard" }>;

export function GuardCard(props: { route: Guard; space: SpaceId }) {
  const g = () => props.route;
  const [busy, setBusy] = createSignal(false);
  const pick = async (on: boolean) => {
    if (busy() || !g().name) return;
    setBusy(true);
    try {
      await setGuardAt(props.space, g().name!, on);
    } catch (e) {
      toast(t("바꾸지 못했어요 · {e}", { e: e instanceof Error ? e.message : String(e) }), "bad");
    } finally {
      setBusy(false);
    }
  };
  const line = () => {
    const x = g();
    if (x.state === "making") return t("코드로 지키게 만드는 중이에요");
    if (x.state === "off" && x.name?.startsWith("offer:")) return t("코드로 만들지 못해서 메모리에만 남겨 뒀어요");
    if (x.state === "no" && x.how !== "guard") return t("메모리에만 둘게요");
    if (x.how === "repo") return x.state === "wait" ? t("검사로 만들어 PR로 올렸어요. 머지되면 코드가 지켜요") : t("이제 프로젝트 코드가 지켜요");
    if (x.how === "check") return x.state === "on" ? t("이제 일을 끝내기 전에 제가 확인해요") : t("이제 확인하지 않아요");
    return x.state === "on" ? t("이제 제가 막아요") : x.state === "no" ? t("막지 않을게요") : t("이제 막지 않아요");
  };
  const offer = () => g().state === "offer";
  const asks = () => offer() || (g().how === "guard" && g().state === "ask");
  const title = () => (offer() ? t("이거, 코드로 지킬까요?") : t("이거, 이제 제가 막을까요?"));
  return (
    <Show
      when={asks()}
      fallback={
        <div class="reply-note guard-note">
          <Icon name={g().how === "guard" ? "shield" : "check"} size={14} />
          <span>{line()} · {g().rule}</span>
          <Show when={g().pr}>{(url) => <button class="btn ghost sm" onClick={() => openLink(url())}>{t("PR 보기")}</button>}</Show>
        </div>
      }
    >
      <section class="rt-card guard-card" aria-label={title()}>
        <div class="rt-card-head">
          <Icon name="shield" size={14} />
          <b>{title()}</b>
          <Show when={g().where}><span class="rt-sub">{g().where}</span></Show>
        </div>
        <div class="guard-flow">
          <p class="guard-said">{g().rule}</p>
          <span class="guard-arrow" aria-hidden="true"><Icon name="arrow" size={14} /></span>
          <Show when={!offer()} fallback={<p class="guard-made">{g().how === "check" ? t("일을 끝내기 전에 제가 확인해요") : t("린트나 테스트로 만들어 PR로 올려요")}</p>}>
          <ul class="guard-ends">
            <Show when={g().blocks}><li class="stop"><Icon name="x" size={13} /><span><b>{t("막혀요")}</b> {g().blocks}</span></li></Show>
            <Show when={g().passes}><li class="pass"><Icon name="check" size={13} /><span><b>{t("그대로 돼요")}</b> {g().passes}</span></li></Show>
          </ul>
          </Show>
        </div>
        <div class="rt-card-acts">
          <button class="btn primary sm" disabled={busy()} onClick={() => void pick(true)}>{busy() ? t("바꾸는 중…") : offer() ? t("만들기") : t("켜기")}</button>
          <span class="spacer" />
          <button class="btn ghost sm" disabled={busy()} onClick={() => void pick(false)}>{offer() ? t("메모리에만 두기") : t("안 막기")}</button>
        </div>
      </section>
    </Show>
  );
}
