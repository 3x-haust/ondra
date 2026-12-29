import { createEffect, createResource, createRoot, on, Show } from "solid-js";
import { BUILTIN, parseSpec, pictureBody, type PetSpec } from "../pet/spec";
import type { Act } from "../pet/brain";
import { petConfig } from "../engine/pet";
import { fileSrc, petList } from "../lib/native";
import { state } from "../state/store";
import { splitSpaceId } from "../state/mirror";
import { noMotion } from "./glide";

const chosen = createRoot(() => {
  const [spec] = createResource(
    () => `${petConfig().ids[0]}\n${state.settings.pet?.v ?? 0}`,
    async (key): Promise<PetSpec> => {
      const [id, v] = key.split("\n");
      if (id === BUILTIN.id) return BUILTIN;
      const p = (await petList().catch(() => [])).find((x) => x.id === id);
      return (p && parseSpec(p.id, p.json, (f) => `${fileSrc(`${p.dir}/${f}`)}?v=${v}`)) || BUILTIN;
    },
    { initialValue: BUILTIN },
  );
  return () => (splitSpaceId(state.space) ? BUILTIN : (spec.latest ?? BUILTIN));
});

const FILL = 0.9;

export function AgentFace(props: { size: number; act?: Act; src?: string }) {
  const src = () => props.src ?? chosen().actions[props.act ?? "idle"] ?? chosen().actions.idle!;
  const still = () => !props.act || noMotion();
  const [body] = createResource(src, pictureBody);
  const fit = () => {
    const b = body.latest;
    if (!b) return { width: `${props.size}px`, height: `${props.size}px`, transform: "none" };
    const w = b.box.r - b.box.l + 1;
    const h = b.box.b - b.box.t + 1;
    const k = (props.size * FILL) / Math.max(w, h);
    return { width: `${b.w * k}px`, height: `${b.h * k}px`, transform: `translate(${props.size / 2 - (b.box.l + w / 2) * k}px, ${props.size / 2 - (b.box.t + h / 2) * k}px)` };
  };
  const freeze = (el: HTMLCanvasElement) =>
    createEffect(on(src, (s) => {
      const im = new Image();
      im.onload = () => {
        el.width = im.naturalWidth;
        el.height = im.naturalHeight;
        el.getContext("2d")?.drawImage(im, 0, 0);
      };
      im.src = s;
    }));
  return (
    <span class="agent-face" style={{ width: `${props.size}px`, height: `${props.size}px` }} aria-hidden="true">
      <Show when={still()} fallback={<img src={src()} alt="" draggable={false} style={fit()} />}>
        <canvas ref={freeze} style={fit()} />
      </Show>
    </span>
  );
}
