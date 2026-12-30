import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import { setState, state, ownSpaces } from "../state/store";
import { mirror } from "../state/mirror";
import { addHost, disconnectHost, hiddenProjects, hostName, reconnect, showHostProject } from "../engine/hosts";
import { answerPair, connectLink, dropDevice, getReady, keepAwake, remote, removeDevice, setDeviceSpaces, stopJobsFrom } from "../engine/remote";
import { jobsFrom } from "../engine/remoteRules";
import { hostState, thisComputer } from "../ui/ComputerPicker";
import { LookPop, lookItems, type Mac } from "../ui/MacBar";
import { lookOf, sentLook, type Look } from "../state/look";
import { toast } from "../state/ui";
import { ago } from "../ui/bits";
import { Icon } from "../ui/Icon";
import { confirmAsk, type MenuEntry, type MenuItem } from "../ui/taskMenu";
import { farData, FarLoaded } from "./farData";
import { GroupTitle, PageHead, Row, Switch_ } from "./Settings";
import { t } from "../i18n";
import { MoreButton } from "../ui/kit";

const [mine] = createResource(() => import("@tauri-apps/api/app").then((m) => m.getVersion()).catch(() => ""));

export interface DeviceView {
  id: string;
  name: string;
  uses: boolean;
  dot: string;
  said: string;
  projects: number;
  spaces?: number;
  version?: { mine: string; theirs: string };
  hidden: { id: string; name: string }[];
  reconnect: boolean;
  connect?: "disconnect" | "reconnect" | "drop";
  may: { id: string; label: string; on: boolean }[];
  jobs: number;
  look?: Look;
}
export interface RemoteView {
  me?: Look & { name: string };
  devices: DeviceView[];
  leaving: string[];
  awake: { shown: boolean; on: boolean; desc: string };
  asks: { conn: number; name: string }[];
}

export function remoteView(version: string): RemoteView {
  const ids = (state.settings.hosts ?? []).map((h) => h.id);
  const all = [...ids, ...remote().devices.map((d) => d.id).filter((id) => !ids.includes(id))];
  const ua = navigator.userAgent;
  return {
    me: { ...lookOf(state.settings.thisMac), name: state.settings.thisMac?.name || thisComputer() },
    devices: all.map((id): DeviceView => {
      const host = state.settings.hosts?.find((x) => x.id === id);
      const dev = remote().devices.find((d) => d.id === id);
      const h = mirror.hosts[id];
      const live = Object.values(remote().live).some((d) => d.id === id);
      const theirs = h?.info?.version;
      const may = state.settings.deviceSpaces?.[id] ?? ownSpaces().map((x) => x.id);
      return {
        id,
        name: host?.name ?? dev?.name ?? "Mac",
        uses: !!host,
        dot: host ? (h?.status ?? (host.off ? "off" : "connecting")) : live ? "ok" : "lost",
        said: host ? hostState(id) : live ? t("연결됨") : t("{ago} 접속", { ago: ago(dev!.lastSeen) }),
        projects: (state.settings.hostProjects ?? []).filter((l) => l.host === id).length,
        ...(dev && !allSpaces(id) ? { spaces: state.settings.deviceSpaces?.[id]?.length ?? 0 } : {}),
        ...(theirs && version && theirs !== version ? { version: { mine: version, theirs } } : {}),
        hidden: hiddenProjects(id),
        reconnect: !!host && h?.status !== "ok" && h?.status !== "waiting",
        connect: host ? (host.off ? "reconnect" : "disconnect") : live ? "drop" : undefined,
        may: dev && ownSpaces().length > 1 ? ownSpaces().map((x) => ({ id: x.id, label: t(x.label), on: may.includes(x.id) })) : [],
        jobs: jobsFrom(state.tasks, id).length,
        ...(host ? { look: lookOf(host) } : {}),
      };
    }),
    leaving: (state.settings.leaving ?? []).map((l) => l.name),
    awake: {
      shown: /Macintosh|Windows|Linux/.test(ua),
      on: !!state.settings.remoteAwake,
      desc: /Windows/.test(ua) ? t("다른 기기와 연결돼 있는 동안 이 PC가 잠들지 않아요") : /Macintosh/.test(ua) ? t("전원에 연결돼 있는 동안 이 Mac이 잠들지 않아요") : t("Ondra가 켜져 있는 동안 이 기기가 잠들지 않아요"),
    },
    asks: remote().asks.map((x) => ({ conn: x.conn, name: x.device.name })),
  };
}

