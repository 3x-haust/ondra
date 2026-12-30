import { createReadStream, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "../node_modules/@excalidraw/excalidraw/dist");
const root = join(dist, "prod/fonts");
const BIG = "Xiaolai";
const KEPT = [[0x3040, 0x30ff], [0x3130, 0x318f], [0xac00, 0xd7a3]];

function keptOfBig() {
  const code = readdirSync(join(dist, "dev")).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(dist, "dev", f), "utf8")).find((s) => s.includes(`${BIG}-Regular-`));
  const file = new Map([...(code ?? "").matchAll(/var (\w+) = "[^"]*?(Xiaolai-Regular-[^"/]+\.woff2)"/g)].map((m) => [m[1], m[2]]));
  const kept = [...(code ?? "").matchAll(/uri: (\w+),\s*descriptors: \{\s*unicodeRange: "([^"]+)"/g)]
    .filter(([, name, ranges]) => file.has(name) && ranges.replaceAll("U+", "").split(",").some((r) => {
      const [low, high = low] = r.trim().split("-").map((x) => parseInt(x, 16));
      return KEPT.some(([a, b]) => low <= b && high >= a);
    }))
    .map((m) => file.get(m[1]));
  if (kept.length < 40) throw new Error(`Excalidraw's ${BIG} font changed: only ${kept.length} parts with Hangul or kana found`);
  return new Set(kept);
}

export function drawingFonts() {
  const files = () => {
    const big = keptOfBig();
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => readdirSync(join(root, d.name)).filter((f) => d.name !== BIG || big.has(f)).map((f) => `${d.name}/${f}`));
  };
  return {
    name: "drawing-fonts",
    configureServer(server) {
      const known = new Set(files());
      server.middlewares.use("/excalidraw/fonts/", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\//, "");
        if (!known.has(name)) return res.writeHead(404).end();
        res.setHeader("content-type", "font/woff2");
        createReadStream(join(root, name)).on("error", next).pipe(res);
      });
    },
    generateBundle() {
      for (const name of files()) this.emitFile({ type: "asset", fileName: `excalidraw/fonts/${name}`, source: readFileSync(join(root, name)) });
    },
  };
}
