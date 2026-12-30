import { createMemo, createResource, createSignal, For, on, Show, createEffect } from "solid-js";
import type { SavedSecrets, SecretGroup } from "../lib/native";
import { projectsShown, state } from "../state/store";
import { splitProjectId } from "../state/mirror";
import { viaHost } from "../engine/hosts";
import type { FarSecrets } from "../engine/remote";
import { secretsDelete, secretsDeleteGroup, secretsNow, secretsSet, secretsSync } from "../engine/secretOps";
import { toast } from "../state/ui";
import { Icon } from "../ui/Icon";
import { PageHead } from "./Settings";
import { createSpacePick, SpacePick } from "./SpacePick";
import { farData, FarLoaded } from "./farData";
import { t } from "../i18n";

const GLOBAL = "";
const split = (item: string) => {
  const i = item.lastIndexOf(":");
  return i < 0 ? { dir: "", name: item } : { dir: item.slice(0, i), name: item.slice(i + 1) };
};

type ProjectPick = { id: string; name: string; host?: string; hostName?: string };

export interface SecretSource {
  spaces?: () => { id: string; label: string }[];
  projects: (space: string) => ProjectPick[];
  projectName: (id: string) => string | undefined;
  saved: () => SavedSecrets;
  groups: () => SecretGroup[];
  sync: (space: string) => Promise<number>;
  set: (o: { name: string; value: string; project?: string; writeDotenv?: boolean; addIgnore?: boolean }) => Promise<void>;
  del: (name: string, project?: string) => Promise<void>;
  delGroup: (g: SecretGroup) => Promise<void>;
  there?: <T>(project: string, fn: string, arg: unknown) => Promise<T>;
}

function localSecrets(): SecretSource {
  const [now, { mutate, refetch }] = createResource(secretsNow, { initialValue: { saved: { global: [], projects: {} }, groups: [] } });
  const put = async (s?: SavedSecrets) => (s && mutate((x) => ({ ...x, saved: s })), void refetch());
  return {
    projects: (space) => projectsShown(space),
    projectName: (id) => (state.projects ?? []).find((x) => x.id === id)?.name,
    saved: () => now().saved,
    groups: () => now().groups,
    sync: async (space) => {
      const r = await secretsSync(space);
      await put(r.saved);
      return r.added;
    },
    set: async (o) => put(await secretsSet(o)),
    del: async (name, project) => put(await secretsDelete(name, project)),
    delGroup: async (g) => put(await secretsDeleteGroup(g.places)),
  };
}

export function SecretsSettings() {
  return <SecretsPage src={localSecrets()} />;
}

export interface FarSecretsRead { saved: SavedSecrets; groups: SecretGroup[]; spaces: { id: string; label: string }[]; projects: Record<string, ProjectPick[]> }

export function FarSecretsPage(props: { host: string }) {
  const far = farData<FarSecretsRead>(props.host, "secrets");
  const ask = async <T,>(op: Record<string, unknown>): Promise<T> => {
    try {
      return await far.ask<T>(op);
    } finally {
      void far.load();
    }
  };
  const src: SecretSource = {
    spaces: () => far.data()?.spaces ?? [],
    projects: (space) => far.data()?.projects[space] ?? [],
    projectName: (id) => Object.values(far.data()?.projects ?? {}).flat().find((p) => p.id === id)?.name,
    saved: () => far.data()?.saved ?? { global: [], projects: {} },
    groups: () => far.data()?.groups ?? [],
    sync: async (space) => (await ask<{ added: number }>({ op: "sync", space })).added,
    set: (o) => ask({ op: "set", ...o }),
    del: (name, project) => ask({ op: "del", name, project }),
    delGroup: (g) => ask({ op: "delGroup", places: g.places }),
    there: (project, fn, arg) => far.ask({ op: "far", project, fn, arg }),
  };
  return (
    <FarLoaded host={props.host} tab="secrets" ready={!!far.data()} older={far.older()}>
      <SecretsPage src={src} />
    </FarLoaded>
  );
}

