import { createResource, createSignal, For, Show } from "solid-js";
import {
  chromeExtensionAdd,
  chromeExtensionOpen,
  chromeExtensionRemove,
  chromeExtensions,
  chromeExtensionSet,
  chromeImport,
  chromeProfileAdd,
  chromeProfileProxy,
  chromeProfileSetProxy,
  chromeProfileRemove,
  chromeProfileRename,
  chromeProfiles,
  chromeProfileUse,
  chromeSources,
  chromeState,
  inBrowserGo,
  type ChromeExtension,
  type ChromeImported,
  type ChromeProfiles,
} from "../lib/native";
import { toast } from "../state/ui";
import { Icon } from "../ui/Icon";
import { usePop } from "../ui/ModelPicker";
import { Sheet } from "../ui/Sheet";
import { t } from "../i18n";

const [ready, setReady] = createSignal(false);
export const [recording, setRecording] = createSignal(false);
let asked = false;
export function chromeReady() {
  if (!asked) {
    asked = true;
    const poll = (n: number) => void chromeState().then((s) => (s.ready ? setReady(true) : setTimeout(() => poll(n + 1), n < 30 ? 1000 : 5000)));
    poll(0);
  }
  return ready();
}

const [profiles, setProfiles] = createSignal<Record<string, ChromeProfiles>>({});
export const activeProfile = (space: string) => profiles()[space]?.active ?? "";
const keep = (space: string) => (p: ChromeProfiles) => (setProfiles((m) => ({ ...m, [space]: p })), p);
const loadProfiles = (space: string) => chromeProfiles(space).then(keep(space)).catch(() => undefined);
const said = (e: unknown) => toast(String(e).replace(/^Error:\s*/, ""), "bad");

export function ChromeBar(props: { space: string }) {
  const [open, setOpen] = usePop();
  const [menu, setMenu] = usePop();
  const [sheet, setSheet] = createSignal<null | "import" | "extensions" | "account">(null);
  const [editing, setEditing] = createSignal<string | null>(null);
  void loadProfiles(props.space);
  const cur = () => profiles()[props.space];
  const name = () => cur()?.list.find((p) => p.key === cur()?.active)?.name ?? t("기본");
  const use = (key: string) => {
    setOpen(false);
    void chromeProfileUse(props.space, key).then(keep(props.space), said);
  };
  const tool = (s: "import" | "extensions") => (setMenu(false), setSheet(s));
  const [exts, setExts] = createSignal<ChromeExtension[]>([]);
  const openMenu = () => {
    if (!menu()) void chromeExtensions().then((l) => setExts(l.filter((e) => e.on && e.popup)), () => setExts([]));
    setMenu(!menu());
  };
  return (
    <>
      <div class="picker" onClick={(e) => e.stopPropagation()}>
        <button class="st-acc cb-acc" classList={{ on: open() }} title={t("브라우저 계정")} onClick={() => (void loadProfiles(props.space), setOpen(!open()))}>
          <Icon name="user" size={13} />
          <span class="st-acc-name">{name()}</span>
          <Icon name="chevron" size={12} class="st-acc-chev" />
        </button>
        <Show when={open()}>
          <div class="pop cb-pop">
            <div class="pop-label">{t("브라우저 계정")}</div>
            <For each={cur()?.list ?? []}>
              {(p) => (
                <button type="button" class="pop-item" onClick={() => use(p.key)}>
                  <span class="pop-item-main">{p.name}</span>
                  <Show when={p.key === cur()?.active}><Icon name="check" size={14} /></Show>
                </button>
              )}
            </For>
            <div class="pop-sep" />
            <button type="button" class="pop-item" onClick={() => (setOpen(false), setEditing(null), setSheet("account"))}>
              <span class="pop-item-main">{t("계정 추가")}</span>
            </button>
            <button type="button" class="pop-item" onClick={() => (setOpen(false), setEditing(cur()?.active ?? null), setSheet("account"))}>
              <span class="pop-item-main">{t("이 계정 설정")}</span>
            </button>
          </div>
        </Show>
      </div>
      <div class="picker" onClick={(e) => e.stopPropagation()}>
        <button class="icon-btn sm" classList={{ on: menu() }} title={t("브라우저 도구")} aria-label={t("브라우저 도구")} onClick={openMenu}>
          <Icon name="more" size={14} />
        </button>
        <Show when={menu()}>
          <div class="pop cb-pop cb-menu">
            <Show when={exts().length}>
              <div class="pop-label">{t("확장 프로그램")}</div>
              <For each={exts()}>
                {(e) => (
                  <button type="button" class="pop-item" onClick={() => (setMenu(false), void chromeExtensionOpen(props.space, e.id).catch(said))}>
                    <span class="pop-item-main">{e.name}</span>
                  </button>
                )}
              </For>
              <div class="pop-sep" />
            </Show>
            <button type="button" class="pop-item" disabled={recording()} onClick={() => (setMenu(false), setRecording(true))}>
              <span class="pop-item-main">{t("동작 녹화해서 스킬 만들기")}</span>
            </button>
            <div class="pop-sep" />
            <button type="button" class="pop-item" onClick={() => tool("import")}>
              <span class="pop-item-main">{t("다른 브라우저에서 가져오기")}</span>
            </button>
            <button type="button" class="pop-item" onClick={() => tool("extensions")}>
              <span class="pop-item-main">{t("확장 프로그램")}</span>
            </button>
            <button type="button" class="pop-item" onClick={() => (setMenu(false), void inBrowserGo("open", props.space, "chrome://password-manager/passwords").catch(said))}>
              <span class="pop-item-main">{t("비밀번호 관리")}</span>
            </button>
          </div>
        </Show>
      </div>
      <Show when={sheet() === "import"}>
        <ImportSheet space={props.space} onClose={() => setSheet(null)} />
      </Show>
      <Show when={sheet() === "extensions"}>
        <ExtensionsSheet onClose={() => setSheet(null)} />
      </Show>
      <Show when={sheet() === "account"}>
        <AccountSheet space={props.space} edit={editing()} onClose={() => setSheet(null)} />
      </Show>
    </>
  );
}

