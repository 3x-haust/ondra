import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { farError, readText, statOf, writeText, type Where } from "../engine/far";
import type { Opened } from "../drawing/page";
import { lang, t } from "../i18n";
import { toast } from "../state/ui";
import { useDark } from "./dark";
import { Failed } from "./kit";
import { openLink } from "./links";

export function Drawing(props: { path: string; host?: Where }) {
  const [again, setAgain] = createSignal(0);
  return (
    <Show when={`${again()}|${props.host ?? ""}|${props.path}`} keyed>
      {(_) => <Canvas path={props.path} host={props.host} retry={() => setAgain((n) => n + 1)} />}
    </Show>
  );
}

function Canvas(props: { path: string; host?: Where; retry: () => void }) {
  const { path, host } = props;
  const [frame, setFrame] = createSignal<HTMLIFrameElement>();
  const [opened, setOpened] = createSignal<Opened>();
  const [error, setError] = createSignal<string>();
  const dark = useDark();
  let told = false;

  const disk = {
    stat: () => statOf(host, path).then((s) => s?.modified ?? null),
    read: async () => {
      const f = await readText(host, path);
      if (f.text === null) throw new Error("파일이 너무 커요");
      return { text: f.text, modified: f.modified ?? 0 };
    },
    write: (text: string, expect: number) => writeText(host, path, text, expect),
  };
  const open = async () => {
    try {
      const start = frame()?.contentWindow?.openDrawing;
      if (!start) return;
      setOpened(
        await start({
          disk,
          every: host ? 3000 : 700,
          dark: dark(),
          lang: lang(),
          failed: () => {
            if (!told) toast(t("그림을 저장하지 못했어요"), "bad");
            told = true;
          },
          link: (url) => void openLink(url),
        }),
      );
    } catch (e) {
      const why = String((e as Error)?.message ?? e);
      setError(/[가-힣]/.test(why) || host ? farError(e) : "");
    }
  };

  createEffect(on(dark, (on) => opened()?.dark(on), { defer: true }));
  onCleanup(() => void opened()?.flush());

  return (
    <Show when={error() === undefined} fallback={<Failed title={t("그림을 열지 못했어요")} error={error()} retry={props.retry} />}>
      <iframe class="aframe" classList={{ "draw-wait": !opened() }} ref={setFrame} src="/drawing.html" title={path.split("/").pop()} onLoad={() => void open()} />
    </Show>
  );
}
