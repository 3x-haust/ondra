export type Entity = { type: string; offset: number; length: number; url?: string; language?: string; user?: { id: number } };
export type Rich = { text: string; entities: Entity[] };
export type Who = { text: string; id?: number };

const FENCE = /```(?:([\w+#.-]*)[ \t]*\n)?([\s\S]*?)(?:\n?```|$)/g;
const INLINE =
  /(https?:\/\/[^\s)>\]]+)|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|(?<![\w*])\*(?![\s*])([^*\n]+?)(?<!\s)\*(?![\w*])|<a?:([\w~]+):\d+>|<@!?([^>\s|]+)>|<#([^>\s|]+)>|<t:(\d+)(?::\w)?>/g;

export function rich(text: string, who: (id: string) => Who | undefined = () => undefined, room: (id: string) => string | undefined = () => undefined): Rich {
  const out: Rich = { text: "", entities: [] };
  const add = (s: string) => void (out.text += s);
  const spaced = (s: string) => add(s.replace(/[ \t]{2,}/g, " ").replace(/^[ \t]+/, (x) => (/[ \t]$/.test(out.text) ? "" : x)));
  const within = (type: string, write: () => void, more: Partial<Entity> = {}) => {
    const offset = out.text.length;
    const at = out.entities.length;
    write();
    const length = out.text.length - offset;
    if (length) out.entities.splice(at, 0, { type, offset, length, ...more });
  };
  const inline = (s: string) => {
    let at = 0;
    for (const m of s.matchAll(INLINE)) {
      spaced(s.slice(at, m.index));
      at = m.index + m[0].length;
      const [all, url, code, label, href, bold, under, strike, italic, emoji, person, channel, time] = m;
      if (url) add(all);
      else if (code) within("code", () => add(code));
      else if (href) label === href ? add(href) : within("text_link", () => inline(label), { url: href });
      else if (bold) within("bold", () => inline(bold));
      else if (under) within("underline", () => inline(under));
      else if (strike) within("strikethrough", () => inline(strike));
      else if (italic) within("italic", () => inline(italic));
      else if (emoji) add(`:${emoji}:`);
      else if (person) {
        const p = who(person);
        if (p?.id) within("text_mention", () => add(p.text), { user: { id: p.id } });
        else add(p?.text ?? "");
      } else if (channel) add(room(channel) ?? "");
      else if (time) add(new Date(Number(time) * 1000).toLocaleString());
    }
    spaced(s.slice(at));
  };
  const lines = (s: string) => {
    let quote: Entity | undefined;
    for (const [i, line] of s.split("\n").entries()) {
      if (i) add("\n");
      const quoted = /^>\s?(.*)$/.exec(line);
      const from = out.text.length;
      const indent = /^[ \t]*/.exec(line)![0];
      const head = /^#{1,3}\s+(.*)$/.exec(line);
      if (quoted) inline(quoted[1]);
      else if (head) within("bold", () => inline(head[1]));
      else {
        add(indent);
        inline(line.slice(indent.length).replace(/^-#\s+/, ""));
      }
      if (!quoted) quote = undefined;
      else if (quote) quote.length = out.text.length - quote.offset;
      else out.entities.push((quote = { type: "blockquote", offset: from, length: out.text.length - from }));
    }
  };
  let at = 0;
  for (const m of text.matchAll(FENCE)) {
    lines(text.slice(at, m.index));
    within("pre", () => add(m[2]), m[1] ? { language: m[1] } : {});
    at = m.index + m[0].length;
  }
  lines(text.slice(at));
  return part(out);
}

export function part(r: Rich, from = 0, to = r.text.length): Rich {
  while (from < to && /\s/.test(r.text[from])) from++;
  while (to > from && /\s/.test(r.text[to - 1])) to--;
  return {
    text: r.text.slice(from, to),
    entities: r.entities.flatMap((e) => {
      const a = Math.max(e.offset, from);
      const b = Math.min(e.offset + e.length, to);
      return b > a ? [{ ...e, offset: a - from, length: b - a }] : [];
    }),
  };
}

export function parts(r: Rich, most: number): Rich[] {
  const out: Rich[] = [];
  let from = 0;
  while (r.text.length - from > most) {
    const line = r.text.lastIndexOf("\n", from + most);
    let to = line > from + most / 2 ? line : from + most;
    if (/[\uD800-\uDBFF]/.test(r.text[to - 1])) to--;
    out.push(part(r, from, to));
    from = to;
  }
  out.push(part(r, from));
  return out.filter((p) => p.text);
}
