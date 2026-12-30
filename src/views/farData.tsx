import { onCleanup, Show, type JSX } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { askHost, hostName } from "../engine/hosts";
import { mirror } from "../state/mirror";
import { openTask, toast, type SettingsTab } from "../state/ui";
import { lang, t } from "../i18n";
import { FarSettingsPage } from "./FarSettingsPage";
import { PageHead } from "./Settings";
import { GroupNote } from "../ui/kit";

export const older = (e: unknown) => (e instanceof Error ? e.message : String(e)).startsWith("unknown:");

export function farFail(host: string, e: unknown) {
  const name = hostName(host);
  const msg = e instanceof Error ? e.message : String(e);
  toast(older(e) ? t("{name}의 Ondra를 업데이트하면 바꿀 수 있어요", { name }) : `${t("{name}의 설정을 바꾸지 못했어요", { name })}${msg && msg !== "bad request" ? ` · ${msg}` : ""}`, "bad");
}

export async function openFarJob(host: string, id: string, wait = 6_000): Promise<boolean> {
  const here = () => !!mirror.hosts[host]?.tasks.some((x) => x.id === id);
  for (const end = Date.now() + wait; !here() && Date.now() < end; ) await new Promise((f) => setTimeout(f, 150));
  if (here()) openTask(id);
  return here();
}

export function farData<T extends object>(host: string, page: string) {
  const [st, setSt] = createStore<{ v?: T; older?: boolean }>({});
  const load = () =>
    askHost<T>(host, "settingsRead", [page, lang()], 60_000).then(
      (v) => (setSt("v", reconcile(v, { merge: true }) as never), setSt("older", false)),
      (e) => older(e) && setSt("older", true),
    );
  void load();
  const again = () => void load();
  window.addEventListener("focus", again);
  onCleanup(() => window.removeEventListener("focus", again));
  return {
    data: () => st.v as T | undefined,
    older: () => !!st.older,
    load,
    show: (f: (v: T) => T) => st.v && setSt("v", reconcile(f(JSON.parse(JSON.stringify(st.v))), { merge: true }) as never),
    ask: <R,>(v: unknown, kind = page) => askHost<R>(host, "settingsWrite", [kind, v], 120_000),
    write: async (v: unknown, kind = page): Promise<boolean> => {
      try {
        await askHost(host, "settingsWrite", [kind, v], 120_000);
        return true;
      } catch (e) {
        farFail(host, e);
        return false;
      } finally {
        void load();
      }
    },
  };
}

export function FarLoaded(props: { host: string; tab: SettingsTab; ready: boolean; older: boolean; children: JSX.Element }) {
  return (
    <Show
      when={props.ready}
      fallback={
        <Show when={!props.older} fallback={<FarSettingsPage host={props.host} tab={props.tab} />}>
          <PageHead tab={props.tab} />
          <GroupNote>{t("불러오는 중…")}</GroupNote>
        </Show>
      }
    >
      {props.children}
    </Show>
  );
}
