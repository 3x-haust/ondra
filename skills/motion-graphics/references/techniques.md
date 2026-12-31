# Techniques by name

What each motion term means, when it earns its place, starting numbers and
the helper in `scripts/film.html` or `scripts/sounds.py` that does it. Two uses:

- **The user names one** ("스태거로", "이징 쫀득하게", "매치컷으로"): find it here
  and do exactly that, visibly.
- **The user names none** ("예쁘게 해줘", "밋밋해"): choose for them. The base
  layer goes into every film; from the rest pick two to four, each tied to a
  shot in the storyboard with a reason. A film that shows every technique is
  a demo reel of effects, not a film about the product.

**Base layer, always on:** easing on every move · overlap and stagger ·
light motion blur (`--shutter`) · no frozen frame longer than ~1 s.

## What people say, what to reach for

| they say | usually means | do |
|---|---|---|
| 밋밋해, 재미없어, 뻣뻣해 | linear or same-speed moves, everything arriving together | stronger ease-out on arrivals, stagger, anticipation on the hero move |
| 쫀득하게, 텐션 있게, 탱탱하게 | a fast start with a long settle, a little overshoot | `E.expo` for text and panels, `springAt` ζ 0.7 for small objects, squash on landing |
| 고급스럽게, 묵직하게 | few moves, long tails, no overshoot | `E.expo` over 0.8–1.2 s, slow drift, vignette, fewer cuts |
| 귀엽게 | squash, overshoot, bounce | `springAt` ζ 0.5–0.6, `squash`, `E.bounce` once |
| 입체감 있게 | depth | parallax, one light direction, contact shadow |
| 집중되게, 강조해줘 | the eye has no target | punch-in cut on the word, vignette, everything else stops |
| 속도감 있게 | contrast, not constant speed | match-cut run, shorter exits, a stop right after |
| 손맛 나게, 종이 느낌 | lower frame rate, texture | `onFrames(t, 10)`, paper cut-outs with a hard shadow |

## 1. Speed: how something moves

**Keyframe (키프레임)** — a value pinned to a time; position, scale,
rotation, opacity, blur, color all take them. Pin the readable poses first
(they are the stills board), then fill in between. `tw(t, a, b, from, to, ease)`
is one pair.

**Easing (이징)** — the speed between two keyframes. It decides more of the
feel than distance or duration do.

| curve | what it does | use for | helper |
|---|---|---|---|
| ease out | fast start, slow end | anything arriving; the default for entrances | `E.out`, `E.expo` (longer tail) |
| ease in | slow start, fast end | anything leaving; falling | `E.in` |
| ease in-out | slow, fast middle, slow | an object already on screen going from A to B, camera moves | `E.cubic`, `E.sine` |
| linear | constant | only continuous travel with no start or end in view: a drift of 4 s or more, a ticker, a spin; and opacity, color | `E.lin` |

Linear position or scale on a short move is the most common tell of
generated motion, because it is the choice that never looks broken. Search
the finished source for `E.lin` and a `tw` with no intent behind its curve.

**Spring (스프링)** — passes the target slightly and comes back. Small objects,
chips, buttons, the mark. `springAt(t - start, {k: 320, c: 26})`; damping
ratio ζ = c / (2·√k): 1 = no overshoot, 0.7 = crisp, 0.5 = playful. Never on
opacity or color, and not on text people are about to read.

**Bounce (바운스)** — hits a floor and each rebound is lower (about 1/4 of the
height, half the time). Only for something with weight falling onto something:
`E.bounce`, with a squash on each contact. Once a film.

**Speed ramp (스피드 램프)** — time itself slows, then snaps back. It tells the
viewer "look, this matters", so if nothing worth it is there they leave. At
most one, on the payoff. Drive the whole shot from ramped time:
`const u = ramp(t, [[0, 1], [.8, 1], [1, .15], [1.9, .15], [2.1, 1.4]])`.
Slow part 0.15–0.25×, 0.6–1.2 s, ramps 0.15–0.3 s. Low-pass the music while slow.

## 2. Life: the 12 principles on UI and type

They were written for drawn characters and hold for a card or a word.
Marked ● = worth checking on every hero move.

| principle | on UI, type and objects | numbers |
|---|---|---|
| ● anticipation | a small move the other way before the big one | 4–8% of the travel, 80–150 ms; `E.anticip` |
| ● slow in, slow out | easing, above | |
| ● follow-through, overlap | parts don't stop together: the card lands, then its icon, then its label | each part 40–100 ms later |
| ● timing | weight: heavy = longer and no overshoot, light = short and springy | light 0.25–0.4 s, heavy 0.7–1.1 s |
| ● staging | one thing to look at; the rest dims, shrinks or holds | |
| squash and stretch | stretch along the travel, squash on contact, volume kept (`sx = 1/sy`) | UI 3–6%, marks and toys 10–25%; `squash(v)` |
| arcs | things travel on a curve, not a ruler line | bow 8–15% of the distance; `arc(k, from, to, bow)` |
| secondary action | a small move that supports the main one: the shadow spreads, neighbours shuffle over | 50–70% as far, never at the same time as reading |
| exaggeration | push the key pose past "correct" until it reads at phone size | |
| pose to pose | approve the poses, then animate between | |
| solid drawing | one light direction, volume and contact shadow through the whole film | shadow shrinks and darkens as the object nears the ground |
| appeal | a clear silhouette; the user's own mark and product, not an invented mascot | |

A hero move with all five ●: pull back 6% (0.1 s) → travel on ease-out →
land with 4% squash → contents follow 60 ms apart → the neighbour gives way.

