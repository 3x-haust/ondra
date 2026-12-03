import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { comments, files, strip } from "../scripts/comments.mjs";

describe("Ondra code", () => {
  it("carries no comments", () => {
    const found: string[] = [];
    for (const f of files()) {
      let src: string;
      try {
        src = readFileSync(f, "utf8");
      } catch {
        continue;
      }
      for (const c of comments(f, src)) found.push(`${f}:${src.slice(0, c.s).split("\n").length}`);
    }
    expect(found).toEqual([]);
  }, 120_000);

  it("finds comments without touching strings", () => {
    const rs = 'let a = "// not"; // yes\nlet b = r#"/* not */"#; /* yes */\nlet c = \'/\'; fn f<\'a>() {}\n';
    expect(strip(rs, comments("x.rs", rs))).toBe('let a = "// not";\nlet b = r#"/* not */"#;\nlet c = \'/\'; fn f<\'a>() {}\n');
    const ts = 'const u = "http://x"; // yes\nconst r = /\\/\\//; /* yes */\nconst t = `// ${1}`;\n';
    expect(strip(ts, comments("x.ts", ts))).toBe('const u = "http://x";\nconst r = /\\/\\//;\nconst t = `// ${1}`;\n');
    const py = '#!/usr/bin/env python3\n"""doc"""\nx = "#no"  # yes\ndef f():\n    """only"""\n';
    expect(strip(py, comments("x.py", py))).toBe('#!/usr/bin/env python3\nx = "#no"\ndef f():\n    pass\n');
    const sw = 'let s = "a \\(f("//")) b" // yes\n/* a /* nested */ b */\nlet t = #"//"#\n';
    expect(strip(sw, comments("x.swift", sw))).toBe('let s = "a \\(f("//")) b"\nlet t = #"//"#\n');
    const sh = '#!/bin/sh\n# yes\necho "#no" $# ${#x} # yes\ncat <<EOF\n# kept\nEOF\n';
    expect(strip(sh, comments("x.sh", sh))).toBe('#!/bin/sh\necho "#no" $# ${#x}\ncat <<EOF\n# kept\nEOF\n');
    const pl = '<plist>\n<!-- yes -->\n<dict><key>a</key><string>&lt;!-- no --&gt;</string></dict>\n</plist>\n';
    expect(strip(pl, comments("Info.plist", pl))).toBe('<plist>\n<dict><key>a</key><string>&lt;!-- no --&gt;</string></dict>\n</plist>\n');
  });
});