export interface RemoteSource {
  view: () => RemoteView | undefined;
  device?: string;
  rename: (id: string, name: string) => void;
  reconnect: (id: string) => void;
  connect: (id: string, how: NonNullable<DeviceView["connect"]>) => void;
  setSpaces: (id: string, spaces: string[] | undefined) => void;
  stopJobs: (id: string) => Promise<number>;
  remove: (id: string) => void;
  show: (host: string, project: string) => void;
  link: () => Promise<{ link?: string; until?: number }>;
  add: (link: string) => Promise<boolean>;
  awake: (on: boolean) => void;
  answer?: (conn: number, ok: boolean) => void;
  look?: (id: string, patch: Look) => void;
}

const localRemote = (): RemoteSource => ({
  view: () => remoteView(mine() ?? ""),
  rename: (id, name) => setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === id ? { ...x, name } : x))),
  reconnect,
  connect: (id, how) => (how === "reconnect" ? reconnect(id) : how === "drop" ? dropDevice(id) : (disconnectHost(id), dropDevice(id))),
  setSpaces: setDeviceSpaces,
  stopJobs: async (id) => stopJobsFrom(id),
  remove: (id) => void removeDevice(id),
  show: showHostProject,
  link: async () => ({ link: await connectLink(), until: remote().pair?.until }),
  add: (link) => addHost(link),
  awake: (v) => (setState("settings", "remoteAwake", v), keepAwake()),
});

const lookMac = (id: string, name: string, look: Look | undefined): Mac => ({ ...look, id, name, local: false });
const looks = (src: RemoteSource, id: string, mac: () => Mac | undefined, at: () => DOMRect): MenuItem[] =>
  src.look ? lookItems(`there:${id}`, at, { mac: () => { const m = mac(); return m && { ...m, id: `there:${id}` }; }, set: (patch) => src.look!(id, patch) }) : [];

function OwnRow(props: { src: RemoteSource }) {
  const me = () => props.src.view()!.me!;
  let end!: HTMLDivElement;
  const [naming, setNaming] = createSignal(false);
  const rename = (v: string) => {
    if (!naming()) return;
    setNaming(false);
    const next = v.trim();
    if (next && next !== me().name) props.src.look!("", { name: next });
  };
  return (
    <div class="set-row cn-host">
      <div class="set-label">
        <span class="cn-dot is-ok" aria-hidden="true" />
        <Icon name="monitor" size={16} class="muted" />
        <Show when={naming()} fallback={<button class="cn-name" title={t("이름 바꾸기")} onClick={() => setNaming(true)}><b>{me().name}</b></button>}>
          <input
            class="input cn-name-input"
            aria-label={t("이름")}
            value={me().name}
            maxlength={40}
            ref={(el) => setTimeout(() => (el.focus(), el.select()), 0)}
            onBlur={(e) => rename(e.currentTarget.value)}
            onKeyDown={(e) => (e.key === "Enter" && !e.isComposing ? rename(e.currentTarget.value) : e.key === "Escape" && (e.stopPropagation(), setNaming(false)))}
          />
        </Show>
      </div>
      <div class="set-value" ref={end}>
        <MoreButton id="device:own" items={() => [{ id: "rename", label: t("이름 바꾸기"), icon: "pencil", run: () => setNaming(true) }, ...looks(props.src, "", () => lookMac("", me().name, me()), () => end.getBoundingClientRect())]} />
      </div>
    </div>
  );
}