## 3. Order: how many things appear

**Stagger, cascade (스태거, 캐스케이드)** — elements arrive one after another,
"타다다닥". `stagger(t, i, {at, gap, dur})` returns 0–1 for item `i`. Gap
40–80 ms for cards and rows, 60–120 ms for words, about 1 f for letters; the
whole run within ~0.5 s. Add blur 8 → 0 px with the opacity for a softer
entrance. It has become the look of every generated video, so give it a
reason: order it by meaning (cause before effect, nearest the click first),
let gaps shrink along the run, or make one item break the pattern.

**Typewriter (타자기 효과)** — `keyTimes` + `typed`; rhythm in `craft.md`
"Typing". For things a person or an AI really types: prompts, replies, code.

## 4. Camera and depth

**Slow drift (슬로 드리프트)** — keeps a held frame alive: scale or position
moves 3–8% in one direction over the whole hold, linear, already moving on
the shot's first frame. `drift(t, dur, .05)`. Not back and forth (that reads
as breathing), not started late, and not on small text being read.

**Ken Burns (켄 번스)** — a still photo carried by a pan or zoom for 3–6 s,
from a wide frame to the thing that matters (or back). Scale 1.0 → 1.12–1.25
with the end point on the subject; image at least 1.3× the frame so it stays
sharp. `E.sine`, or linear if cut on both sides. For photos, not UI.

**Parallax (패럴랙스)** — layers move at different speeds; near is fast, far
almost still. Three layers are enough: background 0.15–0.3×, middle 0.5×,
front 1.3–1.6× and slightly out of focus. One camera value drives them all:
`parallax(camX, depth)`. The front layer never covers what is being read.

**Punch-in cut (하드 컷)** — the framing changes in one frame, 1.0 → 1.25–1.6×
on the same subject, on the word or hit that says "look here". The subject's
focus point stays where it was. Put the time in `CUTS`. Two or three a film.

**Dolly zoom (돌리 줌)** — subject keeps its size while the background
stretches or closes in. Tension or a realisation, never decoration. Subject
and background on separate layers; the background's scale is
`dolly(k, {from: 1, to: 2.6, depth: 4})`, 1.2–2.5 s, `E.sine`. At most once.

**Match cut (매치 컷)** — different images share one shape at the same place
and size, so the cut feels continuous. As a single cut: line up the shape's
centre and size within ~1% of the frame. As a run: 6–20 images at 10–15 a
second (2–3 f each), the shape locked, everything around it changing, then a
dead stop on the product. Choose a shape the product owns (its mark, a
button, a cursor). Register it once, `matched(shape)` puts every image on it.
Put each switch in `CUTS` so motion blur doesn't mix two images; above 3
full-frame light/dark flips a second is a photosensitivity risk, so keep
grounds close in brightness or keep the change inside the shape.

## 5. Surface

**Motion blur (모션 블러)** — the smear of fast motion; without it fast moves
strobe and look computed. The renderer does it: don't add a CSS blur on top. **Little is enough.** Too
much reads as out of focus and tires the eyes, above all on the thing people
follow (mascot, cursor, words). Final films go out at `--fps 60 --shutter 0.5
--sub 6`; at 30 fps use `--shutter 0.3`. Pull single frames from the fastest
moves: the hero's shape and any word must still be recognisable in each. If
not, lower the shutter or lengthen the move. A big hard edge crossing fast can
show steps: soften that edge only. A move under 3 f at full-frame distance shows separate ghosts:
lengthen it or shorten the distance.

**Vignette (비네팅)** — edges fall off so the eye goes to the middle. The
cheapest way to hold attention on a photo or a dark scene: `.vig` with
opacity .25–.5. You should miss it when it's off, not see it when it's on. Not
on white UI scenes: it looks dirty.

**Stop motion, frame drop (스톱모션, 프레임 드랍)** — hold each pose for
several frames. `const u = onFrames(t, 10)` and draw the object from `u`:
10–12 a second reads as hand-made, 6–8 as paper, 2–4 as a slideshow. Suits
paper, collage, print and stickers; add a 0.5–1° seeded wobble per pose. Drop
the *object*, keep camera, cursor and text at full rate. `onFrames` holds
poses across sub-frames, so blur doesn't ghost two poses; a plain
`Math.floor(t * 10) / 10` does.

## 6. Sound that belongs to the picture

Which sounds, and how few: `sound.md`. These two are about how they sit.

**Mickey mousing (미키 마우징)** — sound follows the movement: it starts, hits
and stops with it, and heavier things sound heavier. Done on every movement it
is a cartoon, and it is what makes agent-made films sound alike. Pick the
three or four contacts that carry the story, follow those exactly, and leave
the rest to the picture. When the user asks for it by name, do it fully, with
real recordings and a different take each time (`hit()` cycles them).

**Ducking (더킹)** — the music gets out of the way of a voice or a key sound
and comes back. `m.duck([(start, end)], db=-9)`: down in 80–150 ms just
before, back up over 300–600 ms. -8 to -12 dB under voice, -4 to -6 under a
key sound. `m.quiet(a, b)` cuts it dead: only when the user asks for a stop.

## Before you call it done

- Every hero move: does it have the five ●? Which one is missing, and why?
- Hide the text: do speed and order alone say which thing matters?
- Does the moving thing stand out from its ground in brightness? A dark card
  on a dark ground hides the best move; check a still at 480 px wide.
- Name the techniques used and the shot each serves. One with no reason: cut it.
- Any stretch where nothing moves for over a second that isn't a chosen stop?
- Two entrances in a row with the same curve, direction and length: change one.
