# Sound

People now recognise a coding agent's soundtrack in two seconds. It is not
that it is badly mixed; it is always the *same* one. This file is about not
making it.

## The sound to avoid

| what gives it away | why it happens |
|---|---|
| soft sine or saw pads, plucked arpeggio in eighths, four kicks to a bar with the pads pumping, hats off the beat | instruments written in code; each film rebuilds the same ones |
| Am–F–C–G or a slow maj7 loop at 120 or 128 BPM | the first progression and tempo that come to mind |
| filtered-noise whoosh on every move, sine "pop" on every card, pops rising in pitch along a row | one sound per event, picked from the event's name |
| riser → boom → shimmer on the logo, with a last chord swelling | the trailer ending, on a film that is not a trailer |
| everything equally close, equally dry, equally loud, from first frame to last | nobody decided what stays silent |
| the same famous free whoosh, pop and click files as everyone else | the first search result for "whoosh" |

Real recordings fix the first row only. The others are decisions.

**Never synthesize music or effects in code**, not even as a layer or a
fallback. No effect fits: leave it out. No song
fits: say so and ask the user for a track.

## 1. One idea, before any search

Four lines in `SOUND.md`:

- **World**: two or three materials the film is made of, taken from the
  product's own life (a bakery app: paper bags, a till, an oven door; a tool
  that closes tabs: drawers, latches, a desk). Every effect comes from them.
- **Song**: the genre and the player that fit the product, and why.
- **Moment**: the bar the film turns on, where the song opens up.
- **Not here**: what every other film of this kind would do. Banned.

If `SOUND.md` would fit another product's film, it is not an idea yet.

## 2. Music: found, not made

**A film gets a song: a whole one, playing from the first frame to the last.**
Something people would leave on: a beat, a bass line, a tune. This is the
default, and it carries the film. Odd noises with gaps between them, old
records chopped into phrases, a band that stops and starts with the picture:
clever on paper, and the first thing people say is "that's not music". Only
make a film without a song when the user asks for one.

Settle it **before the storyboard**: cuts made to a real track feel edited.

1. **The user's own track** first: ask once, in the first round.
2. Otherwise a finished, produced track with a band or a producer's name on
   it. Pick by genre and player (funk guitar, disco bass, house piano, boom
   bap), of this decade unless the story is about another one, never by mood
   word: "upbeat corporate", "inspiring", "cinematic", "lofi chill" and "tech"
   return the pads everyone has. Not the genre of the last film.
3. Where from:
   - `sounds.py find --music "…"`: Wikimedia Commons, netlabels, Openverse.
     `--by` adds tracks that must be credited where the film is posted (tell
     the user the line). Not NC, SA or ND. Much of it is archive material: if
     nothing sounds like a finished song, don't settle.
   - A free music library (Mixkit, YouTube Audio Library, Pixabay Music): one
     track at a time from its own page, licence read first and told to the
     user (Mixkit: online ads and social yes, TV, radio and games no).
     Never script searches or bulk downloads there; their terms forbid it.
     Mixkit's licence opens from a button, not on the page text.
     Then `sounds.py add track.mp3 name --title "…" --by "…" --license free --page …`.
   - A famous artist marked "public domain" is a wrong upload: skip it.
   - Generated songs only when the user asks.
4. `sounds.py music <name>` on three or four: tempo, level per bar, where it
   opens up, its last strong hits. Choose the one whose shape is the film's:
   a few lighter bars, then the drums and bass come in where the product does.
5. **Line it up once.** Slide `src=` so the bar where it opens lands on the
   film's turn. New film: put the track's BPM and first beat into `TRACK`. A
   picture already cut to another tempo: `tempo=` within 3% is not noticed.
6. **One stretch.** At most one join, on a bar line at the same place in a
   4- or 8-bar phrase, to reach the track's real ending so its last hit is the
   logo. If the ending already fits, no join at all. No ending in reach: let
   it play on past the logo and fade 0.5 s.
7. The song may dip 3–4 dB (`duck`) under one key moment. It does not stop.

## 3. Effects: the thing itself

Ask *what is it made of, how heavy, how fast, where is it*, and search for
that. Never search for the editing word.

