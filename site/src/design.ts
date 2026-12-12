import { cssVars, fonts } from "@axolotl/kit";

export const ondraLight = {
  "page": "#fafafa",
  "dot": "rgb(24 24 27 / 0.11)",
  "panel": "#f4f4f5",
  "surface": "#ffffff",
  "win": "#ffffff",
  "win-bar": "#fcfcfc",
  "sunk": "#f4f4f5",
  "ink": "#18181b",
  "ink-2": "#52525b",
  "ink-3": "#a1a1aa",
  "line": "#e4e4e7",
  "line-2": "#d4d4d8",
  "wire": "#a1a1aa",
  "btn": "#f4f4f5",
  "btn-hover": "#e9e9ec",
  "accent": "#1f6fd8",
  "accent-2": "#4d9cf0",
  "accent-soft": "rgb(31 111 216 / 0.08)",
  "live": "#1f6fd8",
  "amber": "#e08a00",
  "amber-soft": "rgb(245 158 11 / 0.09)",
  "ok": "#0f9f6e",
  "ok-soft": "rgb(16 185 129 / 0.09)",
  "host": "#7c5cdb",
  "host-soft": "rgb(124 92 219 / 0.09)",
  "win-shadow": "0 0 0 1px #e4e4e7, 0 1px 2px rgb(0 0 0 / 0.04), 0 8px 24px -12px rgb(0 0 0 / 0.12)",
  "node-shadow": "0 1px 2px rgb(0 0 0 / 0.04)",
  "tile": "linear-gradient(180deg, #ffffff, #f1f1f3)",
  "tile-edge": "inset 0 0 0 1px #e4e4e7",
  "r": "14px",
};

export const ondraDark: Partial<typeof ondraLight> = {
  "page": "#0b0b0c",
  "dot": "rgb(255 255 255 / 0.075)",
  "panel": "#141416",
  "surface": "#121214",
  "win": "#121214",
  "win-bar": "#151517",
  "sunk": "#1a1a1d",
  "ink": "#f1f3f7",
  "ink-2": "#a1a1aa",
  "ink-3": "#6b6b73",
  "line": "rgb(255 255 255 / 0.09)",
  "line-2": "rgb(255 255 255 / 0.15)",
  "wire": "#5b5b63",
  "btn": "#1c1c1f",
  "btn-hover": "#252528",
  "accent": "#4d9cf0",
  "accent-2": "#7db6f4",
  "accent-soft": "rgb(77 156 240 / 0.13)",
  "live": "#4d9cf0",
  "amber": "#f6b04a",
  "amber-soft": "rgb(245 158 11 / 0.13)",
  "ok": "#4fd4a0",
  "ok-soft": "rgb(16 185 129 / 0.13)",
  "host": "#a68cf2",
  "host-soft": "rgb(166 140 242 / 0.13)",
  "win-shadow": "0 0 0 1px rgb(255 255 255 / 0.09), 0 8px 24px -12px rgb(0 0 0 / 0.6)",
  "node-shadow": "0 1px 2px rgb(0 0 0 / 0.3)",
  "tile": "linear-gradient(180deg, #1d1d20, #141416)",
  "tile-edge": "inset 0 0 0 1px rgb(255 255 255 / 0.08)",
};

export const ondra = { light: ondraLight, dark: { ...ondraLight, ...ondraDark } };

export const ondraCss = `
${cssVars({ ...ondraLight, font: fonts.text, display: fonts.display, mono: fonts.mono })}
&[data-scheme="dark"] {
${cssVars(ondraDark)}
}
`;

export const hit = (x = 0, place = true) => `
  ${place ? "position: relative;" : ""}
  &::after {
    content: "";
    position: absolute;
    top: 50%;
    left: ${-x}px;
    right: ${-x}px;
    height: 44px;
    transform: translateY(-50%);
  }
`;
