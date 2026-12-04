import { createEffect, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { chromeCorners, chromeDim, chromeLoginAnswer, chromeLoginFill, chromeSiteLogins, chromeSnapshot, inBrowserGo, inBrowserHide, inBrowserShow, onInBrowserFind, onInBrowserFound, onInBrowserLogin, onInBrowserPage, onInBrowserRec, openExternal } from "../lib/native";
import { state } from "../state/store";
import { browserTarget, paletteOpen, setBrowserPage, setBrowserTarget, sheetsOpen, toast } from "../state/ui";
import { anyPop, usePop } from "../ui/ModelPicker";
import { activeProfile, ChromeBar, chromeReady, recording, setRecording } from "./ChromeTools";
import { addStep, demoSkillBody, demoSkillName, stepLine, type DemoStep } from "../lib/demo";
import { newSkill } from "./SkillsTab";
import { Sheet } from "../ui/Sheet";
import { componentNote, componentOf } from "../engine/components";
import { Icon } from "../ui/Icon";
import { t } from "../i18n";

function address(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) return v;
  if (/^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(\/\S*)?$/i.test(v)) return `${/^(localhost|127\.)/.test(v) ? "http" : "https"}://${v}`;
  return `https://www.google.com/search?q=${encodeURIComponent(v)}`;
}

const stills = new Map<string, { src: string; at: number }>();

let cornersSent = "";
const rgba = (v: string) => (v.match(/[\d.]+/g) ?? []).map(Number);
function opaqueBehind(el: HTMLElement | null): number[] {
  for (let p = el; p; p = p.parentElement) {
    const [r, g, b, a = 1] = rgba(getComputedStyle(p).backgroundColor);
    if (r !== undefined && a > 0.99) return [r, g, b];
  }
  return [0, 0, 0];
}
export function matchCorners(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  let radius = 0;
  let mask = 0;
  let border = 0;
  let edge = [0, 0, 0];
  let outside = [0, 0, 0];
  for (let p: HTMLElement | null = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const cs = getComputedStyle(p);
    const a = p.getBoundingClientRect();
    const bw = parseFloat(cs.borderBottomWidth) || 0;
    const near = (x: number, y: number) => Math.abs(x - y) <= bw + 1.5;
    const corners: [number, string, boolean][] = [
      [1, cs.borderBottomLeftRadius, near(a.left, r.left) && near(a.bottom, r.bottom)],
      [2, cs.borderBottomRightRadius, near(a.right, r.right) && near(a.bottom, r.bottom)],
      [4, cs.borderTopLeftRadius, near(a.left, r.left) && near(a.top, r.top)],
      [8, cs.borderTopRightRadius, near(a.right, r.right) && near(a.top, r.top)],
    ];
    let hit = false;
    for (const [bit, value, touches] of corners) {
      const px = parseFloat(value) || 0;
      if (touches && px > bw) (mask |= bit), (radius = Math.max(radius, px - bw)), (hit = true);
    }
    if (hit) {
      border = bw;
      const under = opaqueBehind(p);
      const [er, eg, eb, ea = 1] = rgba(cs.borderBottomColor);
      edge = [er, eg, eb].map((c, i) => c * ea + under[i] * (1 - ea));
      outside = opaqueBehind(p.parentElement);
      break;
    }
  }
  const c = { radius, corners: mask, border, edge: edge.map((v) => v / 255), outside: outside.map((v) => v / 255) };
  const key = JSON.stringify(c);
  if (key === cornersSent) return;
  cornersSent = key;
  void chromeCorners(c).catch(() => {});
}

export function animating(el: HTMLElement) {
  return document.getAnimations().some((a) => {
    const t = (a.effect as KeyframeEffect | null)?.target;
    return a.playState === "running" && t instanceof Element && t.contains(el);
  });
}

const preparing = () => {
  const c = componentOf("cef");
  if (!c || chromeReady()) return null;
  return componentNote(c) ?? t("브라우저를 준비하고 있어요");
};

