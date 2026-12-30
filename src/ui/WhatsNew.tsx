import { createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { clip, clipUrl, type Shown } from "../engine/news";
import { lang, t } from "../i18n";
import { isDark } from "../lib/theme";
import { ignoredKey, noModifiers } from "../lib/shortcuts";
import { setSheetsOpen } from "../state/ui";
import { useDark } from "./dark";
import { Icon } from "./Icon";
import { OndraMark } from "./OndraMark";
import "./whatsNew.css";

function Clip(props: { id?: string; title: string }) {
  const dark = useDark();
  const [src] = createResource(() => clipUrl(props.id, dark()), (url) => clip(url).catch(() => ""));
  const [broken, setBroken] = createSignal(false);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  return (
    <Show when={clipUrl(props.id, dark()) && src() !== "" && !broken()} fallback={<div class="wn-stage wn-plain"><OndraMark size={96} /></div>}>
      <div class="wn-stage">
        <Show when={src()}>
          {(url) => <video class="wn-video" src={url()} aria-label={props.title} muted loop playsinline autoplay={!still} controls={still} disablepictureinpicture onError={() => setBroken(true)} />}
        </Show>
      </div>
    </Show>
  );
}

export function WhatsNew(props: { cards: Shown[]; onClose: () => void }) {
  const [at, setAt] = createSignal(0);
  const last = () => at() === props.cards.length - 1;
  const go = (by: number) => setAt((n) => Math.min(props.cards.length - 1, Math.max(0, n + by)));
  const next = () => (last() ? props.onClose() : go(1));
  const heading = () => t("{version} 새 소식", { version: props.cards[at()].version });
  let main!: HTMLButtonElement;
  let box!: HTMLDivElement;
  const key = (e: KeyboardEvent) => {
    if (ignoredKey(e) || !noModifiers(e)) return;
    const inside = box.contains(document.activeElement);
    if (!inside) main.focus({ preventScroll: true });
    const act = { Escape: props.onClose, ArrowRight: () => go(1), ArrowLeft: () => go(-1), ...(inside ? {} : { Enter: next }) }[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  };
  onMount(() => {
    window.addEventListener("keydown", key, true);
    setSheetsOpen((n) => n + 1);
    main.focus({ preventScroll: true });
    for (const c of props.cards) {
      const url = clipUrl(c.id, isDark());
      if (url) void clip(url).catch(() => {});
    }
  });
  onCleanup(() => (window.removeEventListener("keydown", key, true), setSheetsOpen((n) => Math.max(0, n - 1))));
  return (
    <Portal>
      <div class="backdrop wn-backdrop" onClick={props.onClose}>
        <div ref={box} class="sheet wn-sheet" role="dialog" aria-modal="true" aria-label={heading()} onClick={(e) => e.stopPropagation()}>
          <button class="icon-btn wn-x" title={t("닫기")} aria-label={t("닫기")} onClick={props.onClose}><Icon name="x" size={16} /></button>
          <Show when={props.cards[at()]} keyed>
            {(c) => (
              <>
                <Clip id={c.id} title={c[lang()].title} />
                <div class="wn-text" aria-live="polite">
                  <span class="wn-version">{heading()}</span>
                  <h2 class="wn-title">{c[lang()].title}</h2>
                  <ul class="wn-points"><For each={c[lang()].points}>{(p) => <li>{p}</li>}</For></ul>
                </div>
              </>
            )}
          </Show>
          <div class="wn-foot">
            <Show when={props.cards.length > 1}>
              <div class="wn-dots" role="img" aria-label={`${at() + 1} / ${props.cards.length}`}><For each={props.cards}>{(_, i) => <span classList={{ on: i() === at() }} />}</For></div>
            </Show>
            <span class="spacer" />
            <Show when={at() > 0}><button class="btn ghost" onClick={() => (go(-1), main.focus())}>{t("뒤로")}</button></Show>
            <button ref={main} class="btn primary" onClick={next}>{last() ? t("완료") : t("다음")}</button>
          </div>
        </div>
      </div>
    </Portal>
  );
}
