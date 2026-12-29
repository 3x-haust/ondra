import { inSpace, peek, put } from "./viewState";

export function inPinOrder<T extends { id: string }>(list: T[], order: readonly string[]): T[] {
  const at = new Map(order.map((id, i) => [id, i]));
  return [...list].sort((a, b) => (at.get(a.id) ?? order.length) - (at.get(b.id) ?? order.length));
}
export function placedAt(ids: readonly string[], id: string, to: number): string[] {
  const rest = ids.filter((x) => x !== id);
  const i = Math.max(0, Math.min(to, rest.length));
  return [...rest.slice(0, i), id, ...rest.slice(i)];
}
export const pinOrder = (space: string) => (peek(inSpace(space, "pins")) as string[] | undefined) ?? [];
export const setPinOrder = (space: string, ids: string[]) => put(inSpace(space, "pins"), ids);
