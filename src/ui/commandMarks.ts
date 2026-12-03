export type Mark = [number, number, "cmd" | "skill"];

export function commandMarks(text: string, commands: { name: string; skill?: boolean }[]): Mark[] {
  const marks: Mark[] = [];
  const lead = /^(\s*)\/(\S+)/.exec(text);
  const first = lead && commands.find((c) => c.name === lead[2]);
  if (lead && first) marks.push([lead[1].length, lead[0].length, first.skill ? "skill" : "cmd"]);
  for (const m of text.matchAll(/(^|\s)\/(skill:\S+)/g)) {
    const start = m.index + m[1].length;
    if (start === marks[0]?.[0]) continue;
    if (commands.some((c) => c.skill && c.name === m[2])) marks.push([start, start + m[2].length + 1, "skill"]);
  }
  return marks;
}
