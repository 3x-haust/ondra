# Ondra web

The Ondra page at https://axolotl.zip/ondra. It is not a site of its own: the [axolotl](https://github.com/3x-haust/axolotl) site pulls this folder at build time and mounts it at `mount`.

## Contract

- `project.json`: name, mount path, colours, icons, the card on the company page, and the page's title, description and share image (ko, en).
- `src/index.tsx`: exports `routes`, a map from the path under the mount (`""` for the first page) to a React component.
- `public/`: files served at `/projects/ondra/` (icons, share image, card shots, the intro film).
- Code imports shared pieces only from `@axolotl/kit`. React, styled-components and motion come from the axolotl site.
- Ondra's own design tokens are in `src/design.ts`. The feature demos in `src/demos.tsx` are live components, not recordings, so they follow the colour mode and language.

## Working on it

Keep `ondra` and `axolotl` side by side (`~/Personal/ondra`, `~/Personal/axolotl`). `npm run dev` in axolotl links this folder, so edits here show up live at http://localhost:4180/ondra. From a worktree, point axolotl at it with `PROJECT_ONDRA_DIR=<worktree>/site`.

- `node site/scripts/assets.mjs`: re-shoot the app screenshots, card shots, icons and share image. It needs the app's web UI running (`pnpm vite`, then `ONDRA_URL=http://localhost:<port>`) and uses `playwright-core` from the axolotl checkout (`AXOLOTL_DIR`).
- The intro film lives in `public/film/ondra-film-{ko,en}.mp4` with a `-poster.jpg` each.

A push to `main` that touches `site/` runs `.github/workflows/site.yml`. It writes this commit into axolotl's `projects.json`, and that commit deploys axolotl.zip.

`pages/` is the old GitHub Pages address (3x-haust.github.io/ondra). It only sends visitors on to axolotl.zip/ondra.
