import { createResource, createSignal, For, Show } from "solid-js";
import { farPiece, fileSrc, petExport, petImport, petList, pickFiles, revealPath, saveDownload, revealLabel } from "../lib/native";
import { PET_SIZE, petConfig, pickPet, removePet, wearPet, type PetConfig } from "../engine/pet";
import { askHost, hostName } from "../engine/hosts";
import { FarGroups } from "./FarSettingsPage";
import { farData, farFail } from "./farData";
import { BUILTIN, drawnAs, parseSpec, type PetSpec } from "../pet/spec";
import { setState, state } from "../state/store";
import { goMain, toast } from "../state/ui";
import { fillDraft } from "../ui/Composer";
import { chatKey } from "../engine/captain";
import { confirmAsk, ctxFor, openMenuAt } from "../ui/taskMenu";
import { Icon } from "../ui/Icon";
import { t } from "../i18n";
import { GroupTitle, Row, Switch_ } from "./Settings";

const PET_SKILL = "/skill:pet-maker ";
export const petWords = () => t("나에 대해 아는 걸 바탕으로 어울리는 펫을 만들어서 화면에 띄워 줘");
function draftPet() {
  const words = petWords();
  goMain();
  fillDraft(`main:${chatKey(state.space)}`, PET_SKILL + words, [PET_SKILL.length, PET_SKILL.length + words.length]);
}

export interface PetSource {
  pets: () => PetSpec[] | undefined;
  cfg: () => PetConfig;
  setOn: (on: boolean) => void;
  resize: (id: string, n: number) => void;
  rename: (id: string, name: string) => void;
  pick: (id: string) => void;
  remove: (id: string) => Promise<void>;
  share?: (p: PetSpec) => Promise<void>;
  take: (files: string[]) => Promise<number>;
  make: () => void;
}

function localPets(): PetSource {
  const [pets, { refetch }] = createResource(() => state.settings.pet?.v ?? 0, async () => {
    const list = await petList().catch(() => []);
    return [BUILTIN, ...list.map((p) => parseSpec(p.id, p.json, (f) => `${fileSrc(`${p.dir}/${f}`)}?v=${state.settings.pet?.v ?? 0}`)).filter((p) => !!p)];
  });
  return {
    pets,
    cfg: () => petConfig(),
    setOn: (on) => setState("settings", "pet", { ...petConfig(), names: state.settings.pet?.names, on }),
    resize: (id, n) => setState("settings", "pet", { ...petConfig(), sizes: { ...(state.settings.pet?.sizes ?? {}), [id]: n } }),
    rename: (id, name) => {
      const names = { ...(state.settings.pet?.names ?? {}) };
      if (name.trim()) names[id] = name.trim().slice(0, 40);
      else delete names[id];
      setState("settings", "pet", { ...petConfig(), names });
    },
    pick: pickPet,
    remove: async (id) => {
      await removePet(id);
      void refetch();
    },
    share: async (p) => {
      const path = await petExport(p.id);
      toast(t("다운로드 폴더에 저장했어요: {file}", { file: path.split("/").pop() ?? path }), "info", { label: revealLabel(), run: () => void revealPath(path) });
    },
    take: async (files) => {
      let got = 0;
      for (const f of files) {
        try {
          wearPet(await petImport(f));
          got++;
        } catch (e) {
          toast(`${f.split("/").pop()}: ${String(e)}`, "bad");
        }
      }
      if (got) void refetch();
      return got;
    },
    make: draftPet,
  };
}

export function PetSettings() {
  return <PetPage src={localPets()} />;
}

export interface FarPetsRead { cfg: PetConfig; pets: { id: string; name: string; idle: string }[] }

export type FarPetData = ReturnType<typeof farPets>;
export const farPets = (host: string) => farData<FarPetsRead>(host, "pet");
export const farFace = (far: FarPetData) => far.data()?.pets.find((p) => p.id === far.data()!.cfg.ids[0] && p.id !== BUILTIN.id)?.idle ?? BUILTIN.actions.idle;