export function BrowserView(_props: { embedded?: boolean }) {
  const [url, setUrl] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  const [draft, setDraft] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);
  const [still, setStill] = createSignal("");
  const [finding, setFinding] = createSignal(false);
  const [found, setFound] = createSignal<{ count: number; active: number } | null>(null);
  let findEl: HTMLInputElement | undefined;
  const [steps, setSteps] = createSignal<DemoStep[]>([]);
  const [saving, setSaving] = createSignal<DemoStep[] | null>(null);
  const record = (s: DemoStep) => setSteps((l) => addStep(l, s));
  const stopRec = (keep: boolean) => {
    void inBrowserGo("rec-stop", state.space).catch(() => {});
    setRecording(false);
    if (keep && steps().length > 1) setSaving(steps());
    else if (keep) toast(t("녹화된 동작이 없어요"));
    setSteps([]);
  };
  const [keys, setKeys] = usePop();
  const [users, setUsers] = createSignal<string[]>([]);
  const [ask, setAsk] = createSignal<{ host: string; username: string; update: boolean } | null>(null);
  const loadUsers = (u: string) => {
    setUsers([]);
    if (!/^https?:/.test(u)) return;
    void chromeSiteLogins(state.space, u).then((l) => url() === u && setUsers(l)).catch(() => {});
  };
  const fill = (name: string) => {
    setKeys(false);
    void chromeLoginFill(state.space, url(), name).catch((e) => toast(String(e)));
  };
  const answer = (a: "save" | "skip" | "never") => {
    setAsk(null);
    void chromeLoginAnswer(state.space, a)
      .then((r) => {
        if (r === "added" || r === "changed") {
          toast(t("비밀번호를 저장했어요"));
          loadUsers(url());
        }
      })
      .catch((e) => toast(String(e)));
  };
  const openFind = () => {
    setFinding(true);
    requestAnimationFrame(() => (findEl?.focus(), findEl?.select()));
  };
  const closeFind = () => {
    setFinding(false);
    setFound(null);
    void inBrowserGo("find-stop", state.space).catch(() => {});
  };
  let area!: HTMLDivElement;
  let placed = "";
  let shot = 0;
  let alive = true;

  const stillKey = () => `${state.space}:${activeProfile(state.space)}`;
  const showStill = (src: string, seq: number) => {
    const im = new Image();
    im.src = src;
    return im
      .decode()
      .catch(() => {})
      .then(() => {
        if (seq === shot) setStill(src);
        return new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      });
  };
  const take = (seq: number) =>
    chromeSnapshot()
      .then((img) => {
        if (!img) return;
        stills.set(stillKey(), { src: img, at: performance.now() });
        return showStill(img, seq);
      })
      .catch(() => {});
  const fresh = () => {
    const s = stills.get(stillKey());
    return s && performance.now() - s.at < 1500 ? s.src : "";
  };
  let rect = "";
  let since = 0;
  const place = () => {
    if (!alive || !area) return;
    const r = area.getBoundingClientRect();
    const now = performance.now();
    const at = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
    if (at !== rect) (rect = at), (since = now);
    const covered = paletteOpen() || anyPop() || sheetsOpen() > 0;
    const outside = r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1;
    const moving = now - since < 100 || (animating(area) && now - since < 1000);
    const hidden = covered || moving || outside || r.width < 20 || r.height < 20 || !area.isConnected;
    if (moving) wake();
    const key = hidden ? "hidden" : `${stillKey()}:${at}`;
    const target = browserTarget();
    if (key === placed && !target) return;
    const was = placed;
    placed = key;
    const seq = ++shot;
    if (hidden) {
      const soft = chromeReady() && area.isConnected && r.width >= 20 && r.height >= 20;
      const off = () => void (soft ? chromeDim().catch(() => inBrowserHide()) : inBrowserHide());
      const shown = was && was !== "hidden" && chromeReady() && url();
      if (!shown) {
        if (!still()) setStill(stills.get(stillKey())?.src ?? "");
        return off();
      }
      const ready = fresh();
      if (ready && !covered) return void showStill(ready, seq).then(() => seq === shot && off());
      let gone = false;
      const done = () => !gone && seq === shot && ((gone = true), off());
      setTimeout(done, covered ? 600 : 120);
      void take(seq).finally(done);
      return;
    }
    if (target) setBrowserTarget(null), setUrl(target);
    matchCorners(area);
    inBrowserShow({ x: r.left, y: r.top, w: r.width, h: r.height }, state.space, target ?? undefined)
      .then(() => (setFailed(false), seq === shot && setTimeout(() => seq === shot && setStill(""), 80)))
      .catch(() => {
        placed = "";
        if (target && !browserTarget()) setBrowserTarget(target);
        setFailed(true);
      });
  };
  let frame = 0;
  let until = 0;
  const tick = () => {
    place();
    frame = performance.now() < until ? requestAnimationFrame(tick) : 0;
  };
  const wake = () => {
    until = performance.now() + 700;
    if (!frame) frame = requestAnimationFrame(tick);
  };
  createEffect(() => (paletteOpen(), anyPop(), sheetsOpen(), activeProfile(state.space), browserTarget(), state.space, wake()));
  onMount(() => {
    wake();
    const ro = new ResizeObserver(wake);
    ro.observe(area);
    ro.observe(document.body);
    const moving = ["resize", "transitionrun", "transitionend", "animationend"] as const;
    for (const e of moving) window.addEventListener(e, wake, true);
    const slow = setInterval(place, 250);
    let last = 0;
    const outsidePage = () => {
      const now = performance.now();
      if (placed === "hidden" || !placed || now - last < 1000 || !chromeReady() || !url()) return;
      last = now;
      const seq = shot;
      void chromeSnapshot()
        .then((img) => img && seq === shot && placed !== "hidden" && stills.set(stillKey(), { src: img, at: performance.now() }))
        .catch(() => {});
    };
    document.addEventListener("mousemove", outsidePage, true);
    onCleanup(() => document.removeEventListener("mousemove", outsidePage, true));
    onCleanup(() => {
      ro.disconnect();
      for (const e of moving) window.removeEventListener(e, wake, true);
      clearInterval(slow);
    });
    const off = onInBrowserPage((p) => {
      if (p.space && p.space !== state.space) return;
      setLoading(p.loading);
      if (p.url && p.url !== "about:blank") setUrl(p.url);
    });
    onCleanup(() => void off.then((f) => f()));
    const offFind = onInBrowserFind((space) => (!space || space === state.space) && openFind());
    const offFound = onInBrowserFound((p) => (!p.space || p.space === state.space) && setFound({ count: p.count, active: p.active }));
    const offLogin = onInBrowserLogin((p) => (!p.space || p.space === state.space) && setAsk({ host: p.host, username: p.username, update: p.update }));
    const offRec = onInBrowserRec((p) => {
      if ((p.space && p.space !== state.space) || !untrack(recording)) return;
      try {
        record(JSON.parse(p.step) as DemoStep);
      } catch {}
    });
    onCleanup(() => void Promise.all([offFind, offFound, offLogin, offRec]).then((fs) => fs.forEach((f) => f())));
  });
  createEffect(on(url, () => untrack(finding) && closeFind(), { defer: true }));
  createEffect(on(url, (u) => loadUsers(u)));
  createEffect(
    on(recording, (on) => {
      if (!on) return;
      setSteps(/^https?:/.test(untrack(url)) ? [{ t: "open", url: untrack(url) }] : []);
      void inBrowserGo("rec-start", state.space).catch(() => {});
    }),
  );
  onCleanup(() => untrack(recording) && stopRec(false));
  createEffect(() => setBrowserPage(url()));
  onCleanup(() => {
    alive = false;
    setBrowserPage("");
    cancelAnimationFrame(frame);
    void inBrowserHide();
  });

  const go = (raw: string) => {
    const target = address(raw);
    setDraft(null);
    if (!target) return;
    if (untrack(recording)) record({ t: "open", url: target });
    setUrl(target);
    void inBrowserGo("open", state.space, target).catch(() => {});
  };

  return (
    <div class="browser-view embedded">
      <div class="bpane">
        <div
          class="bbar"
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && !e.shiftKey) {
              e.preventDefault();
              openFind();
            }
          }}
        >
          <button class="icon-btn sm" title={t("뒤로")} onClick={() => void inBrowserGo("back", state.space).catch(() => {})}>
            <Icon name="back" size={14} />
          </button>
          <button class="icon-btn sm" title={t("앞으로")} onClick={() => void inBrowserGo("forward", state.space).catch(() => {})}>
            <Icon name="arrow" size={14} />
          </button>
          <button class="icon-btn sm" title={t("새로고침")} onClick={() => void inBrowserGo("reload", state.space).catch(() => {})}>
            <Icon name="refresh" size={14} />
          </button>
          <Show when={finding()}>
            <label class="burl bfind">
              <Icon name="search" size={13} />
              <input
                ref={findEl}
                class="burl-in"
                spellcheck={false}
                autocomplete="off"
                placeholder={t("페이지에서 찾기")}
                onInput={(e) => {
                  const q = e.currentTarget.value;
                  if (!q) setFound(null);
                  void inBrowserGo("find", state.space, q).catch(() => {});
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.isComposing) void inBrowserGo(e.shiftKey ? "find-prev" : "find-next", state.space, e.currentTarget.value).catch(() => {});
                  else if (e.key === "Escape") closeFind();
                }}
              />
              <Show when={found()}>{(f) => <span class="bfound">{f().count ? `${f().active}/${f().count}` : t("없음")}</span>}</Show>
              <button class="icon-btn sm" title={t("닫기")} onClick={closeFind}>
                <Icon name="x" size={13} />
              </button>
            </label>
          </Show>
          <Show when={ask()}>
            {(a) => (
              <div class="burl bask">
                <Icon name="key" size={13} />
                <span class="bask-text">
                  {a().update ? t("비밀번호를 바꿀까요?") : t("비밀번호를 저장할까요?")} <b>{a().host}</b>
                  <Show when={a().username}> · {a().username}</Show>
                </span>
                <button class="btn primary sm" onClick={() => answer("save")}>{a().update ? t("바꾸기") : t("저장")}</button>
                <button class="btn sm" onClick={() => answer("skip")}>{t("안 함")}</button>
                <button class="btn sm ghost" title={t("이 사이트는 묻지 않기")} onClick={() => answer("never")}>{t("묻지 않기")}</button>
              </div>
            )}
          </Show>
          <label class="burl" classList={{ gone: finding() || !!ask() }}>
            <span class="bdot" classList={{ live: loading() }} />
            <input
              class="burl-in"
              spellcheck={false}
              autocomplete="off"
              placeholder={t("주소 또는 검색어")}
              value={draft() ?? url()}
              onFocus={(e) => {
                setDraft(e.currentTarget.value);
                e.currentTarget.select();
              }}
              onInput={(e) => setDraft(e.currentTarget.value)}
              onBlur={() => setDraft(null)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.isComposing) {
                  go(e.currentTarget.value);
                  e.currentTarget.blur();
                } else if (e.key === "Escape") e.currentTarget.blur();
              }}
            />
          </label>
          <Show when={recording()}>
            <div class="brec" title={t("브라우저에서 하는 동작을 기록하고 있어요")}>
              <span class="bdot live" />
              <span class="brec-text">{t("녹화 중")} · {steps().length}</span>
              <button class="btn primary sm" onClick={() => stopRec(true)}>{t("끝내기")}</button>
              <button class="btn sm ghost" onClick={() => stopRec(false)}>{t("취소")}</button>
            </div>
          </Show>
          <Show when={users().length && !ask() && !finding()}>
            <div class="picker" onClick={(e) => e.stopPropagation()}>
              <button class="icon-btn sm" classList={{ on: keys() }} title={t("저장된 비밀번호")} aria-label={t("저장된 비밀번호")} onClick={() => setKeys(!keys())}>
                <Icon name="key" size={14} />
              </button>
              <Show when={keys()}>
                <div class="pop cb-pop">
                  <div class="pop-label">{t("이 사이트 계정")}</div>
                  <For each={users()}>
                    {(name) => (
                      <button type="button" class="pop-item" onClick={() => fill(name)}>
                        <span class="pop-item-main">{name || t("(이름 없음)")}</span>
                        <span class="pop-item-sub">{t("채우기")}</span>
                      </button>
                    )}
                  </For>
                  <div class="pop-sep" />
                  <button type="button" class="pop-item" onClick={() => (setKeys(false), void inBrowserGo("open", state.space, "chrome://password-manager/passwords").catch(() => {}))}>
                    <span class="pop-item-main">{t("비밀번호 관리")}</span>
                  </button>
                </div>
              </Show>
            </div>
          </Show>
          <Show when={chromeReady() && !ask()}>
            <ChromeBar space={state.space} />
          </Show>
          <button class="icon-btn sm" title={t("기본 브라우저에서 열기")} aria-label={t("기본 브라우저에서 열기")} disabled={!url()} onClick={() => void openExternal(url())}>
            <Icon name="external" size={14} />
          </button>
        </div>
        <div class="bscreen" ref={area}>
          <Show when={still()}>{(src) => <img class="bstill" src={src()} alt="" />}</Show>
          {failed() ? <div class="bempty">{preparing() ?? t("브라우저를 열 수 없어요")}</div> : !url() ? <div class="bempty">{t("열린 페이지 없음")}</div> : null}
        </div>
      </div>
      <Show when={saving()}>{(l) => <DemoSheet steps={l()} onClose={() => setSaving(null)} />}</Show>
    </div>
  );
}

