import { connectLink, getReady, remote, sharesSpace, shareSpace } from "../engine/remote";
import { hostName } from "../engine/hosts";
import { t } from "../i18n";
import { ownSpaces, spaceById, state } from "../state/store";
import { toast } from "../state/ui";
import { Icon } from "./Icon";
import { openMenuAt, type MenuEntry } from "./taskMenu";
import { Show } from "solid-js";

async function copyLink() {
  const link = await connectLink().catch(() => undefined);
  if (!link) return toast(t("아직 연결을 준비하고 있어요"), "bad");
  await navigator.clipboard.writeText(link);
  toast(t("링크를 복사했어요. 다른 컴퓨터의 Ondra에서 설정 › 연결 › 기기 추가에 붙여 넣어 주세요"), "info", undefined, { stay: true });
}

export function shareMenu(space: string): MenuEntry[] {
  const known = (state.settings.hosts ?? []).map((h) => h.id);
  const list = [...remote().devices].sort((a, b) => (known.indexOf(a.id) + 1 || 1e9) - (known.indexOf(b.id) + 1 || 1e9));
  const nameOf = (d: { id: string; name: string }) => (known.includes(d.id) ? hostName(d.id) : d.name);
  const toggle = (d: { id: string; name: string }) => {
    const on = !sharesSpace(d.id, space);
    shareSpace(d.id, space, on);
    toast(on ? t("{name}에서도 이 워크스페이스를 써요", { name: nameOf(d) }) : t("{name}에서 이 워크스페이스를 숨겼어요", { name: nameOf(d) }));
  };
  return [
    ...list.map((d): MenuEntry => ({ id: `device:${d.id}`, label: nameOf(d), icon: "monitor", checked: sharesSpace(d.id, space), run: () => toggle(d) })),
    ...(list.length ? (["sep"] as MenuEntry[]) : []),
    { id: "link", label: t("다른 컴퓨터 연결 링크 복사"), icon: "link", run: () => void copyLink() },
  ];
}

export function ShareSpace() {
  const mine = () => ownSpaces().some((s) => s.id === state.space);
  const title = () => t("{space} 공유", { space: t(spaceById(state.space).label) });
  return (
    <Show when={mine()}>
      <button class="icon-btn" title={title()} aria-label={title()} aria-haspopup="menu" onClick={(e) => (getReady(), openMenuAt(`share:${state.space}`, () => shareMenu(state.space), e.currentTarget.getBoundingClientRect(), e.detail === 0))}>
        <Icon name="share" size={16} />
      </button>
    </Show>
  );
}
