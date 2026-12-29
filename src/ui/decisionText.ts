import type { Block } from "../state/types";

export function dropAsked(blocks: Block[]): Block[] {
  const last = blocks[blocks.length - 1] as { type?: string; text?: string } | undefined;
  if (last?.type !== "text" || !last.text) return blocks;
  const text = last.text.replace(/(^|[.!。\n]\s*)[^.!?。\n]*\?\s*$/, "$1").trim();
  if (text === last.text) return blocks;
  return text ? [...blocks.slice(0, -1), { ...last, text } as Block] : blocks.slice(0, -1);
}

export function bareLabel(label: string): string {
  return label.replace(/\s*(?:[·\-–—,]\s*|\(\s*)(?:추천|권장|recommended)\s*\)?\s*$/i, "").trim() || label;
}

export function whyOf(blocks: Block[]): string {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i] as { type?: string; text?: string };
    if (b.type !== "text" || !b.text) continue;
    const said = b.text
      .replace(/```[\s\S]*?(```|$)/g, "")
      .split(/\n\s*\n/)
      .map((x) => x.split("\n").filter((l) => !/^\s*(#{1,6}\s|\||[-*_]{3,}\s*$)/.test(l)).join(" "))
      .map((x) => x.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(^|\s)([-*]|\d+\.)\s+/g, "$1").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (said.length) return said[said.length - 1];
  }
  return "";
}
