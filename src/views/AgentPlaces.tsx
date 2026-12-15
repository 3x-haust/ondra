import { createResource, createSignal, For, Show, type Accessor } from "solid-js";
import { discordChannels, discordGuilds } from "../lib/native";
import { state } from "../state/store";
import type { AgentPlace } from "../state/types";
import { autoServices } from "../state/autoPick";
import { ownerDmChannel } from "../engine/discord";
import { APP, ownerDms, viaOf } from "../engine/messengers";
import { Logo } from "../ui/Logos";
import { Icon } from "../ui/Icon";
import { GroupTitle } from "./Settings";
import type { AgentSource, Room } from "./agentSource";
import { t } from "../i18n";

export type { Room };

const appOfRoom = (id: string) => {
  const v = viaOf(id);
  return v === "discord" ? {} : { app: v };
};

export async function findRooms(): Promise<Room[]> {
  const out: Room[] = [];
  const a = state.settings.agent;
  const dm = a ? await ownerDmChannel({ ...a, dmOn: "discord" }).catch(() => undefined) : undefined;
  if (dm && viaOf(dm) === "discord") out.push({ id: dm, name: "", server: "", dm: true });
  for (const d of await ownerDms().catch(() => [])) if (!out.some((r) => r.id === d.id)) out.push({ id: d.id, name: "", server: "", dm: true, app: d.via });
  for (const g of (await discordGuilds().catch(() => [])) ?? []) {
    for (const c of (await discordChannels(g.id).catch(() => [])) ?? []) if (c.kind === "text" && !out.some((r) => r.id === c.id)) out.push({ id: c.id, name: c.name, server: g.name, ...appOfRoom(c.id) });
  }
  return out;
}
export function useRooms(): Accessor<Room[]> {
  const [found] = createResource(() => state.settings.agent?.on, (on) => (on ? findRooms() : Promise.resolve([] as Room[])), { initialValue: [] });
  return () => found() ?? [];
}

const appName = (r: Pick<Room, "app">) => (r.app ? t(APP[r.app].ko) : "");
const dmName = (r: Pick<Room, "app">) => (r.app ? t("내 {app} DM", { app: appName(r) }) : t("내 DM"));
const serverName = (r: Room) => (r.app ? `${r.server} · ${appName(r)}` : r.server);

function roomName(rooms: Room[], id: string, saved?: string): { name: string; server?: string; dm?: boolean } {
  const r = rooms.find((x) => x.id === id);
  if (r) return r.dm ? { name: dmName(r), dm: true } : { name: `#${r.name}`, server: serverName(r) };
  const [name, ...server] = (saved ?? id).split(" · ");
  return name.startsWith("#") || server.length ? { name: name.startsWith("#") ? name : `#${name}`, server: server.join(" · ") } : { name, dm: true };
}
const roomLabel = (r: Room) => (r.dm ? dmName(r) : `#${r.name} · ${serverName(r)}`);

function Where(props: { src: AgentSource; space: string | undefined; account: string | undefined; home: string; set: (p: { space?: string; account?: string }) => void }) {
  return (
    <div class="ag-where">
      <select class="select" aria-label={t("워크스페이스")} value={props.space ?? ""} onChange={(e) => props.set({ space: e.currentTarget.value || undefined, account: undefined })}>
        <option value="">{t("없음")}</option>
        <For each={props.src.choices()}>
          {(d) => (
            <optgroup label={d.name}>
              <For each={d.spaces}>{(s) => <option value={s.id}>{`${d.name} › ${s.label}`}</option>}</For>
            </optgroup>
          )}
        </For>
      </select>
      <Show when={props.src.pickAccount(props.space)}>
      <select class="select" aria-label={t("AI 계정")} onChange={(e) => props.set({ space: props.space, account: e.currentTarget.value === "auto" ? undefined : e.currentTarget.value })}>
        <option value="auto" selected={!props.account || props.account === "auto"}>{t("자동")}</option>
        <For each={autoServices(props.src.accounts(props.home).map((x) => x.services ?? []))}>{(s) => <option value={`auto:${s}`} selected={props.account === `auto:${s}`}>{t("{service}만 자동", { service: s })}</option>}</For>
        <For each={props.src.accounts(props.home)}>{(x) => <option value={x.id} selected={props.account === x.id}>{x.label}</option>}</For>
      </select>
      </Show>
    </div>
  );
}

function AddRoom(props: { label: string; rooms: Room[]; pick: (r: Room) => void; class?: string }) {
  return (
    <Show when={props.rooms.length}>
      <label class={`prov-add ag-add ${props.class ?? ""}`}>
        <Icon name="plus" size={15} />
        <span>{props.label}</span>
        <select
          aria-label={props.label}
          value=""
          onChange={(e) => {
            const r = props.rooms.find((x) => x.id === e.currentTarget.value);
            e.currentTarget.value = "";
            if (r) props.pick(r);
          }}
        >
          <option value="" disabled>{props.label}</option>
          <For each={props.rooms}>{(r) => <option value={r.id}>{roomLabel(r)}</option>}</For>
        </select>
      </label>
    </Show>
  );
}