function DemoSheet(props: { steps: DemoStep[]; onClose: () => void }) {
  const first = props.steps.find((s) => s.t === "open");
  const [name, setName] = createSignal(demoSkillName(first?.t === "open" ? first.url : ""));
  const [what, setWhat] = createSignal("");
  const save = () => {
    const d = what().trim();
    if (!d) return toast(t("언제 쓰는 스킬인지 적어 주세요"));
    void newSkill(name(), d, demoSkillBody(d, props.steps), state.skills.map((s) => s.name))
      .then(() => {
        toast(t("스킬로 저장했어요. 설정 › 스킬에서 고칠 수 있어요"));
        props.onClose();
      })
      .catch((e) => toast(String(e).replace(/^Error:\s*/, "")));
  };
  return (
    <Sheet
      title={t("녹화한 동작을 스킬로")}
      class="sp-sheet"
      onClose={props.onClose}
      foot={
        <>
          <span class="spacer" />
          <button class="btn sm" onClick={props.onClose}>{t("취소")}</button>
          <button class="btn primary sm" disabled={!what().trim() || !name().trim()} onClick={save}>{t("저장")}</button>
        </>
      }
    >
      <div class="cb-form">
        <label class="sp-field">
          <span>{t("언제 쓰나요")}</span>
          <input class="input" value={what()} placeholder={t("예: 매주 매출 보고서 받기")} autofocus onInput={(e) => setWhat(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && !e.isComposing && save()} />
        </label>
        <label class="sp-field">
          <span>{t("스킬 이름")}</span>
          <input class="input" value={name()} spellcheck={false} onInput={(e) => setName(e.currentTarget.value)} />
        </label>
        <ol class="demo-steps">
          <For each={props.steps}>{(s) => <li>{stepLine(s)}</li>}</For>
        </ol>
        <p class="cb-note">{t("비밀번호는 저장하지 않아요. AI가 다시 할 때 저장된 비밀 값을 쓰거나 물어봐요.")}</p>
      </div>
    </Sheet>
  );
}