export function FarPets(props: { host: string; far: FarPetData }) {
  const far = props.far;
  const cfg = () => far.data()?.cfg ?? { on: false, ids: ["default"], size: PET_SIZE };
  const write = (op: Record<string, unknown>, shown?: (c: PetConfig) => PetConfig) => {
    if (shown) far.show((v) => ({ ...v, cfg: shown(v.cfg) }));
    return far.write(op);
  };
  const src: PetSource = {
    pets: () => far.data()?.pets.map((p) => (p.id === BUILTIN.id ? BUILTIN : { id: p.id, name: p.name, faces: "right", actions: { idle: p.idle } }) as PetSpec),
    cfg,
    setOn: (on) => void write({ op: "on", on }, (c) => ({ ...c, on })),
    resize: (id, n) => void write({ op: "size", id, n }, (c) => ({ ...c, sizes: { ...(c.sizes ?? {}), [id]: n } })),
    rename: (id, name) => void write({ op: "rename", id, name }, (c) => ({ ...c, names: { ...(c.names ?? {}), [id]: name.trim() } })),
    pick: (id) => void write({ op: "pick", id }, (c) => ({ ...c, on: true, ids: c.ids.includes(id) ? (c.ids.length > 1 ? c.ids.filter((x) => x !== id) : c.ids) : [...c.ids, id] })),
    remove: async (id) => void (await write({ op: "delete", id })),
    take: (files) => sendPets(props.host, files, () => void far.load()),
    share: (p) => bringPet(props.host, far, p.id),
    make: () => makeOn(props.host),
  };
  return (
    <Show when={far.data()} fallback={<Show when={far.older()}><FarGroups host={props.host} tab="pet" /></Show>}>
      <PetPage src={src} />
    </Show>
  );
}

const MAX_PET = 64 * 1024 * 1024;
async function bringPet(host: string, far: FarPetData, id: string) {
  try {
    const f = await far.ask<{ key: string; name: string; size: number }>({ op: "export", id });
    if (f.size > MAX_PET) throw new Error(t("파일이 너무 커요 · {name}", { name: f.name }));
    const bytes: number[] = [];
    while (bytes.length < f.size) {
      const piece = await far.ask<{ data: string }>({ op: "exportPiece", key: f.key, at: bytes.length });
      if (!piece.data) throw new Error(t("전송 중 파일이 바뀌었거나 복사가 끊겼어요"));
      const raw = atob(piece.data);
      for (let i = 0; i < raw.length; i++) bytes.push(raw.charCodeAt(i));
    }
    const path = await saveDownload(bytes, f.name);
    toast(t("다운로드 폴더에 저장했어요: {file}", { file: path.split("/").pop() ?? path }), "info", { label: revealLabel(), run: () => void revealPath(path) });
  } catch (e) {
    farFail(host, e);
  }
}

async function sendPets(host: string, files: string[], done: () => void): Promise<number> {
  let got = 0;
  for (const f of files) {
    try {
      const name = `${Date.now().toString(36)}-${(f.split("/").pop() ?? "pet").replace(/[^\w.-]/g, "_")}`;
      for (let at = 0; ; ) {
        const piece = await farPiece(f, at, 512 * 1024);
        if (!piece.data) break;
        await askHost(host, "settingsWrite", ["pet", { op: "piece", name, at, data: piece.data }], 60_000);
        at += Math.floor((piece.data.length * 3) / 4) - (piece.data.endsWith("==") ? 2 : piece.data.endsWith("=") ? 1 : 0);
        if (at >= piece.size) break;
      }
      await askHost(host, "settingsWrite", ["pet", { op: "import", name }], 60_000);
      got++;
    } catch (e) {
      farFail(host, e);
    }
  }
  done();
  return got;
}

function makeOn(host: string) {
  const space = state.spaces.find((s) => s.host === host);
  if (!space) return toast(t("{name}의 워크스페이스가 이 기기에 없어요", { name: hostName(host) }), "bad");
  setState("space", space.id);
  draftPet();
}