export function WorkPlaces(props: { src: AgentSource }) {
  const a = () => props.src.a();
  const rooms = () => props.src.rooms();
  const list = () => a().places ?? [];
  const save = (next: AgentPlace[]) => props.src.set({ places: next });
  const at = (i: number, p: Partial<AgentPlace>) => save(list().map((x, j) => (j === i ? { ...x, ...p } : x)));
  const open = () => rooms().filter((r) => !list().some((p) => p.channel === r.id));
  const allSub = () => (!a().space ? t("프로젝트 이름으로 공간을 찾고, 모르면 물어봐요") : list().length ? t("아래 채널 말고 전부") : t("시킨 일은 여기서 해요"));
  return (
    <>
      <GroupTitle title={t("일하는 곳")} />
      <div class="set-group prov-list">
        <div class="prov-row">
          <span class="prov-logo"><Icon name="globe" size={16} /></span>
          <div class="prov-text">
            <span class="prov-title">{t("모든 채널")}</span>
            <span class="prov-sub">{allSub()}</span>
          </div>
          <span class="spacer" />
          <Where src={props.src} space={a().space} account={a().account} home={props.src.home()} set={(p) => props.src.set({ space: p.space, account: p.account })} />
          <span class="ag-gap" />
        </div>
        <For each={list()}>
          {(p, i) => {
            const n = () => roomName(rooms(), p.channel, p.label);
            return (
              <div class="prov-row">
                <span class="prov-logo ag-hash">
                  <Show when={viaOf(p.channel) === "discord"} fallback={<Logo name={viaOf(p.channel)} size={15} mono />}>
                    {n().dm ? <Icon name="at" size={15} /> : "#"}
                  </Show>
                </span>
                <div class="prov-text">
                  <span class="prov-title">{n().name.replace(/^#/, "")}</span>
                  <Show when={n().server}><span class="prov-sub">{n().server}</span></Show>
                </div>
                <span class="spacer" />
                <Where src={props.src} space={p.space} account={p.account} home={props.src.home(p.channel)} set={(w) => at(i(), w)} />
                <button class="icon-btn sm prov-more" title={t("빼기")} aria-label={t("빼기")} onClick={() => save(list().filter((_, j) => j !== i()))}>
                  <Icon name="x" size={14} />
                </button>
              </div>
            );
          }}
        </For>
        <AddRoom label={t("채널 따로 정하기")} rooms={open()} pick={(r) => save([...list(), { channel: r.id, label: roomLabel(r) }])} />
      </div>
    </>
  );
}

export function TalkRooms(props: { src: AgentSource }) {
  const rooms = () => props.src.rooms();
  const ids = () => props.src.a().channels ?? [];
  const [typing, setTyping] = createSignal("");
  const add = (id: string) => id && !ids().includes(id) && props.src.set({ channels: [...ids(), id] });
  return (
    <div class="ag-chips">
      <Show when={ids().length} fallback={<span class="set-quiet">{t("부르는 곳 어디서나")}</span>}>
        <For each={ids()}>
          {(id) => (
            <span class="ag-chip">
              {roomName(rooms(), id).name}
              <button class="ag-chip-x" title={t("빼기")} aria-label={t("빼기")} onClick={() => props.src.set({ channels: ids().filter((x) => x !== id) })}>
                <Icon name="x" size={11} />
              </button>
            </span>
          )}
        </For>
      </Show>
      <Show
        when={rooms().length}
        fallback={
          <input
            class="input ag-id"
            inputmode="numeric"
            placeholder={t("채널 ID")}
            aria-label={t("채널 ID")}
            value={typing()}
            onInput={(e) => setTyping(e.currentTarget.value.replace(/\D/g, ""))}
            onKeyDown={(e) => e.key === "Enter" && (add(typing()), setTyping(""))}
          />
        }
      >
        <label class="ag-chip ag-chip-add" title={t("채널 추가")}>
          <Icon name="plus" size={12} />
          <select
            aria-label={t("채널 추가")}
            value=""
            onChange={(e) => {
              add(e.currentTarget.value);
              e.currentTarget.value = "";
            }}
          >
            <option value="" disabled>{t("채널 추가")}</option>
            <For each={rooms().filter((r) => !r.dm && !ids().includes(r.id))}>{(r) => <option value={r.id}>{roomLabel(r)}</option>}</For>
          </select>
        </label>
      </Show>
    </div>
  );
}
