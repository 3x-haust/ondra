import { createResource, createSignal, For, type JSX, Show } from "solid-js";
import { editorOn, localCopy, revealOn, tooBig, type Where } from "../engine/far";
import { t } from "../i18n";
import { appsFor, openInEditor, openWith, revealLabel, saveCopy, type OpenApp } from "../lib/native";
import { toast } from "../state/ui";
import { Icon } from "./Icon";
import { openMenuAt, type MenuEntry } from "./taskMenu";

const PICKED = "ondra.openWith";
const picks = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(PICKED) ?? "{}") ?? {};
  } catch {
    return {};
  }
};
const [picked, setPicked] = createSignal(picks());
const kindOf = (path: string) => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? "";

export async function copyPath(path: string) {
  try {
    await navigator.clipboard.writeText(path);
    toast(t("경로를 복사했어요"));
  } catch {
    toast(t("복사하지 못했어요"), "bad");
  }
}

function AppIcon(props: { app?: OpenApp; size: number }) {
  const [bad, setBad] = createSignal("");
  return (
    <Show when={props.app?.icon && bad() !== props.app.icon ? props.app.icon : undefined} fallback={<Icon name="external" size={16} />}>
      {(src) => <img class="app-ic" src={src()} width={props.size} height={props.size} alt="" onError={() => setBad(src())} />}
    </Show>
  );
}

export function OpenWith(props: { path: string; host?: Where }) {
  let box!: HTMLSpanElement;
  const [apps] = createResource(
    () => !props.host && props.path,
    (p) => appsFor(p).catch(() => [] as OpenApp[]),
  );
  const list = () => (props.host ? [] : apps.latest ?? []);
  const main = () => list().find((a) => a.path === picked()[kindOf(props.path)]) ?? list()[0];
  const failed = () => toast(t("파일을 열지 못했어요"), "bad");
  const run = (app?: OpenApp) => {
    if (props.host) return void editorOn(props.host, props.path);
    void (app ? openWith(props.path, app.path) : openInEditor(props.path)).catch(failed);
  };
  const pick = (app: OpenApp) => {
    const next = { ...picked(), [kindOf(props.path)]: app.path };
    setPicked(next);
    try {
      localStorage.setItem(PICKED, JSON.stringify(next));
    } catch {}
    run(app);
  };
  const bring = async () => {
    if (!props.host) return props.path;
    for (const end = Date.now() + 60_000; Date.now() < end; ) {
      const at = localCopy(props.path, props.host);
      if (at) return at;
      if (tooBig(props.path, props.host)) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("no copy");
  };
  const items = (): MenuEntry[] => [
    ...list().map((a) => ({ id: a.path, label: a.name, icon: "external", image: <AppIcon app={a} size={20} />, run: () => pick(a) })),
    ...(list().length ? ["sep" as const] : []),
    { id: "reveal", label: props.host ? t("그 기기에서 보기") : revealLabel(), icon: "folder", run: () => void revealOn(props.host, props.path) },
    { id: "copy", label: t("경로 복사"), icon: "copy", run: () => void copyPath(props.path) },
    { id: "save", label: t("다른 이름으로 저장…"), icon: "download", run: () => void bring().then(saveCopy).catch(() => toast(t("저장하지 못했어요"), "bad")) },
  ];
  return (
    <span class="ow" ref={box}>
      <button class="ow-main" title={props.host ? t("그 기기에서 열기") : main() ? t("{app}에서 열기", { app: main()!.name }) : t("편집기에서 열기")} onClick={() => run(main())}>
        <AppIcon app={main()} size={20} />
        {t("열기")}
      </button>
      <button class="ow-more" aria-label={t("다른 앱으로 열기")} aria-haspopup="menu" onClick={(e) => openMenuAt(`open:${props.path}`, items, box.getBoundingClientRect(), e.detail === 0)}>
        <Icon name="down" size={12} />
      </button>
    </span>
  );
}

export function FileBar(props: { root: string; path: string; host?: Where; children?: JSX.Element; tree?: { on: boolean; toggle: () => void } }) {
  const full = () => `${props.root}/${props.path}`;
  const parts = () => props.path.split("/");
  return (
    <div class="fb">
      <button class="fb-path" title={full()} aria-label={t("경로 복사")} onClick={() => void copyPath(full())}>
        <For each={parts().slice(0, -1)}>{(p) => <span class="fb-dir">{p}</span>}</For>
        <span class="fb-name">{parts()[parts().length - 1]}</span>
      </button>
      <span class="spacer" />
      {props.children}
      <OpenWith path={full()} host={props.host} />
      <Show when={props.tree}>
        {(x) => (
          <button class="icon-btn sm" classList={{ on: x().on }} aria-pressed={x().on} title={t("파일 목록")} aria-label={t("파일 목록")} onClick={() => x().toggle()}>
            <Icon name="open" size={16} />
          </button>
        )}
      </Show>
    </div>
  );
}
