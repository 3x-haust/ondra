---
name: whats-new
description: >
  Make the "새 소식" window that opens after an Ondra update: one short video,
  a title and one or two lines per new feature. Use before a feature release
  (x.y.0), or when asked for release videos, 새 소식 or 업데이트 영상.
---

# What's new

After an update Ondra opens one window with short videos of the new features.
Older releases never show. The videos ship inside the app, so they play offline.

| File | What it holds |
|---|---|
| `src/whatsnew/news.json` | The version and its cards: `id`, then `title` and `points` in `ko` and `en` |
| `src/whatsnew/media/<id>.<ko or en>.mp4` | One video per card and language |
| `scripts/whatsnew/scenes.mjs` | What happens in each video, and the English for the sample data |
| `scripts/whatsnew.mjs` | Films the real app with sample data and checks the result |

## When it shows

- `x.y.0`: needs its own news. `scripts/release.mjs` stops when `news.json` is about another version. `--no-news` skips that, only when the user says so.
- `x.y.1` and later: leave `news.json` alone. Someone who skipped `x.y.0` still gets its videos; everyone else gets that one version's text notes.

## Steps

1. Pick 1 to 4 features a person will notice from the commits since the last tag. No fixes, no internal work.
2. Replace `news.json`: the new version, and new cards. Delete the old videos and scenes.
3. Write the copy. The title says what the person can do now. The points say where to press and one more thing worth knowing. Follow `docs/DESIGN.md` section 10, and try every claim in the app first.
4. Write one scene per card, then film:

   ```sh
   node scripts/whatsnew.mjs record --sheet "$TMPDIR/news"
   node scripts/whatsnew.mjs record <id> --lang ko --sheet "$TMPDIR/news"
   ```

   It needs `ffmpeg`, and downloads the pinned Chrome once.
5. Open the sheets (12 frames per video) and look at every one: the action really happened, nothing important is cut off, the English one has no Korean. Text the English sample data lacks is printed as `add it to words`.
6. Look at the window at `pnpm dev`, then `/?fixture&news`: light and dark, Korean and English, about 700px wide.
7. `node scripts/whatsnew.mjs check` and `pnpm test`.
8. Show the user the videos before the release.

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
- A feature the sample data does not show needs data in `src/state/fixture.ts`. Never film a real account.
