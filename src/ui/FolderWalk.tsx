import { createSignal, For, Show } from "solid-js";
import { t } from "../i18n";
import { setWalking, walking } from "../state/folderWalk";
import { toast } from "../state/ui";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";

export function FolderWalk() {
  const [naming, setNaming] = createSignal(false);
  const close = (p: string | null) => {
    walking()?.done(p);
    setNaming(false);
    setWalking(undefined);
  };
  const go = (path: string) => {
    const w = walking();
    setNaming(false);
    if (w) void w.ways.list(path).then((r) => setWalking({ ...w, at: r.path, dirs: r.dirs }), (e) => toast(e instanceof Error ? e.message : String(e), "bad"));
  };
  const make = (name: string) => {
    const w = walking();
    setNaming(false);
    if (w?.ways.make && name.trim()) void w.ways.make(w.at, name.trim()).then((r) => setWalking({ ...w, at: r.path, dirs: r.dirs }), (e) => toast(e instanceof Error ? e.message : String(e), "bad"));
  };
  return (
    <Show when={walking()}>
      {(w) => (
        <Sheet
          title={w().title}
          class="sp-sheet"
          onClose={() => close(null)}
          foot={
            <>
              <code class="muted">{w().at}</code>
              <span class="spacer" />
              <button class="btn sm" onClick={() => close(null)}>{t("취소")}</button>
              <button class="btn primary sm" onClick={() => close(w().at)}>{t("이 폴더 선택")}</button>
            </>
          }
        >
          <div class="set-group">
            <Show when={!/^([A-Za-z]:)?\/?$/.test(w().at)}>
              <button class="set-row" style={{ width: "100%" }} onClick={() => go(`${w().at}/..`)}>
                <Icon name="back" size={14} />
                <span>{t("위로")}</span>
              </button>
            </Show>
            <For each={w().dirs} fallback={<div class="empty-line">{t("폴더 없음")}</div>}>
              {(d) => (
                <button class="set-row" style={{ width: "100%" }} onClick={() => go(`${w().at}/${d}`)}>
                  <Icon name="folder" size={14} />
                  <span>{d}</span>
                </button>
              )}
            </For>
            <Show when={w().ways.make}>
              <Show
                when={naming()}
                fallback={
                  <button class="set-row" style={{ width: "100%" }} onClick={() => setNaming(true)}>
                    <Icon name="plus" size={14} />
                    <span>{t("새 폴더")}</span>
                  </button>
                }
              >
                <div class="set-row">
                  <input
                    class="input"
                    aria-label={t("새 폴더")}
                    spellcheck={false}
                    ref={(el) => setTimeout(() => el.focus(), 0)}
                    onKeyDown={(e) => {
                      if (e.isComposing) return;
                      if (e.key === "Enter") make(e.currentTarget.value);
                      if (e.key === "Escape") (e.stopPropagation(), setNaming(false));
                    }}
                  />
                </div>
              </Show>
            </Show>
          </div>
        </Sheet>
      )}
    </Show>
  );
}
