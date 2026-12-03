import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, extname, basename } from "node:path";
import ts from "typescript";

const KEEP = [
  /^\/\/\/\s*<reference/,
  /@ts-(expect-error|ignore|nocheck|check)/,
  /eslint-disable|eslint-enable/,
  /@vite-ignore/,
  /[#@]__PURE__|[#@]__NO_SIDE_EFFECTS__/,
  /@vitest-environment/,
  /[#@]\s*sourceMappingURL/,
  /biome-ignore|prettier-ignore/,
  /^\/\/\s*swift-tools-version/,
  /^#!/,
  /^#\s*-\*-\s*coding/,
  /^#\s*(type:|noqa|pragma|pyright:|mypy:)/,
  /^#\s*shellcheck\s/,
];

const keep = (text) => KEEP.some((r) => r.test(text.trim()));

const isIdent = (c) => !!c && /[A-Za-z0-9_$]/.test(c);

function cLike(src, o) {
  const out = [];
  const n = src.length;
  let i = 0;
  const skipQuoted = (q) => {
    i++;
    while (i < n && src[i] !== q) {
      if (src[i] === "\\") i++;
      else if (o.swift && src[i] === "\\" && src[i + 1] === "(") break;
      i++;
    }
    i++;
  };
  const skipSwiftString = (hashes) => {
    const triple = src.startsWith('"""', i);
    const close = (triple ? '"""' : '"') + "#".repeat(hashes);
    const interp = "\\" + "#".repeat(hashes) + "(";
    i += triple ? 3 : 1;
    while (i < n) {
      if (src.startsWith(close, i)) {
        i += close.length;
        return;
      }
      if (src.startsWith(interp, i)) {
        i += interp.length;
        let depth = 1;
        while (i < n && depth > 0) {
          const c = src[i];
          if (c === "(") depth++;
          else if (c === ")") depth--;
          else if (c === '"') {
            skipSwiftString(0);
            continue;
          }
          i++;
        }
        continue;
      }
      if (hashes === 0 && src[i] === "\\") i++;
      i++;
    }
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (o.line !== false && c === "/" && d === "/") {
      const s = i;
      while (i < n && src[i] !== "\n") i++;
      out.push([s, i]);
      continue;
    }
    if (c === "/" && d === "*") {
      const s = i;
      i += 2;
      let depth = 1;
      while (i < n && depth > 0) {
        if (o.nested && src[i] === "/" && src[i + 1] === "*") (depth++, (i += 2));
        else if (src[i] === "*" && src[i + 1] === "/") (depth--, (i += 2));
        else i++;
      }
      out.push([s, i]);
      continue;
    }
    if (o.rust && (c === "r" || ((c === "b" || c === "c") && d === "r")) && !isIdent(src[i - 1])) {
      let j = i + (c === "r" ? 1 : 2);
      let h = 0;
      while (src[j] === "#") (h++, j++);
      if (src[j] === '"') {
        const close = '"' + "#".repeat(h);
        const end = src.indexOf(close, j + 1);
        i = end < 0 ? n : end + close.length;
        continue;
      }
    }
    if (o.swift && c === "#" && (d === "#" || d === '"')) {
      let j = i;
      let h = 0;
      while (src[j] === "#") (h++, j++);
      if (src[j] === '"') {
        i = j;
        skipSwiftString(h);
        continue;
      }
    }
    if (c === '"') {
      if (o.swift) skipSwiftString(0);
      else skipQuoted('"');
      continue;
    }
    if (c === "'") {
      if (o.rust) {
        if (d === "\\") {
          i += 2;
          while (i < n && src[i] !== "'") i++;
          i++;
          continue;
        }
        const cp = src.codePointAt(i + 1);
        const w = cp > 0xffff ? 2 : 1;
        if (src[i + 1 + w] === "'") {
          i += 2 + w;
          continue;
        }
        i++;
        continue;
      }
      if (o.swift) {
        i++;
        continue;
      }
      skipQuoted("'");
      continue;
    }
    i++;
  }
  return out.map(([s, e]) => ({ s, e }));
}

function script(src, file) {
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx$/.test(file) ? ts.ScriptKind.JSX : /\.ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);
  const found = new Map();
  const add = (r, parent) => {
    if (found.has(r.pos)) return;
    let s = r.pos;
    let e = r.end;
    if (parent && ts.isJsxExpression(parent) && !parent.expression) {
      s = parent.getStart(sf);
      e = parent.end;
    }
    found.set(r.pos, { s, e, text: src.slice(r.pos, r.end) });
  };
  const visit = (node, parent) => {
    if (node.kind === ts.SyntaxKind.JsxText || node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces) return;
    const lead = ts.getLeadingCommentRanges(src, node.pos) ?? [];
    for (const r of lead) add(r, parent);
    const kids = node.getChildren(sf);
    if (kids.length === 0) {
      const trail = ts.getTrailingCommentRanges(src, node.end) ?? [];
      for (const r of trail) add(r, parent);
    }
    for (const k of kids) visit(k, node);
  };
  visit(sf, undefined);
  const sheb = ts.getShebang(src);
  return [...found.values()].filter((c) => !(sheb && c.s === 0));
}

function python(src) {
  const out = [];
  const n = src.length;
  const lines = src.split("\n");
  const lineOf = (p) => src.slice(0, p).split("\n").length - 1;
  const stringAt = (at) => {
    let j = at;
    let k = 0;
    while (k < 2 && /[rRbBuUfF]/.test(src[j])) (j++, k++);
    return (src[j] === "'" || src[j] === '"') && (j === at || !isIdent(src[at - 1]));
  };
  const skipString = (at) => {
    let j = at;
    let prefix = "";
    while (/[rRbBuUfF]/.test(src[j])) prefix += src[j++];
    const q = src[j];
    const triple = src.startsWith(q.repeat(3), j);
    const close = triple ? q.repeat(3) : q;
    const f = /f/i.test(prefix);
    j += close.length;
    let brace = 0;
    while (j < n) {
      const c = src[j];
      if (f && brace === 0 && c === "{" && src[j + 1] === "{") {
        j += 2;
        continue;
      }
      if (f && c === "{") {
        brace++;
        j++;
        continue;
      }
      if (f && brace > 0) {
        if (c === "}") brace--;
        else if ((c === "'" || c === '"') && !src.startsWith(close, j)) {
          j = skipString(j);
          continue;
        }
        j++;
        continue;
      }
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (src.startsWith(close, j)) return j + close.length;
      if (!triple && c === "\n") return j;
      j++;
    }
    return n;
  };
  let i = 0;
  let depth = 0;
  let lineStart = true;
  while (i < n) {
    const c = src[i];
    if (c === "#") {
      const s = i;
      while (i < n && src[i] !== "\n") i++;
      out.push({ s, e: i, text: src.slice(s, i) });
      continue;
    }
    if (c === "\\" && src[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (c === "\n") {
      if (depth === 0) lineStart = true;
      i++;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (stringAt(i)) {
      const s = i;
      const wasStart = lineStart && depth === 0;
      i = skipString(i);
      lineStart = false;
      if (wasStart) {
        let j = i;
        for (;;) {
          while (src[j] === " " || src[j] === "\t") j++;
          if (stringAt(j)) j = skipString(j);
          else break;
        }
        if (j >= n || src[j] === "\n" || src[j] === "#" || src[j] === "\r") {
          out.push({ s, e: j, text: src.slice(s, j), doc: true });
          i = j;
        }
      }
      continue;
    }
    if (isIdent(c)) {
      while (i < n && isIdent(src[i])) i++;
      lineStart = false;
      continue;
    }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth = Math.max(0, depth - 1);
    lineStart = false;
    i++;
  }
  for (const r of out) {
    if (!r.doc) continue;
    const ln = lineOf(r.s);
    const indent = lines[ln].match(/^\s*/)[0];
    let p = ln - 1;
    while (p >= 0 && /^\s*(#.*)?$/.test(lines[p])) p--;
    const opener = p >= 0 && /:\s*(#.*)?$/.test(lines[p]);
    let q = lineOf(r.e) + 1;
    while (q < lines.length && /^\s*(#.*)?$/.test(lines[q])) q++;
    const nextIndent = q < lines.length ? lines[q].match(/^\s*/)[0].length : -1;
    if (opener && nextIndent < indent.length) r.repl = "pass";
  }
  return out;
}

function shell(src) {
  const out = [];
  const lines = src.split("\n");
  let pos = 0;
  let quote = "";
  let heredoc = "";
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (heredoc) {
      if (line.replace(/^\t+/, "").trim() === heredoc) heredoc = "";
      pos += line.length + 1;
      continue;
    }
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (quote) {
        if (quote === '"' && c === "\\") j++;
        else if (c === quote) quote = "";
        continue;
      }
      if (c === "\\") {
        j++;
        continue;
      }
      if (c === "'" || c === '"') {
        quote = c;
        continue;
      }
      if (c === "#" && (j === 0 || /[\s;|&()]/.test(line[j - 1]))) {
        if (!(li === 0 && j === 0 && line[1] === "!")) out.push({ s: pos + j, e: pos + line.length, text: line.slice(j) });
        break;
      }
    }
    const hd = !quote && line.match(/<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/);
    if (hd) heredoc = hd[1];
    pos += line.length + 1;
  }
  return out;
}

function hashConfig(src) {
  const out = [];
  let pos = 0;
  for (const line of src.split("\n")) {
    let quote = "";
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (quote) {
        if (quote === '"' && c === "\\") j++;
        else if (c === quote) quote = "";
        continue;
      }
      if (c === "'" || c === '"') {
        if (j === 0 || /[\s:\[{,=(]/.test(line[j - 1])) quote = c;
        continue;
      }
      if (c === "#" && (j === 0 || /\s/.test(line[j - 1]))) {
        out.push({ s: pos + j, e: pos + line.length, text: line.slice(j) });
        break;
      }
    }
    pos += line.length + 1;
  }
  return out;
}

function html(src, file) {
  const out = [];
  const re = /<!--[\s\S]*?-->/g;
  const blocks = [];
  const tag = /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = tag.exec(src))) {
    const start = m.index + m[0].indexOf(">") + 1;
    blocks.push([start, start + m[3].length]);
    if (m[1].toLowerCase() === "style") for (const r of cLike(m[3], { line: false })) out.push({ s: r.s + start, e: r.e + start });
    else if (!/type\s*=\s*["']?(application\/(ld\+)?json|importmap|text\/template)/i.test(m[2])) for (const r of script(m[3], file + ".js")) out.push({ s: r.s + start, e: r.e + start, text: r.text });
  }
  while ((m = re.exec(src))) {
    if (blocks.some(([a, b]) => m.index >= a && m.index < b)) continue;
    out.push({ s: m.index, e: m.index + m[0].length });
  }
  return out;
}

function langOf(file, src) {
  const ext = extname(file);
  if ([".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx"].includes(ext)) return "script";
  if (ext === ".rs") return "rust";
  if (ext === ".swift") return "swift";
  if ([".c", ".h", ".m", ".mm", ".cc", ".cpp"].includes(ext)) return "c";
  if (ext === ".css") return "css";
  if (ext === ".py") return "python";
  if (ext === ".sh") return "shell";
  if ([".toml", ".yml", ".yaml"].includes(ext)) return "config";
  if ([".html", ".plist", ".entitlements", ".xml", ".svg"].includes(ext)) return "html";
  if (!ext && src.startsWith("#!")) {
    const first = src.slice(0, src.indexOf("\n"));
    if (/python/.test(first)) return "python";
    if (/\b(ba|z)?sh\b/.test(first)) return "shell";
    if (/node/.test(first)) return "script";
  }
  return null;
}

export function comments(file, src) {
  const lang = langOf(file, src);
  let found;
  switch (lang) {
    case "script":
      found = script(src, file);
      break;
    case "rust":
      found = cLike(src, { rust: true, nested: true });
      break;
    case "swift":
      found = cLike(src, { swift: true, nested: true });
      break;
    case "c":
      found = cLike(src, {});
      break;
    case "css":
      found = cLike(src, { line: false });
      break;
    case "python":
      found = python(src);
      break;
    case "shell":
      found = shell(src);
      break;
    case "config":
      found = hashConfig(src);
      break;
    case "html":
      found = html(src, file);
      break;
    default:
      return [];
  }
  return found
    .map((r) => ({ ...r, text: r.text ?? src.slice(r.s, r.e) }))
    .filter((r) => !keep(r.text))
    .sort((a, b) => a.s - b.s)
    .filter((r, i, all) => i === 0 || r.s >= all[i - 1].e);
}

export function strip(src, found) {
  if (!found.length) return src;
  const del = new Uint8Array(src.length);
  const ins = new Map();
  for (const r of found) {
    for (let k = r.s; k < r.e; k++) del[k] = 1;
    if (r.repl) ins.set(r.s, r.repl);
    else if (isIdent(src[r.s - 1]) && isIdent(src[r.e])) ins.set(r.s, " ");
  }
  const lines = [];
  let start = 0;
  for (let k = 0; k <= src.length; k++) {
    if (k === src.length || src[k] === "\n") {
      let text = "";
      let touched = false;
      for (let x = start; x < k; x++) {
        if (ins.has(x)) text += ins.get(x);
        if (del[x]) touched = true;
        else text += src[x];
      }
      if (touched && text.trim() === "") lines.push(null);
      else lines.push(touched ? text.replace(/[ \t]+$/, "") : text);
      start = k + 1;
    }
  }
  const kept = [];
  for (let k = 0; k < lines.length; k++) {
    if (lines[k] !== null) {
      kept.push({ text: lines[k], afterGap: k > 0 && lines[k - 1] === null });
    }
  }
  const res = [];
  for (const l of kept) {
    if (l.afterGap && l.text.trim() === "") {
      const prev = res.length ? res[res.length - 1] : undefined;
      if (prev === undefined || prev.trim() === "" || /[{(\[:]\s*$/.test(prev)) continue;
    }
    res.push(l.text);
  }
  while (res.length > 1 && res[res.length - 1] === "" && res[res.length - 2].trim() === "") res.splice(res.length - 2, 1);
  return res.join("\n");
}

const VENDORED = existsSync("notices/skills") ? readdirSync("notices/skills").map((s) => `skills/${s}/`) : [];

export function files() {
  return execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter(Boolean)
    .filter((f) => !f.startsWith("notices/") && !VENDORED.some((v) => f.startsWith(v)))
    .filter((f) => existsSync(f));
}

function main() {
  const fix = process.argv.includes("--fix");
  const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const list = only.length ? only : files();
  const bad = [];
  for (const f of list) {
    const lang = langOf(f, "");
    let src;
    try {
      src = readFileSync(f, "utf8");
    } catch {
      continue;
    }
    if (!lang && !langOf(f, src)) continue;
    const found = comments(f, src);
    if (!found.length) continue;
    if (fix) writeFileSync(f, strip(src, found));
    else for (const r of found) bad.push(`${f}:${src.slice(0, r.s).split("\n").length}: ${r.text.split("\n")[0].slice(0, 100)}`);
  }
  if (!fix && bad.length) {
    console.error(bad.join("\n"));
    console.error(`\n${bad.length} comment(s). Ondra code carries no comments.`);
    process.exit(1);
  }
}

if (process.argv[1] && basename(process.argv[1]) === "comments.mjs") main();
