---
name: whats-new
description: >
  Make the "새 소식" window that opens after an Ondra update: one short video,
  a title and one or two lines per change, and one card for the fixes. Use
  before every release, fix releases too, or when asked for release videos,
  새 소식 or 업데이트 영상.
---

# What's new

After an update, fix releases too, Ondra opens one window with a card per change.
Only what came after the version the person had shows, the older version first and fixes last. The videos ship inside the app, so they play offline.

| File | What it holds |
|---|---|
| `src/whatsnew/news.json` | `releases`, newest first: the version and its cards. A card has an `id` (its video) or `"fixes": true` (no video, the Ondra mark instead), then `title` and `points` in `ko` and `en` |
| `src/whatsnew/media/<id>.<ko or en>.<light or dark>.mp4` | Four videos per card. The window plays the one that matches the app's language and theme |
| `scripts/whatsnew/scenes.mjs` | What happens in each video, and the English for the sample data |
| `scripts/whatsnew.mjs` | Films the real app with sample data and checks the result |

## When it shows

- Every release needs its own entry at the top. `scripts/release.mjs` stops without one. `--no-news` skips that, only when the user says so, and people then get that version's text notes.
- `x.y.0`: at least one card with a video. Delete every older entry with its videos and scenes, so the app stays small.
- `x.y.1` and later: add an entry above the others and keep them. Someone who skipped `x.y.0` still gets its videos.

## Steps

1. From the commits since the last tag, keep a change only when a person would do something new after reading it, or stop working around something. No internal work.
2. Each of those is a card with a video, 4 at most. Fixes people met go on one card, `"fixes": true`, the last, titled `수정된 문제` and `Fixes`, 3 points at most. One real change is one card: never fill it up.
3. Write the copy. The title says what the person can do now. The points say where to press and one more thing worth knowing. Follow `docs/DESIGN.md` section 10, and try every claim in the app first.
4. Write one scene per card with a video, then film. Without an id it films the newest release:

   ```sh
   node scripts/whatsnew.mjs record --sheet "$TMPDIR/news"
   node scripts/whatsnew.mjs record <id> --lang ko --theme dark --sheet "$TMPDIR/news"
   ```

   It needs `ffmpeg`, and downloads the pinned Chrome once.
5. Open the sheets (12 frames per video) and look at every one: the action really happened, nothing important is cut off, the English one has no Korean. Text the English sample data lacks is printed as `add it to words`.
6. Look at the window at `pnpm dev`, then `/?fixture&news`: light and dark, Korean and English, about 700px wide.
7. `node scripts/whatsnew.mjs check` and `pnpm test`.
8. Before every release, leave `/?fixture&news` open in the user's browser, give them the address, and wait until they have seen it.

## A scene

```js
search: async (s) => {
  await s.open({ name: "main" });
  await s.wait(0.6);
  await s.camera({ x: 0, y: 0, w: 640, h: 400 }, { pad: 0 });
  await s.click('[data-shortcut="activity"]');
  await s.wait(1.6);
  await s.camera("all");
  await s.wait(1.5);
},
```

| Call | What it does |
|---|---|
| `open(view)` | Goes to a view (`src/state/ui.ts`) before filming starts |
| `wait(seconds)` | Holds. The first call that moves or waits starts the film |
| `camera(target, { pad, seconds })` | Zooms to an element, a box or `"all"`. Before the film starts it only sets the first frame |
| `move`, `click`, `scroll(target, dy)` | The mouse, on an element |
| `drag(target, onto, { dy })` | Drags one element onto another, `dy` px off its middle |
| `run(js)` | Any code in the page, with `window.__ui` |
| `s.lang` | `ko` or `en` |

A target is a CSS selector, or `{ text, in }` with the Korean sample text: the English film finds its translation by itself.

- 6 to 10 seconds, one idea, one or two actions. It loops, so end on a still second.
- Zoom in on what is pressed: the window is about 720px wide, and the whole app is hard to read in it.
- The screen is 1120 by 700, and the film is 1440 by 900 at 60 frames a second. Time is simulated, so a slow computer makes the same film.
- GIFs, the pet too, follow the film's clock, so they move at their real speed.
- A feature the sample data does not show needs data in `src/state/fixture.ts`. Never film a real account.
