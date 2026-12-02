// Settings › 에이전트 with a connected device picked: that device's Discord agent settings on the same
// page this device's are (views/AgentSettings.tsx), read there (engine/remote.ts agentPage, agentRooms)
// and changed there (setAgentSetting): shown at once, then as that device has them. Read again when its
// agent changes and when the window comes back to the front.
import { createEffect, createResource, on, onCleanup, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { mirror } from "../state/mirror";
import { askHost, hostName } from "../engine/hosts";
import type { FarAgentPage } from "../engine/agentPage";
import type { AgentSettings } from "../state/types";
import { toast } from "../state/ui";
import { lang, t } from "../i18n";
import { AgentSettings as LocalAgentSettings, AgentSettingsPage } from "./AgentSettings";
import type { AgentSource, Room } from "./agentSource";
import { farPicked, PageHead, sharingDevices } from "./Settings";

/** the 에이전트 page: this device's settings, or the picked device's (an older Ondra there sends none) */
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
      <div class="set-group">
        <div class="empty-line">{props.loading ? t("불러오는 중…") : t("{name}의 Ondra를 업데이트하면 볼 수 있어요", { name: hostName(props.host) })}</div>
      </div>
    </>
  );
}

const older = (e: unknown) => (e instanceof Error ? e.message : String(e)).startsWith("unknown:");

/** a change sent there: each key as that device's settings take it (engine/appSettings.ts AGENT_SHARED) */
function changesOf(now: AgentSettings, patch: Partial<AgentSettings>): [string, unknown][] {
  const out: [string, unknown][] = [];
  // a new place picks its account again there, as here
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
  // read again as its agent changes there (its status, its settings) and when the window is back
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
  /** settings changed there, in order: shown here at once, then as that device has them */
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
    a: () => st.page?.a ?? { on: false, name: "메타몽" },
    hasToken: () => !!st.page?.token,
    status: () => st.page?.status ?? { state: "off" },
    hub: () => st.page?.hub,
    rooms: () => rooms() ?? [],
    choices: () => st.page?.choices ?? [],
    home: (channel) => st.page?.homes[channel ?? ""] ?? st.page?.homes[""] ?? "",
    accounts: (space) => st.page?.accounts[space] ?? [],
    pickAccount: (space) => !st.page?.farSpaces.includes(space ?? ""),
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

  return (
    <Show when={st.page} fallback={<Note host={props.host} loading={!st.older} />}>
      <AgentSettingsPage src={src} place={name()} />
    </Show>
  );
}
