import { farFace, FarPets, farPets } from "./PetSettings";
import { freshAgent } from "../lib/freshAgent";
import { createEffect, createResource, createSignal, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { mirror } from "../state/mirror";
import { askHost, hostName } from "../engine/hosts";
import type { FarAgentPage } from "../engine/agentPage";
import type { AgentSettings } from "../state/types";
import { toast } from "../state/ui";
import { lang, t } from "../i18n";
import { AgentSettings as LocalAgentSettings, AgentSettingsPage } from "./AgentSettings";
import type { AgentSource, Room } from "./agentSource";
import { farPicked, GroupTitle, PageHead, sharingDevices } from "./Settings";
import { CallModelPicker } from "../ui/CallModelPicker";
import { AgentMessengers, farMessengers } from "./AgentMessengers";
import { GroupNote } from "../ui/kit";

export function AgentPage() {
  return (
    <Show when={farPicked(sharingDevices())} keyed fallback={<LocalAgentSettings />}>
      {(host) => (
        <Show when={mirror.hosts[host]?.agent} fallback={<Note host={host} />}>
          <FarAgentSettings host={host} />
        </Show>
      )}
    </Show>
  );
}

function Note(props: { host: string; loading?: boolean }) {
  return (
    <>
      <PageHead tab="agent" />
      <GroupNote>{props.loading ? t("불러오는 중…") : t("{name}의 Ondra를 업데이트하면 볼 수 있어요", { name: hostName(props.host) })}</GroupNote>
      <Show when={!props.loading}><FarPets host={props.host} far={farPets(props.host)} /></Show>
    </>
  );
}

const older = (e: unknown) => (e instanceof Error ? e.message : String(e)).startsWith("unknown:");

function changesOf(now: AgentSettings, patch: Partial<AgentSettings>): [string, unknown][] {
  const out: [string, unknown][] = [];
  const moved = "space" in patch && (patch.space ?? "") !== (now.space ?? "");
  if (moved) out.push(["agent.space", patch.space ?? "none"]);
  else if ("account" in patch && (patch.account ?? "") !== (now.account ?? "")) out.push(["agent.account", patch.account ?? "auto"]);
  if ("places" in patch) out.push(["agent.places", patch.places ?? []]);
  if ("channels" in patch) out.push(["agent.channels", patch.channels ?? []]);
  if ("others" in patch) out.push(["agent.others", patch.others !== false]);
  if ("voice" in patch) out.push(["agent.voice", patch.voice ?? ""]);
  if ("name" in patch) out.push(["agent.name", patch.name ?? ""]);
  if ("ownerId" in patch) out.push(["agent.ownerId", patch.ownerId ?? ""]);
  return out;
}

function FarAgentSettings(props: { host: string }) {
  const name = () => hostName(props.host);
  const [st, setSt] = createStore<{ page?: FarAgentPage; older?: boolean }>({});
  const load = () =>
    askHost<FarAgentPage>(props.host, "agentPage", [lang()], 60_000).then(
      (p) => (setSt("page", reconcile(p, { merge: true })), setSt("older", false)),
      (e) => older(e) && setSt("older", true),
    );
  createEffect(on(() => JSON.stringify(mirror.hosts[props.host]?.agent ? { ...mirror.hosts[props.host].agent, notes: undefined, routines: undefined } : null), () => void load()));
  createEffect(on(() => mirror.hosts[props.host]?.hub, () => void load(), { defer: true }));
  const again = () => void load();
  window.addEventListener("focus", again);
  onCleanup(() => window.removeEventListener("focus", again));
  const [rooms, { refetch: findRooms }] = createResource(
    () => (st.page?.a.on ? props.host : undefined),
    (h) => askHost<Room[]>(h, "agentRooms", [], 60_000).catch(() => [] as Room[]),
    { initialValue: [] },
  );

  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    toast(older(e) ? t("{name}의 Ondra를 업데이트하면 바꿀 수 있어요", { name: name() }) : `${t("{name}의 설정을 바꾸지 못했어요", { name: name() })}${msg && msg !== "bad request" ? ` · ${msg}` : ""}`, "bad");
  };
  const send = async (changes: [string, unknown][]) => {
    try {
      for (const [k, v] of changes) await askHost(props.host, "setAgentSetting", [k, v], 60_000);
    } catch (e) {
      fail(e);
      throw e;
    } finally {
      void load();
    }
  };

  const src: AgentSource = {
    a: () => st.page?.a ?? freshAgent(),
    canRun: () => !!st.page?.token,
    status: () => st.page?.status ?? { state: "off" },
    hub: () => st.page?.hub,
    rooms: () => rooms() ?? [],
    choices: () => st.page?.choices ?? [],
    home: (channel) => st.page?.homes[channel ?? ""] ?? st.page?.homes[""] ?? "",
    accounts: (space) => st.page?.accounts[space] ?? [],
    pickAccount: (space) => !st.page?.farSpaces.includes(space ?? "") || (st.page?.accounts[space ?? ""]?.length ?? 0) > 0,
    set: (patch) => {
      const now = src.a();
      const changes = changesOf(now, patch);
      if (!changes.length) return;
      setSt("page", "a", (x) => ({ ...x, ...patch }));
      void send(changes).catch(() => {});
    },
    saveToken: async (v) => {
      await send([["agent.tokenValue", v]]);
      void findRooms();
    },
    take: async () => {
      await send([["agent.on", true]]);
      void findRooms();
    },
    turnOff: () => {
      setSt("page", "a", "on", false);
      void send([["agent.on", false]]).catch(() => {});
    },
  };

  const pets = farPets(props.host);
  const [changing, setChanging] = createSignal(false);
  const selectModel = async (id: string) => {
    if (changing()) return;
    setChanging(true);
    try {
      await askHost(props.host, "setAgentSetting", ["agent.callModel", id], 60_000);
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setChanging(false);
    }
  };
  const messengers = farMessengers({ host: props.host, a: src.a, page: () => st.page?.messengers, loaded: () => !!st.page, reload: () => void load() });

  return (
    <Show when={st.page} fallback={<Note host={props.host} loading={!st.older} />}>
      <AgentSettingsPage src={src} place={name()} face={farFace(pets)} look={<FarPets host={props.host} far={pets} />} messengers={<>
        <AgentMessengers src={messengers} agent={src} />
        <Show when={st.page?.callModels}>{(page) => (
          <section class="agent-calls" data-set={t("음성·영상 통화")}>
            <GroupTitle title={t("음성·영상 통화")} />
            <div class="set-group call-group">
              <CallModelPicker remote agent={src.a().name} page={page()} busy={changing()} set={(id) => void selectModel(id)} />
            </div>
          </section>
        )}</Show>
      </>} />
    </Show>
  );
}
