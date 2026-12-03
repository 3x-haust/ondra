import { createSignal, For, Show } from "solid-js";
import { ownSpace, ownSpaces, state } from "../state/store";
import type { SpaceId } from "../state/types";
import { t } from "../i18n";

export function createSpacePick(want: () => SpaceId | undefined = () => state.space) {
  const [picked, setPicked] = createSignal<SpaceId>();
  return [() => ownSpace(picked() ?? want()), setPicked] as const;
}

export function SpacePick(props: { space: SpaceId; onPick: (id: SpaceId) => void; spaces?: { id: string; label: string }[] }) {
  const list = () => props.spaces ?? ownSpaces().map((s) => ({ id: s.id, label: t(s.label) }));
  return (
    <Show when={list().length > 1}>
      <select class="select" aria-label={t("워크스페이스|one")} value={props.space} onChange={(e) => props.onPick(e.currentTarget.value)}>
        <For each={list()}>{(s) => <option value={s.id}>{s.label}</option>}</For>
      </select>
    </Show>
  );
}