function DeviceRow(props: { d: DeviceView; src: RemoteSource }) {
  const d = () => props.d;
  let end!: HTMLDivElement;
  const own = () => (d().look ? looks(props.src, d().id, () => lookMac(d().id, d().name, props.src.view()?.devices.find((x) => x.id === d().id)?.look), () => end.getBoundingClientRect()) : []);
  const [naming, setNaming] = createSignal(false);
  const rename = (v: string) => {
    setNaming(false);
    const next = v.trim();
    if (next && next !== d().name) props.src.rename(d().id, next);
  };
  return (
    <>
      <div class="set-row cn-host">
        <div class="set-label">
          <span class={`cn-dot is-${d().dot}`} aria-hidden="true" />
          <Icon name="monitor" size={16} class="muted" />
          <Show
            when={naming()}
            fallback={
              <Show when={d().uses} fallback={<b>{d().name}</b>}>
                <button class="cn-name" title={t("이름 바꾸기")} onClick={() => setNaming(true)}>
                  <b>{d().name}</b>
                </button>
              </Show>
            }
          >
            <input
              class="input cn-name-input"
              aria-label={t("이름")}
              value={d().name}
              ref={(el) => setTimeout(() => (el.focus(), el.select()), 0)}
              onBlur={(e) => rename(e.currentTarget.value)}
              onKeyDown={(e) => (e.key === "Enter" ? rename(e.currentTarget.value) : e.key === "Escape" && (e.stopPropagation(), setNaming(false)))}
            />
          </Show>
          <span class="muted">{d().said}</span>
          <Show when={d().projects}>
            <span class="muted cn-count">· {t("프로젝트 {n}개", { n: d().projects })}</span>
          </Show>
          <Show when={d().spaces !== undefined}>
            <span class="muted cn-count">· {t("워크스페이스 {n}개", { n: d().spaces! })}</span>
          </Show>
          <Show when={d().version}>
            {(v) => <span class="cn-ver" title={t("두 기기의 Ondra 버전이 달라요: 이 기기 {a}, 다른 기기 {b}", { a: v().mine, b: v().theirs })}>{t("버전 다름")}</span>}
          </Show>
        </div>
        <div class="set-value" ref={end}>
          <Show when={d().reconnect}>
            <button class="btn sm" onClick={() => props.src.reconnect(d().id)}>
              <Icon name="refresh" size={13} />
              {t("다시 연결")}
            </button>
          </Show>
          <MoreButton id={`device:${d().id}`} items={() => deviceMenu(d(), props.src, () => setNaming(true), own())} />
        </div>
      </div>
      <For each={d().hidden}>
        {(p) => (
          <div class="set-row cn-proj">
            <div class="set-label">
              <Icon name="eyeOff" size={14} class="muted" />
              <span class="muted">{p.name}</span>
            </div>
            <div class="set-value">
              <button class="btn sm ghost" onClick={() => props.src.show(d().id, p.id)}>{t("다시 보이기")}</button>
            </div>
          </div>
        )}
      </For>
    </>
  );
}

function LeavingRow(props: { name: string }) {
  return (
    <div class="set-row cn-host">
      <div class="set-label">
        <span class="cn-dot is-off" aria-hidden="true" />
        <Icon name="monitor" size={16} class="muted" />
        <span class="muted">{props.name}</span>
        <span class="muted">{t("연결되면 다른 기기에서도 이 기기를 제거해요")}</span>
      </div>
    </div>
  );
}

function AddDevice(props: { src: RemoteSource }) {
  const [open, setOpen] = createSignal(false);
  const [link, setLink] = createSignal("");
  const [until, setUntil] = createSignal(0);
  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(tick));
  const left = () => Math.max(0, until() - now());
  const mmss = () => {
    const s = Math.ceil(left() / 1000);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  const show = () => (props.src.device || getReady(), setOpen(true));
  const copy = async () => {
    const l = await props.src.link().catch(() => ({}) as { link?: string; until?: number });
    if (!l.link) return toast(t("아직 연결을 준비하고 있어요"), "bad");
    setUntil(l.until ?? 0);
    await navigator.clipboard.writeText(l.link);
    toast(t("연결 링크를 복사했어요"));
  };
  const add = async () => {
    if (await props.src.add(link()).catch(() => false)) {
      setLink("");
      setOpen(false);
    } else toast(t("연결 링크가 아니에요"), "bad");
  };
  return (
    <Show
      when={open()}
      fallback={
        <button class="set-row cn-add" onClick={show}>
          <Icon name="plus" size={15} />
          <span>{t("기기 추가")}</span>
        </button>
      }
    >
      <div class="set-row">
        <div class="set-label cn-stack">
          <b>{props.src.device ? t("{name}의 연결 링크", { name: props.src.device }) : t("이 기기의 연결 링크")}</b>
          <span class="muted cn-hint">{left() ? t("한 번만 쓸 수 있어요 · {t} 뒤 만료", { t: mmss() }) : t("연결할 기기의 기기 추가에 붙여 넣어요")}</span>
        </div>
        <div class="set-value">
          <button class="btn sm" onClick={() => void copy()}>
            <Icon name="copy" size={13} />
            {t("연결 링크 복사")}
          </button>
        </div>
      </div>
      <div class="set-row col">
        <form class="cn-form" onSubmit={(e) => (e.preventDefault(), void add())}>
          <input class="input" ref={(el) => setTimeout(() => el.focus(), 0)} placeholder="ondra://connect/…" aria-label={t("다른 기기의 연결 링크")} value={link()} onInput={(e) => setLink(e.currentTarget.value)} />
          <button class="btn sm primary" type="submit" disabled={!link().trim()}>{t("연결")}</button>
          <button class="btn sm ghost" type="button" onClick={() => setOpen(false)}>{t("취소")}</button>
        </form>
      </div>
    </Show>
  );
}

