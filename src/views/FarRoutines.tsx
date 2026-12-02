// Settings › 루틴 with a connected device picked: that device's routines on the same page this
// device's are (views/Routines.tsx), read there (engine/remote.ts routinesPage) and changed there
// (routineChange). A routine being made stays here until 저장. Read again after a change, when the
// window comes back to the front, and every little while (its next times move on).
import { createSignal, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { askHost, hostName } from "../engine/hosts";
import type { FarRoutinesPage, RoutineChange } from "../engine/routinesPage";
import type { Routine } from "../state/types";
import { toast } from "../state/ui";
import { lang, t } from "../i18n";
import { uid } from "../state/store";
import { RoutinesPage, type RoutineSource } from "./Routines";
import { PageHead } from "./Settings";
import { FarSettingsPage } from "./FarSettingsPage";

const older = (e: unknown) => (e instanceof Error ? e.message : String(e)).startsWith("unknown:");

export function FarRoutines(props: { host: string }) {
  const name = () => hostName(props.host);
  const [st, setSt] = createStore<{ page?: FarRoutinesPage; older?: boolean }>({});
  const load = () =>
    askHost<FarRoutinesPage>(props.host, "routinesPage", [lang()], 60_000).then(
      (p) => (setSt("page", reconcile(p, { key: "id", merge: true })), setSt("older", false)),
      (e) => older(e) && setSt("older", true),
    );
  void load();
  const again = () => void load();
  window.addEventListener("focus", again);
  const timer = setInterval(again, 30_000);
  onCleanup(() => (window.removeEventListener("focus", again), clearInterval(timer)));

  // the ones being made here, until 저장
  const [drafts, setDrafts] = createSignal<Routine[]>([]);
  const change = async (c: RoutineChange) => {
    try {
      const said = await askHost<string | null>(props.host, "routineChange", [c, lang()], 60_000);
      if (said) toast(said);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(older(e) ? t("{name}의 Ondra를 업데이트하면 바꿀 수 있어요", { name: name() }) : `${t("{name}의 설정을 바꾸지 못했어요", { name: name() })}${msg && msg !== "bad request" ? ` · ${msg}` : ""}`, "bad");
    } finally {
      void load();
    }
  };
  /** shown here at once, then as that device has it */
  const shown = (id: string, patch: Partial<Routine>) => setSt("page", "routines", (r) => r.id === id, (r) => ({ ...r, ...patch }));

  const src: RoutineSource = {
    spaces: () => st.page?.spaces ?? [],
    list: (space) => [...(st.page?.routines ?? []).filter((r) => r.space === space), ...drafts().filter((r) => r.space === space)],
    line: (r) => (r.draft ? t("아직 저장 안 함") : (st.page?.lines[r.id] ?? "")),
    projectName: (id) => st.page?.names[id],
    projects: (space) => st.page?.projects[space] ?? [],
    save: (id, patch) => {
      const d = drafts().find((x) => x.id === id);
      if (d) {
        setDrafts((l) => l.filter((x) => x.id !== id));
        const { draft: _d, enabled: _e, ...rest } = patch;
        return void change({ add: { space: d.space, alarm: d.alarm, patch: { title: d.title, prompt: d.prompt, when: d.when, mode: d.mode, quiet: d.quiet, project: d.project, ...rest } } });
      }
      shown(id, patch);
      void change({ save: id, patch });
    },
    add: (d) => {
      const id = uid("r");
      const now = Date.now();
      setDrafts((l) => [...l, { ...d, id, title: d.title, quiet: d.quiet ?? true, enabled: false, draft: true, createdAt: now, updatedAt: now, runs: 0 } as Routine]);
      return id;
    },
    remove: (id) => {
      if (drafts().some((x) => x.id === id)) return void setDrafts((l) => l.filter((x) => x.id !== id));
      // one made here and just sent there (its form closing) is not that device's to remove
      if (!st.page?.routines.some((x) => x.id === id)) return;
      setSt("page", "routines", (l) => l.filter((x) => x.id !== id));
      void change({ remove: id });
    },
    run: (id) => void change({ run: id }),
  };

  return (
    <Show
      when={st.page}
      fallback={
        // an older Ondra there: its page as it describes it
        <Show when={!st.older} fallback={<FarSettingsPage host={props.host} tab="routines" />}>
          <PageHead tab="routines" />
          <div class="set-group"><div class="empty-line">{t("불러오는 중…")}</div></div>
        </Show>
      }
    >
      <RoutinesPage src={src} />
    </Show>
  );
}