function PetPage(props: { src: PetSource }) {
  const src = props.src;
  const pets = () => src.pets();
  const petName = (p: PetSpec) => src.cfg().names?.[p.id] || p.name;
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const sizeOf = (id: string) => src.cfg().sizes?.[id] ?? src.cfg().size ?? PET_SIZE;
  const resize = (id: string, n: number) => src.resize(id, n);
  const set = (patch: { on: boolean }) => src.setOn(patch.on);
  const rename = (id: string, name: string) => {
    if (renaming() !== id) return;
    src.rename(id, name);
    setRenaming(null);
  };
  const share = async (p: PetSpec) => {
    try {
      await src.share?.(p);
    } catch (e) {
      toast(String(e), "bad");
    }
  };
  const take = async () => {
    const files = await pickFiles(t("가져올 펫 파일(.ondrapet)을 골라 주세요"));
    const got = await src.take(files);
    if (got) toast(t("펫 {n}마리를 가져와서 화면에 띄웠어요", { n: got }));
  };
  const remove = (p: PetSpec) =>
    confirmAsk({
      title: t("이 펫을 삭제할까요?"),
      body: t("{name}의 그림이 지워져요", { name: petName(p) }),
      action: t("삭제"),
      danger: true,
      run: async () => {
        try {
          await src.remove(p.id);
        } catch (e) {
          toast(String(e), "bad");
        }
      },
    });

  return (
    <>
      <GroupTitle title={t("모습")} />
      <Choose />
      <div class="set-group">
        <Row title={t("화면에 펫 띄우기")}>
          <Switch_ label={t("화면에 펫 띄우기")} on={!!src.cfg().on} set={(v) => set({ on: v })} />
        </Row>
        <For each={src.cfg().on ? src.cfg().ids : []}>
          {(id) => {
            const name = () => {
              const p = (pets() ?? [BUILTIN]).find((x) => x.id === id);
              return p ? petName(p) : id;
            };
            const title = () => (src.cfg().ids.length > 1 ? t("{name} 크기", { name: name() }) : t("펫 크기"));
            return (
              <Row title={title()}>
                <div class="set-volume">
                  <input type="range" min={48} max={160} step={4} aria-label={title()} value={sizeOf(id)} onInput={(e) => resize(id, Number(e.currentTarget.value))} />
                  <span class="set-volume-n">{sizeOf(id)}</span>
                </div>
              </Row>
            );
          }}
        </For>
      </div>
    </>
  );

  function Choose() {
    return (
      <div class="pet-list" data-set={t("펫 고르기")} role="group" aria-label={t("펫 고르기")}>
        <For each={pets() ?? [BUILTIN]}>
          {(p) => {
            const on = () => src.cfg().ids.includes(p.id);
            const menu = (e: MouseEvent) => {
              e.preventDefault();
              e.stopPropagation();
              openMenuAt(
                `pet:${p.id}`,
                () => [
                  { id: "rename", label: t("이름 바꾸기"), icon: "pencil", run: () => setRenaming(p.id) },
                  ...(p.id === "default"
                    ? []
                    : [
                        ...(src.share ? [{ id: "share", label: t("파일로 내보내기"), icon: "download", run: () => void share(p) }] : []),
                        { id: "delete", label: t("삭제"), icon: "trash", danger: true, run: () => remove(p) },
                      ]),
                ],
                e.type === "contextmenu" ? e : (e.currentTarget as HTMLElement).getBoundingClientRect(),
              );
            };
            return (
              <div class="pet-card" classList={{ on: on(), ctx: ctxFor() === `pet:${p.id}` }} onContextMenu={menu}>
                <button class="pet-card-pick" aria-pressed={on()} aria-label={`${petName(p)} ${on() ? t("화면에서 내리기") : t("화면에 띄우기")}`} onClick={() => src.pick(p.id)}>
                  <img src={p.actions.idle} alt="" draggable={false} onLoad={(e) => (e.currentTarget.style.imageRendering = drawnAs(e.currentTarget.naturalHeight, e.currentTarget.clientHeight))} />
                  <Show when={on()}>
                    <span class="pet-card-on" aria-hidden="true">
                      <Icon name="check" size={12} />
                    </span>
                  </Show>
                </button>
                <div class="pet-card-foot">
                  <Show
                    when={renaming() === p.id}
                    fallback={
                      <span class="pet-card-name" title={petName(p)} onDblClick={() => setRenaming(p.id)}>
                        {petName(p)}
                      </span>
                    }
                  >
                    <input
                      class="input pet-card-input"
                      aria-label={t("이름 바꾸기")}
                      value={petName(p)}
                      ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
                      onKeyDown={(e) => {
                        if (e.isComposing) return;
                        if (e.key === "Enter") rename(p.id, e.currentTarget.value);
                        if (e.key === "Escape") setRenaming(null);
                      }}
                      onBlur={(e) => rename(p.id, e.currentTarget.value)}
                    />
                  </Show>
                  <button class="pet-card-more" aria-label={t("{name} 메뉴", { name: petName(p) })} onClick={menu}>
                    <Icon name="more" size={14} />
                  </button>
                </div>
              </div>
            );
          }}
        </For>
        <button
          class="pet-card pet-new"
          classList={{ ctx: ctxFor() === "pet-new" }}
          data-set={t("새 펫 만들기")}
          aria-label={t("새 펫 만들기")}
          aria-haspopup="menu"
          onClick={(e) =>
            openMenuAt("pet-new", () => [
              { id: "make", label: t("새 펫 만들기"), icon: "pet", run: () => src.make() },
              { id: "take", label: t("파일에서 가져오기"), icon: "open", run: () => void take() },
            ], e.currentTarget.getBoundingClientRect())
          }
        >
          <Icon name="plus" size={16} />
        </button>
      </div>
    );
  }
}