const allSpaces = (id: string) => !state.settings.deviceSpaces?.[id];

function deviceMenu(d: DeviceView, src: RemoteSource, rename: () => void, look: MenuItem[] = []): MenuEntry[] {
  const toggle = (space: string) => {
    const may = d.may.filter((x) => x.on).map((x) => x.id);
    const next = may.includes(space) ? may.filter((x) => x !== space) : [...may, space];
    src.setSpaces(d.id, d.may.every((x) => next.includes(x.id)) ? undefined : next);
  };
  const stop = () =>
    confirmAsk({
      title: t("{name}에서 시킨 작업 {n}개를 멈추고 보관할까요?", { name: d.name, n: d.jobs }),
      action: t("멈추고 보관"),
      run: () => void src.stopJobs(d.id).then((n) => toast(t("작업 {n}개를 보관했어요", { n }))),
    });
  const remove = () => {
    const body = t("두 기기 모두 서로를 더 쓸 수 없어요");
    confirmAsk({
      title: t("{name}을(를) 제거할까요?", { name: d.name }),
      body: d.jobs ? `${body} · ${t("그 기기에서 시킨 작업 {n}개는 계속 돌아요", { n: d.jobs })}` : body,
      action: t("제거"),
      danger: true,
      run: () => src.remove(d.id),
    });
  };
  const connect: MenuItem[] = d.connect === "reconnect" ? [{ id: "reconnect", label: t("다시 연결"), icon: "refresh", run: () => src.connect(d.id, "reconnect") }] : d.connect ? [{ id: "disconnect", label: t("연결 끊기"), icon: "unplug", run: () => src.connect(d.id, d.connect!) }] : [];
  const groups: MenuItem[][] = [
    [...(d.uses ? [{ id: "rename", label: t("이름 바꾸기"), icon: "pencil", run: rename }] : []), ...connect],
    look,
    d.may.map((s) => ({ id: `space:${s.id}`, label: s.label, icon: "folder", checked: s.on, run: () => toggle(s.id) })),
    d.jobs ? [{ id: "jobs", label: t("그 기기에서 시킨 작업 {n}개 정리", { n: d.jobs }), icon: "archive", run: stop }] : [],
    [{ id: "remove", label: t("제거"), icon: "trash", danger: true, run: remove }],
  ];
  return groups.filter((g) => g.length).flatMap((g, i): MenuEntry[] => (i ? ["sep", ...g] : g));
}

export function RemoteSettings() {
  return <RemotePage src={localRemote()} />;
}

