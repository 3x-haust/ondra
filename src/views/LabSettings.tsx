import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { fileSrc, petList, type PetConfig } from "../lib/native";
import { labOn, labPatch, petConfig, type LabKey } from "../engine/pet";
import { talkNow } from "../engine/petTalk";
import { BUILTIN, drawnAs, parseSpec, pictureBody, type PetSpec } from "../pet/spec";
import type { Act } from "../pet/brain";
import { installVoice, voiceInstall } from "../engine/voice";
import { labNote, voiceNote } from "../pet/talk";
import { setState, state } from "../state/store";
import { t } from "../i18n";
import { FarLoaded } from "./farData";
import { farPets } from "./PetSettings";
import { PageHead, Row, Switch_ } from "./Settings";

interface LabSource {
  cfg: () => PetConfig;
  set: (key: LabKey, on: boolean) => void;
  pet: () => PetSpec;
  near?: boolean;
}

export function LabSettings() {
  const wearing = () => petConfig().ids[0] ?? BUILTIN.id;
  const [found] = createResource(() => ({ id: wearing(), v: state.settings.pet?.v ?? 0 }), async ({ id, v }) => {
    if (id === BUILTIN.id) return BUILTIN;
    const p = (await petList().catch(() => [])).find((x) => x.id === id);
    return (p && parseSpec(p.id, p.json, (f) => `${fileSrc(`${p.dir}/${f}`)}?v=${v}`)) || BUILTIN;
  });
  const pet = createMemo(() => {
    const p = found.latest ?? BUILTIN;
    return { ...p, name: petConfig().names?.[p.id] || p.name };
  });
  return <LabPage src={{ cfg: petConfig, pet, near: true, set: (key, on) => setState("settings", "pet", { ...petConfig(), ...labPatch(key, on) }) }} />;
}

export function FarLab(props: { host: string }) {
  const far = farPets(props.host);
  const cfg = (): PetConfig => far.data()?.cfg ?? { on: false, ids: [BUILTIN.id], size: 88 };
  const pet = (): PetSpec => {
    const p = far.data()?.pets.find((x) => x.id === cfg().ids[0]);
    if (!p || p.id === BUILTIN.id) return { ...BUILTIN, name: cfg().names?.[BUILTIN.id] || BUILTIN.name };
    return { id: p.id, name: cfg().names?.[p.id] || p.name, faces: "right", actions: { idle: p.idle } };
  };
  const set = (key: LabKey, on: boolean) => {
    far.show((v) => ({ ...v, cfg: { ...v.cfg, ...labPatch(key, on) } }));
    void far.write({ op: key, on });
  };
  return (
    <FarLoaded host={props.host} tab="lab" ready={!!far.data()} older={far.older()}>
      <LabPage src={{ cfg, set, pet }} />
    </FarLoaded>
  );
}

function LabPage(props: { src: LabSource }) {
  const src = props.src;
  const on = (key: LabKey) => labOn(src.cfg(), key);
  const files = () => (src.near ? voiceNote(voiceInstall()) : undefined);
  const note = (): { text: string; bad?: boolean; ready?: boolean; again?: boolean } | undefined => (src.near && on("talk") ? files() ?? labNote(talkNow(), src.pet().name) : undefined);
  const toggle = (key: LabKey, title: string) => <Switch_ label={title} on={on(key)} set={(v) => src.set(key, v)} />;
  return (
    <>
      <PageHead tab="lab" />
      <div class="set-group lab-card">
        <LabStage pet={src.pet()} />
        <Row title={t("펫에게 말로 일 시키기")} note={t("켜 두면 마이크가 계속 켜져 있어요. 부르기 전에 들은 말은 이 Mac 안에서만 확인하고 버려요. 부른 뒤에 한 말은 글로 바꿔서 고른 AI로 보내요")}>
          {toggle("hands", t("펫에게 말로 일 시키기"))}
        </Row>
        <Show when={!on("hands") && voiceInstall()?.state === "absent" && files()}>
          {(f) => <div class="set-row"><span class="lab-now"><i />{f().text}</span></div>}
        </Show>
        <Show when={on("hands")}>
          <div class="set-row" data-set={t("마이크로 듣기")}>
            <div class="set-label">
              <b>{t("마이크로 듣기")}</b>
              <Show when={note()}>
                {(n) => <span class="lab-now" classList={{ bad: !!n().bad, ready: !!n().ready }} role="status"><i />{n().text}</span>}
              </Show>
            </div>
            <div class="set-value">
              <Show when={note()?.again}><button class="btn sm" onClick={() => void installVoice()}>{t("다시 받기")}</button></Show>
              {toggle("talk", t("마이크로 듣기"))}
            </div>
          </div>
        </Show>
      </div>
    </>
  );
}

