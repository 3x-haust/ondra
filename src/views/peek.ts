const GAP = 4;
const EDGE = 8;
const TITLE_MID = 22;

export function placePeek(row: { top: number; height: number; right: number }, height: number, view: number): { left: number; top: number } {
  const top = row.top + row.height / 2 - TITLE_MID;
  return { left: Math.round(row.right + GAP), top: Math.round(Math.max(EDGE, Math.min(top, view - EDGE - height))) };
}

export function plainLine(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);
}