function AccountSheet(props: { space: string; edit: string | null; onClose: () => void }) {
  const cur = () => profiles()[props.space];
  const editing = () => cur()?.list.find((p) => p.key === props.edit);
  const [label, setLabel] = createSignal(editing()?.name ?? "");
  const [proxy, setProxy] = createSignal("");
  let firstProxy = "";
  if (props.edit) void chromeProfileProxy(props.edit).then((p) => ((firstProxy = p), setProxy(p)));
  const main = () => cur()?.list[0]?.key;
  const save = () => {
    const n = label().trim();
    if (!n) return;
    const job = props.edit ? chromeProfileRename(props.space, props.edit, n) : chromeProfileAdd(props.space, n);
    void job
      .then(keep(props.space))
      .then(async (list) => {
        const key = props.edit ?? list?.active;
        if (key && proxy().trim() !== firstProxy) await chromeProfileSetProxy(key, proxy());
      })
      .then(props.onClose, said);
  };
  const remove = () => {
    if (!props.edit) return;
    void chromeProfileRemove(props.space, props.edit).then(keep(props.space)).then(props.onClose, said);
  };
  return (
    <Sheet
      title={props.edit ? t("계정 설정") : t("브라우저 계정 추가")}
      class="sp-sheet"
      onClose={props.onClose}
      foot={
        <>
          <Show when={props.edit && props.edit !== main()}>
            <button class="btn sm danger" onClick={remove}>{t("이 계정 지우기")}</button>
          </Show>
          <span class="spacer" />
          <button class="btn sm" onClick={props.onClose}>{t("취소")}</button>
          <button class="btn primary sm" disabled={!label().trim()} onClick={save}>{props.edit ? t("저장") : t("만들기")}</button>
        </>
      }
    >
      <div class="cb-form">
        <label class="sp-field">
          <span>{t("이름")}</span>
          <input class="input" value={label()} placeholder={t("예: 회사, 개인, u4")} autofocus onInput={(e) => setLabel(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && !e.isComposing && save()} />
        </label>
        <label class="sp-field">
          <span>{t("프록시")}</span>
          <input class="input" value={proxy()} placeholder={t("안 씀 (예: socks5://1.2.3.4:1080)")} spellcheck={false} onInput={(e) => setProxy(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && !e.isComposing && save()} />
        </label>
        <p class="cb-note">
          {props.edit ? t("프록시는 이 계정의 브라우저와 AI가 함께 써요.") : t("계정마다 로그인·비밀번호·쿠키가 따로 있어요. AI도 지금 고른 계정으로 일해요.")}
        </p>
      </div>
    </Sheet>
  );
}

function ImportSheet(props: { space: string; onClose: () => void }) {
  const [sources] = createResource(chromeSources);
  const [pick, setPick] = createSignal<string>("");
  const [what, setWhat] = createSignal({ cookies: true, passwords: true, extensions: true });
  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal<ChromeImported | null>(null);
  const chosen = () => pick() || sources()?.[0]?.id || "";
  const flip = (k: "cookies" | "passwords" | "extensions") => setWhat((w) => ({ ...w, [k]: !w[k] }));
  const go = () => {
    if (!chosen() || busy()) return;
    setBusy(true);
    void chromeImport(props.space, chosen(), what())
      .then(setDone, said)
      .finally(() => setBusy(false));
  };
  const Row = (p: { k: "cookies" | "passwords" | "extensions"; label: string; n?: number }) => (
    <div class="cb-row">
      <span class="cb-row-main">{p.label}</span>
      <Show when={p.n !== undefined}><span class="cb-count">{t("{n}개", { n: p.n ?? 0 })}</span></Show>
      <button class="switch" classList={{ on: what()[p.k] }} role="switch" aria-checked={what()[p.k]} aria-label={p.label} onClick={() => flip(p.k)}><i /></button>
    </div>
  );
  const src = () => sources()?.find((s) => s.id === chosen());
  return (
    <Sheet
      title={t("다른 브라우저에서 가져오기")}
      class="sp-sheet"
      onClose={props.onClose}
      foot={
        <>
          <span class="spacer" />
          <button class="btn sm" onClick={props.onClose}>{done() ? t("닫기") : t("취소")}</button>
          <Show when={!done()}>
            <button class="btn primary sm" disabled={!chosen() || busy() || !(what().cookies || what().passwords || what().extensions)} onClick={go}>{busy() ? t("가져오는 중…") : t("가져오기")}</button>
          </Show>
        </>
      }
    >
      <Show
        when={!done()}
        fallback={
          <div class="cb-form">
            <p class="cb-done">{t("로그인 {c}개 · 비밀번호 {p}개 · 확장 {e}개를 가져왔어요", { c: done()!.cookies, p: done()!.passwords, e: done()!.extensions })}</p>
            <For each={done()!.skipped}>{(s) => <p class="cb-note">{s}</p>}</For>
          </div>
        }
      >
        <div class="cb-form">
          <Show when={!sources.loading} fallback={<p class="cb-note">{t("브라우저를 찾는 중…")}</p>}>
            <Show when={sources()?.length} fallback={<p class="cb-note">{t("가져올 수 있는 브라우저가 없어요")}</p>}>
              <div class="cb-list">
                <For each={sources()}>
                  {(s) => (
                    <button type="button" class="cb-src" classList={{ on: s.id === chosen() }} onClick={() => setPick(s.id)}>
                      <span class="cb-src-name">{s.browser} · {s.name}</span>
                      <span class="cb-src-sub">{t("비밀번호 {p} · 쿠키 {c} · 확장 {e}", { p: s.passwords, c: s.cookies, e: s.extensions })}</span>
                    </button>
                  )}
                </For>
              </div>
              <Row k="cookies" label={t("로그인 상태(쿠키)")} n={src()?.cookies} />
              <Row k="passwords" label={t("저장된 비밀번호")} n={src()?.passwords} />
              <Row k="extensions" label={t("확장 프로그램")} n={src()?.extensions} />
              <p class="cb-note">{t("지금 고른 브라우저 계정으로 들어가요. 처음 한 번은 맥이 키체인 허락을 물어봐요.")}</p>
            </Show>
          </Show>
        </div>
      </Show>
    </Sheet>
  );
}

function ExtensionsSheet(props: { onClose: () => void }) {
  const [list, { refetch }] = createResource(chromeExtensions);
  const [input, setInput] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const add = () => {
    const v = input().trim();
    if (!v || busy()) return;
    setBusy(true);
    void chromeExtensionAdd(v)
      .then(() => (setInput(""), refetch()), said)
      .finally(() => setBusy(false));
  };
  return (
    <Sheet title={t("확장 프로그램")} class="sp-sheet" onClose={props.onClose} foot={<><span class="spacer" /><button class="btn sm" onClick={props.onClose}>{t("닫기")}</button></>}>
      <div class="cb-form">
        <div class="cb-add">
          <input class="input" value={input()} placeholder={t("크롬 웹 스토어 주소나 확장 ID")} onInput={(e) => setInput(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && !e.isComposing && add()} />
          <button class="btn primary sm" disabled={!input().trim() || busy()} onClick={add}>{busy() ? t("받는 중…") : t("추가")}</button>
        </div>
        <Show when={list()?.length} fallback={<p class="cb-note">{t("아직 확장 프로그램이 없어요. 웹 스토어 주소를 붙여 넣거나 다른 브라우저에서 가져오세요.")}</p>}>
          <div class="cb-list">
            <For each={list()}>
              {(x) => (
                <div class="cb-row">
                  <span class="cb-row-main">{x.name}<span class="cb-count">{x.version}</span></span>
                  <button class="icon-btn sm" title={t("지우기")} aria-label={t("지우기")} onClick={() => void chromeExtensionRemove(x.id).then(() => refetch(), said)}>
                    <Icon name="trash" size={13} />
                  </button>
                  <button class="switch" classList={{ on: x.on }} role="switch" aria-checked={x.on} aria-label={x.name} onClick={() => void chromeExtensionSet(x.id, !x.on).then(() => refetch(), said)}><i /></button>
                </div>
              )}
            </For>
          </div>
        </Show>
        <p class="cb-note">{t("기본 계정에서 써요. AI가 여는 탭에도 똑같이 켜져요.")}</p>
      </div>
    </Sheet>
  );
}