interface Beat { ms: number; act: Act; at: [number, number]; ask?: 0 | 1; say?: 0 | 1; holds?: boolean; other?: [number, number] }
const BEATS: Beat[] = [
  { ms: 1_200, act: "idle", at: [276, 206], other: [430, 226] },
  { ms: 2_300, act: "greet", at: [276, 206], ask: 0, other: [488, 146] },
  { ms: 2_000, act: "work", at: [112, 204], ask: 0, holds: true, other: [488, 174] },
  { ms: 1_300, act: "happy", at: [112, 204], say: 0, holds: true, other: [488, 202] },
  { ms: 900, act: "idle", at: [112, 204], say: 0, holds: true, other: [488, 202] },
  { ms: 2_300, act: "greet", at: [276, 206], ask: 1 },
  { ms: 1_300, act: "happy", at: [528, 208], ask: 1, say: 1, holds: true },
  { ms: 2_500, act: "idle", at: [528, 208], ask: 1, say: 1, holds: true },
];

function LabStage(props: { pet: PetSpec }) {
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [n, setN] = createSignal(calm ? BEATS.length - 1 : 0);
  let timer = 0;
  const next = () => {
    timer = window.setTimeout(() => (setN((b) => (b + 1) % BEATS.length), next()), BEATS[n()].ms);
  };
  if (!calm) onMount(next);
  onCleanup(() => clearTimeout(timer));
  const now = () => BEATS[n()];
  const [body] = createResource(() => props.pet.actions.idle, (src) => pictureBody(src));
  const [tall, setTall] = createSignal(0);
  const height = () => {
    const box = body()?.box;
    return box && tall() ? `${(tall() * 58) / (box.b - box.t + 1)}px` : undefined;
  };
  const asks = () => [t("{name}, 장보기에 식빵 넣어 줘", { name: props.pet.name }), t("이번 달 얼마 썼어?")];
  const says = () => [t("식빵 넣었어"), t("여기, 35만 8천 원")];
  const spent = () => [[t("식비"), "286,000"], [t("교통"), "72,000"], [t("합계"), "358,000"]];
  const other = createMemo<[number, number]>((was) => now().other ?? was, [488, 202]);
  return (
    <div class="lab-stage" aria-hidden="true">
      <div class="lab-scene">
        <For each={asks()}>
          {(words, i) => (
            <div class="lab-said" classList={{ on: now().ask === i() }}>
              <span class="lab-wave"><i /><i /><i /><i /></span>
              {words}
            </div>
          )}
        </For>
        <div class="lab-win lab-memo">
          <span class="lab-dots"><i /><i /><i /></span>
          <b>{t("장보기")}</b>
          <p>{t("우유")}</p>
          <p>{t("달걀")}</p>
          <p class="lab-late" classList={{ on: n() > 1 }}>{t("식빵")}</p>
        </div>
        <div class="lab-win lab-book">
          <span class="lab-dots"><i /><i /><i /></span>
          <b>{t("가계부")}</b>
          <For each={spent()}>
            {([what, sum], i) => <p>{what}<span class="lab-late" classList={{ on: n() > i(), mark: i() === 2 && n() > 5 }}>{sum}</span></p>}
          </For>
        </div>
        <div class="lab-cursor" classList={{ off: !now().other }} style={{ left: `${other()[0]}px`, top: `${other()[1]}px` }}>
          <Arrow id="lab-other" top="#ff9a76" bottom="#e2502f" />
          <span class="lab-tag">{t("가계부 정리")}</span>
        </div>
        <div class="lab-cursor lab-mine" classList={{ holds: now().holds, lean: now().at[0] > 400 }} style={{ left: `${now().at[0]}px`, top: `${now().at[1]}px` }}>
          <Arrow id="lab-mine" top="#6bb5f7" bottom="#1f70d9" />
          <img class="lab-pet-img" src={props.pet.actions[now().act] ?? props.pet.actions.idle} alt="" draggable={false} style={{ height: height() }} onLoad={(e) => {
            setTall(e.currentTarget.naturalHeight);
            e.currentTarget.style.imageRendering = drawnAs(e.currentTarget.naturalHeight, e.currentTarget.clientHeight);
          }} />
          <For each={says()}>{(words, i) => <div class="lab-reply" classList={{ on: now().say === i() }}>{words}</div>}</For>
        </div>
      </div>
    </div>
  );
}

function Arrow(props: { id: string; top: string; bottom: string }) {
  return (
    <svg width="20" height="22" viewBox="0 0 20 22">
      <defs>
        <linearGradient id={props.id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color={props.top} />
          <stop offset="1" stop-color={props.bottom} />
        </linearGradient>
      </defs>
      <path d="M3 2.4 17.2 9.6c.9.5.8 1.8-.2 2.1l-5.6 1.7-2.9 5.2c-.5.9-1.9.7-2.1-.3L1.6 3.8C1.4 2.8 2.2 2 3 2.4Z" fill={`url(#${props.id})`} stroke="#fff" stroke-width="1.6" stroke-linejoin="round" />
    </svg>
  );
}