| on screen | not | the kind of thing to look for |
|---|---|---|
| tab or window closes | pop, whoosh | desk drawer, matchbox, ring binder, folding ruler |
| a window falls away | whoosh + boom | a book dropped flat, a wooden tray set down |
| text typed | a tick per letter | one continuous recording of someone typing, cut to length, starting a little before |
| something splits in three | three rising pops | a cracker or thin wood snapping once, then the pieces settling |
| cards settle | three pops | playing cards dealt, tiles set on a table: uneven |
| a question to the user | two-note chime | nothing; the song dips a little |
| confirmed, done | success arpeggio | a stamp, a latch, a light switch |
| camera moves | whoosh | usually nothing |
| logo | riser, boom, shimmer | the film's own material one last time, heavier, dry; or nothing |

- **None is fine.** With a song under it a film needs no effects; music alone
  beats effects people notice. Add one only where a hand touches something and
  it is heard over the song: 0–4 in a 15 s film. A cut, a card, a camera move:
  the song already hits there.
- **One loud thing.** One main moment, two or three supporting ones, the rest
  well under.
- **Hands, not machines.** Repeats use different takes from the same
  recording (`hit()` does this), uneven timing (±15–40 ms off the grid when no
  picture contact demands the frame) and a drift in level, not a scale going up.
- **A place.** Close, middle and far exist: roll the top off and lower what is
  far away, and put everything in one real room (`space()` takes a recorded
  impulse response), or keep it all dry on purpose.
- Trim tight, but keep the natural tail of the one that matters.

**Ask for a recording when it would make the film.** Two minutes with a phone
("책상 서랍 닫기 세 번, 엔터 키 세게, 컵 내려놓기") gives sounds no other film has.
Offer it once with the exact list; don't wait for it. `sounds.py add take.m4a desk`
splits it into takes.

## 4. Commands

```sh
python3 $S/sounds.py pack                                                # once: 200 recorded objects, CC0, works offline after
python3 $S/sounds.py find "matchbox" "wooden drawer close" --max 20      # public domain and CC0
python3 $S/sounds.py find "brush drums" --music --by --min 30            # music, credited licences too
python3 $S/sounds.py get '<id>=drawer' '<id>=brushes'                       # into the library, measured
python3 $S/sounds.py add ~/desk.m4a desk                                 # the user's recording
python3 $S/sounds.py takes drawer --gap .05 --near -30                   # split a recording differently, see its takes
python3 $S/sounds.py cut typing 0.92 2.47 typed                          # part of a long recording, same source and credit
python3 $S/sounds.py music brushes                                       # tempo, bars, where it opens up
python3 src/sound.py                                                     # the mix below
python3 $S/sounds.py check out/film.cues.json                            # the habits above, as measurements
```

```python
import sys; sys.path.insert(0, SKILL_SCRIPTS)
from sounds import Mix
m = Mix(15.0)
m.music('funk', src=86.76, at=0, until=15.0, db=-6, fade_out=.5)
m.hit(5.41, 'latch', db=-4, why='sent', land='start', pan=.2)
m.write('out/film.wav', film='bakery-launch')
```

- `hit(t, …)` puts the loudest instant of the recording on `t`; `land='start'`
  for things that go on (typing, pouring), `'end'` for things that arrive.
  `take=` picks one, `dur`, `hp`, `lp`, `pitch` (semitones), `room` shape it.
- Match a note to the picture: `src = note - (moment - at) * tempo`. A second
  `music(…)` with the same `db` is for the one join: end the first where the
  second starts, 8 ms overlapped. `tone()` lays quiet room tone under a film
  the user wanted without music.
- Take `t` from the film's own timeline, not typed by hand twice.
- `write()` sets the level (−15 LUFS, peaks under −1.5 dBFS; `lufs=-16` when
  sharp contacts get squashed), writes
  `film.cues.json` and `film.credits.txt`, and remembers the recordings so the
  next film's `find` leaves them out.
- The library is `~/.cache/film-sounds` (`FILM_SOUNDS` moves it). Offline and
  empty library: deliver the picture with what the user has, and say so.

## 5. Check

You cannot hear it. Never say it sounds good; say what was measured.

1. `sounds.py check` (the song unbroken, effects lost under it, habits) is clean, or each line left has a reason.
2. **Swap test**: put this soundtrack under another product's film in your
   head. If it fits, it is wallpaper: go back to the idea.
3. **Song test**: play only the music bed. It is one recognisable song that
   starts, builds and ends, with no hole or jump. If not, start over at §2.
4. Sync on the rendered MP4: the main cuts and the logo within one frame of a beat.
5. Give the user two or three timestamps worth listening to, and `film.credits.txt`.
