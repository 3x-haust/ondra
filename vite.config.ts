import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import process from "node:process";
import { drawingFonts } from "./scripts/drawing-fonts.mjs";
import { simpleIconsAll } from "./scripts/simple-icons-all.mjs";
const host = process.env.TAURI_DEV_HOST;

const reloadOnCore = {
  name: "reload-on-core",
  handleHotUpdate({ file, server }: { file: string; server: { ws: { send: (p: { type: "full-reload" }) => void } } }) {
    if (/\/src\/(engine|state|lib)\//.test(file)) {
      server.ws.send({ type: "full-reload" });
      return [];
    }
  },
};

export default defineConfig(() => ({
  plugins: [solid(), reloadOnCore, simpleIconsAll(), drawingFonts()],
  build: {
    rollupOptions: {
      input: { main: "index.html", pdf: "pdf.html", drawing: "drawing.html" },
      output: {
        assetFileNames: (asset) => asset.originalFileNames.some((name) => /pdfjs-dist\/(cmaps|standard_fonts|wasm)\//.test(name))
          ? "assets/pdf/[name][extname]" : "assets/[name]-[hash][extname]",
      },
    },
    assetsInlineLimit: (path) => /pdfjs-dist\/(cmaps|standard_fonts|wasm)\//.test(path) ? false : undefined,
  },

  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