export function FarRemote(props: { host: string }) {
  const far = farData<RemoteView>(props.host, "remote");
  const timer = setInterval(() => !document.hidden && !waiting.size && void far.load(), 5000);
  onCleanup(() => clearInterval(timer));
  const op = (o: Record<string, unknown>) => void far.write(o);
  const waiting = new Map<string, Look>();
  let later: ReturnType<typeof setTimeout> | undefined;
  const sendLooks = () => {
    clearTimeout(later);
    for (const [id, patch] of waiting) op({ op: "look", id, patch: sentLook(patch) });
    waiting.clear();
  };
  onCleanup(sendLooks);
  const src: RemoteSource = {
    view: far.data,
    device: hostName(props.host),
    rename: (id, name) => op({ op: "rename", id, name }),
    reconnect: (id) => op({ op: "reconnect", id }),
    connect: (id, how) => op({ op: "connect", id, how }),
    setSpaces: (id, spaces) => op({ op: "spaces", id, spaces: spaces ?? null }),
    stopJobs: async (id) => {
      try {
        return await far.ask<number>({ op: "stopJobs", id });
      } finally {
        void far.load();
      }
    },
    remove: (id) => op({ op: "remove", id }),
    show: (host, project) => op({ op: "show", host, project }),
    link: () => far.ask({ op: "link" }),
    add: async (link) => {
      try {
        return await far.ask<boolean>({ op: "add", link });
      } finally {
        void far.load();
      }
    },
    awake: (on) => op({ op: "awake", on }),
    answer: (conn, ok) => op({ op: "answer", conn, ok }),
    look: (id, patch) => {
      far.show((v) => (id ? { ...v, devices: v.devices.map((d) => (d.id === id ? { ...d, look: { ...d.look, ...patch } } : d)) } : { ...v, me: { ...v.me!, ...patch, name: patch.name ?? v.me!.name } }));
      waiting.set(id, { ...waiting.get(id), ...patch });
      clearTimeout(later);
      later = setTimeout(sendLooks, 300);
    },
  };
  return (
    <FarLoaded host={props.host} tab="remote" ready={!!far.data()} older={far.older()}>
      <RemotePage src={src} />
      <LookPop there />
    </FarLoaded>
  );
}

function RemotePage(props: { src: RemoteSource }) {
  const src = props.src;
  const v = () => src.view();
  return (
    <>
      <PageHead tab="remote" />
      <For each={src.answer ? (v()?.asks ?? []) : []}>
        {(a) => (
          <div class="rc-ask" role="alertdialog" aria-label={t("연결 요청")}>
            <Icon name="monitor" size={18} />
            <div class="rc-ask-main">
              <b>{t("{name}에서 {device}에 연결하려고 해요", { name: a.name, device: src.device ?? "" })}</b>
              <span class="muted">{t("허용하면 두 기기 모두 서로의 프로젝트를 보고 작업을 시작할 수 있어요")}</span>
            </div>
            <button class="btn sm ghost" onClick={() => src.answer!(a.conn, false)}>{t("거절")}</button>
            <button class="btn sm primary" onClick={() => src.answer!(a.conn, true)}>{t("허용")}</button>
          </div>
        )}
      </For>
      <div class="set-group">
        <Show when={src.look && v()?.me}><OwnRow src={src} /></Show>
        <For each={v()?.devices ?? []}>{(d) => <DeviceRow d={d} src={src} />}</For>
        <For each={v()?.leaving ?? []}>{(name) => <LeavingRow name={name} />}</For>
        <AddDevice src={src} />
      </div>
      <Show when={v()?.awake.shown}>
        <GroupTitle title={src.device ?? t("이 기기")} />
        <div class="set-group">
          <Row title={t("잠자기 방지")}>
            <Switch_ on={v()!.awake.on} set={(on) => src.awake(on)} label={t("잠자기 방지")} />
          </Row>
        </div>
      </Show>
    </>
  );
}

export function PairAskDialog() {
  const ask = () => remote().asks[0];
  return (
    <Show when={ask()}>
      {(a) => (
        <div class="rc-ask" role="alertdialog" aria-label={t("연결 요청")}>
          <Icon name="monitor" size={18} />
          <div class="rc-ask-main">
            <b>{t("{name}에서 연결하려고 해요", { name: a().device.name })}</b>
            <span class="muted">{t("허용하면 두 기기 모두 서로의 프로젝트를 보고 작업을 시작할 수 있어요")}</span>
          </div>
          <button class="btn sm ghost" onClick={() => answerPair(a().conn, false)}>{t("거절")}</button>
          <button class="btn sm primary" onClick={() => answerPair(a().conn, true)}>{t("허용")}</button>
        </div>
      )}
    </Show>
  );
}