function SecretsPage(props: { src: SecretSource }) {
  const src = props.src;
  const saved = () => src.saved();
  const groups = () => src.groups();
  const [own, setOwn] = createSpacePick();
  const [farSpace, setFarSpace] = createSignal<string>();
  const space = () => (src.spaces ? ((src.spaces().find((x) => x.id === farSpace()) ?? src.spaces()[0])?.id ?? "") : own());
  const setSpace = (id: string) => (src.spaces ? setFarSpace(id) : setOwn(id));
  const projects = createMemo(() => src.projects(space()));
  const [scope, setScope] = createSignal(GLOBAL);
  const project = () => projects().find((p) => p.id === scope());
  const [far, setFar] = createSignal<Record<string, string[]>>({});
  const farOf = () => (project()?.host ? splitProjectId(project()?.id) : undefined);
  const items = () => (farOf() ? (far()[scope()] ?? []) : (saved().projects[scope()] ?? []));
  const askFar = async <T extends FarSecrets>(fn: string, arg: unknown): Promise<T> => {
    const at = farOf()!;
    const id = scope();
    const r = src.there ? await src.there<T>(id, fn, arg) : await viaHost<T>(at.host, fn, [arg]);
    setFar((m) => ({ ...m, [id]: r.items ?? [] }));
    return r;
  };
  createEffect(
    on(farOf, (at) => {
      if (!at) return;
      void askFar("secretSync", at.id)
        .then((r) => r.added && toast(t("프로젝트 .env에서 {n}개를 가져왔어요", { n: r.added })))
        .catch(() => {});
    }),
  );
  const placeLabel = (pl: SecretGroup["places"][number]) => {
    const name = pl.project ? src.projectName(pl.project) : undefined;
    const dir = split(pl.item).dir;
    return pl.project ? `${name ?? t("지운 프로젝트")}${dir ? `/${dir}` : ""}` : t("모든 작업");
  };
  const groupKey = (g: SecretGroup) => g.places.map((pl) => `${pl.project ?? ""}/${pl.item}`).join("|");
  const count = (id: string) => (projects().find((p) => p.id === id)?.host ? far()[id] : saved().projects[id])?.length ?? 0;
  const [name, setName] = createSignal("");
  const [value, setValue] = createSignal("");
  const [toEnv, setToEnv] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [askIgnore, setAskIgnore] = createSignal(false);
  const [confirm, setConfirm] = createSignal<string | null>(null);
  const clean = () => name().trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_");

  createEffect(
    on(space, async (sp) => {
      if (!sp) return;
      try {
        const added = await src.sync(sp);
        if (added) toast(t("프로젝트 .env에서 {n}개를 가져왔어요", { n: added }));
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), "bad");
      }
    }),
  );

  const save = async (addIgnore = false) => {
    if (!clean() || !value()) return;
    setBusy(true);
    try {
      const p = project();
      const replaced = items().includes(clean());
      const at = farOf();
      if (at) {
        if ((await askFar("secretSet", { project: at.id, name: clean(), value: value(), writeDotenv: toEnv(), addIgnore })).notIgnored) return void setAskIgnore(true);
      } else await src.set({ name: clean(), value: value(), project: p?.id, writeDotenv: !!p && toEnv(), addIgnore });
      toast(replaced ? t("{name}을(를) 바꿨어요", { name: clean() }) : t("{name}을(를) 저장했어요", { name: clean() }));
      setName("");
      setValue("");
      setAskIgnore(false);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith("ENV_NOT_IGNORED")) setAskIgnore(true);
      else toast(msg, "bad");
    } finally {
      setBusy(false);
    }
  };
  const remove = async (item: string) => {
    try {
      const p = project();
      const at = farOf();
      if (at) await askFar("secretDelete", { project: at.id, name: item });
      else await src.del(item, p?.id);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "bad");
    }
    setConfirm(null);
  };
  const removeGroup = async (g: SecretGroup) => {
    try {
      await src.delGroup(g);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "bad");
    }
    setConfirm(null);
  };

  return (
    <>
      <PageHead tab="secrets">
        <SpacePick space={space()} spaces={src.spaces?.()} onPick={(id) => (setSpace(id), setScope(GLOBAL), setAskIgnore(false), setConfirm(null))} />
        <select class="select" aria-label={t("적용 범위")} value={scope()} onChange={(e) => (setScope(e.currentTarget.value), setAskIgnore(false), setConfirm(null))}>
          <option value={GLOBAL}>{t("전체")}</option>
          <For each={projects()}>{(p) => { const name = () => (p.host ? `${p.name} (${p.hostName ?? t("기기")})` : p.name); return <option value={p.id}>{count(p.id) ? `${name()} · ${count(p.id)}` : name()}</option>; }}</For>
        </select>
      </PageHead>

      <div class="set-group">
        <Show when={scope() === GLOBAL}>
          <For each={groups()}>
            {(g) => (
              <div class="set-row sec-row">
                <code class="sec-key">{g.names.join(" · ")}</code>
                <span class="sec-places">
                  <For each={g.places}>{(pl) => <span class="sec-place">{placeLabel(pl)}</span>}</For>
                </span>
                <span class="spacer" />
                <Show
                  when={confirm() === groupKey(g)}
                  fallback={<button class="icon-btn sm" title={t("삭제")} aria-label={t("{name} 삭제", { name: g.names[0] })} onClick={() => setConfirm(groupKey(g))}><Icon name="trash" size={14} /></button>}
                >
                  <button class="btn sm danger" onClick={() => removeGroup(g)}>{g.places.length > 1 ? t("{n}곳에서 삭제", { n: g.places.length }) : t("삭제")}</button>
                  <button class="btn ghost sm" onClick={() => setConfirm(null)}>{t("취소")}</button>
                </Show>
              </div>
            )}
          </For>
        </Show>
        <For each={scope() === GLOBAL ? [] : items()}>
          {(item) => (
            <div class="set-row sec-row">
              <code class="sec-key">{split(item).name}</code>
              <Show when={split(item).dir}><span class="set-note">{split(item).dir}</span></Show>
              <span class="spacer" />
              <Show
                when={confirm() === item}
                fallback={<button class="icon-btn sm" title={t("삭제")} aria-label={t("{name} 삭제", { name: split(item).name })} onClick={() => setConfirm(item)}><Icon name="trash" size={14} /></button>}
              >
                <button class="btn sm danger" onClick={() => remove(item)}>{t("삭제")}</button>
                <button class="btn ghost sm" onClick={() => setConfirm(null)}>{t("취소")}</button>
              </Show>
            </div>
          )}
        </For>
        <form class="set-row sec-add" onSubmit={(e) => (e.preventDefault(), save())}>
          <input class="input sec-name" placeholder="NAME" aria-label={t("이름")} autocomplete="off" spellcheck={false} value={name()} onInput={(e) => (setName(e.currentTarget.value), setAskIgnore(false))} />
          <input class="input sec-value" type="password" placeholder={t("값")} aria-label={t("값")} autocomplete="off" value={value()} onInput={(e) => setValue(e.currentTarget.value)} />
          <Show when={project()}>
            <label class="check sec-env" title={t("Ondra 밖에서 실행해도 같은 값이 쓰여요")}>
              <input type="checkbox" checked={toEnv()} onChange={(e) => (setToEnv(e.currentTarget.checked), setAskIgnore(false))} />.env
            </label>
          </Show>
          <button class="btn primary sm" type="submit" disabled={busy() || !clean() || !value()}>{t("추가")}</button>
        </form>
        <Show when={askIgnore()}>
          <div class="set-row sec-warn">
            <Icon name="alert" size={14} />
            <span>{t(".env가 .gitignore에 없어요")}</span>
            <span class="spacer" />
            <button class="btn primary sm" disabled={busy()} onClick={() => save(true)}>{t(".gitignore에 추가")}</button>
            <button class="btn ghost sm" disabled={busy()} onClick={() => (setToEnv(false), setAskIgnore(false), save())}>{t(".env 빼고 저장")}</button>
          </div>
        </Show>
      </div>
    </>
  );
}
