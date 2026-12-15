# Computer use

The `computer` tool operates one Mac app in the background on the user's own Mac,
without taking focus.

## How it works

A signed Swift helper, `ondra-cuhost` (`src-tauri/helpers/cuhost.swift`, built by
`src-tauri/helpers/build.sh`, bundled via `externalBin`), drives one target app
using only **public** APIs:

- **Observe** the target app's Accessibility tree as a compact tree where every
  element has a stable `id`; later observations are a JSON **delta** since the
  last tree, or `unchanged`.
- **Act** with AX first — `AXUIElementPerformAction` and settable-attribute writes
  need no events at all; scrolling sets the scroll area's AX scroll bar — falling
  back to **pid-targeted** `CGEventPostToPid` for keys, text, coordinate clicks and
  drags. Mouse events are built with the public `NSEvent` mouse-event initializer
  so they carry the target window. Never the global session.
- **Capture** the target app's own key window with ScreenCaptureKit
  (`SCStream` or `SCScreenshotManager`), only when the model asks (`look` or `snapshot: true` on `start` or `act`). Never the whole
  screen.
- **Launch** without activation (`NSWorkspace.OpenConfiguration.activates = false`),
  so the user's frontmost app stays in front.
- **Off-screen display**: an app the job opens runs on a `CGVirtualDisplay` above and
  right of the real screens, touching them only at a corner (`Backdrop`). The app holds one for as long as it runs
  (`ondra-cuhost --hold-display`, started at launch, gone with the app) and every job's
  helper shares it: attaching or dropping any display makes macOS leave and re-enter
  Stage Manager, and a window of the user's it remembers elsewhere jumps there and back
  (it shrinks for a moment). Nothing done to the window beforehand stops that, so no
  job attaches or drops one. A window's top never goes above its screen's menu bar, so
  no window reaches the display there (off the bottom-right corner, a window dragged
  into the corner landed on it, out of sight). macOS always places a display touching
  another, so the pointer could cross at that corner: the holder's HID event tap moves
  such an event back onto the user's screen before any app gets it, and the pointer
  with it. A window moved onto the display another way (a window-manager tool) is put
  back when a drag ends and each second. The process is
  spawned suspended, assigned to that display's desktop (`SLSProcessAssignToSpace`),
  then resumed, so its first window opens off-screen — no flash, no Dock tile
  (it runs from an `LSBackgroundOnly` copy), no focus taken. Capture and pointer/key
  events address the window by id wherever it sits, so nothing is ever shown on the
  user's screen. On `stop` the copy is quit and cleaned up (`lsregister -u`, delete):
  a quit Apple event and SIGTERM, then SIGKILL after 1.2 s (a harness app may ignore
  both), all copies at once. A copy stays tracked until it is really gone, so a helper
  told to exit mid-release (SIGTERM/SIGHUP/SIGINT or stdin closed) still ends it before
  its display goes. A copy whose helper died anyway (crash, SIGKILL) is
  reparented to launchd; the next helper ends every such orphan at start and before
  each launch — matched by the exec path inside the copies folder and parent launchd,
  never by name, so another live helper's copy and the user's real apps are safe.
  Left alone, an orphan's windows land on the user's screen once its display goes,
  and under Stage Manager that switches the user's stage.
- **Panels stay off-screen**: a window the copy places itself — a floating NSPanel
  ordered with `orderFrontRegardless` on the main display or at the pointer, a
  tooltip — would sit above the user's windows, where no raise of theirs covers it.
  The guard moves every frame the app sets / window it orders in onto the off-screen
  display (`ONDRA_CU_BACKDROP`), before it shows; for an app without the guard the
  helper checks every 250 ms and after each action and moves any stray window over
  by AX. Menu bar items are left alone.
- **Stage Manager**: the user's stage switches when a window lands on their display
  (the orphans above, a stray panel) or an app comes to the front. Both are kept from
  happening; if the app the job started still comes to the front during a launch or
  an action without the user's own input, the user's app (and with it their stage) is
  brought back (`selfActivated`/`stageRestored`). A front change to any other app is
  left alone: it can't be told from the user's or another program's doing. The
  launch's hold on the user's window frame never resizes a window Stage Manager has
  put in the strip.
- **Keychain-safe copy**: the background copy is shaped per app kind so the app's
  login keychain keeps working (a modified `Info.plist` in place during a keychain
  read is rejected by securityd). `native` — `Info.plist` is a copy, everything else
  a symlink to the real app. `chromium` — an APFS clone with the real executable
  hard-linked and the real `Info.plist` swapped back the instant the app checks in
  (`_LSCopyApplicationInformationItem(ApplicationType)`). `sandboxed` — the real
  plist until the sandbox is on (`sandbox_check`), then the background plist, then
  the real one back at check-in. The `start` result's `mode` reports which kind,
  `+guard` when `ondra-bgguard.dylib` is injected to keep a self-activating app
  background. Safari web apps, Catalyst, iOS-on-Mac, App Store and system apps can't
  be copied this way (a changed web app or Web App bundle is refused as damaged) and
  run as the real app: launched hidden, its process caught the moment it exists
  (past launchd and xpcproxy; a web app by its `--bundlepath`) and assigned to the
  off-screen display's space before its first window, then shown there once every
  window has moved over (`mode: offscreen`). Its Dock tile shows it running; nothing
  else does. If it can't be placed, it stays hidden (`mode: hidden`) and a capture or
  events unhide it behind the user's windows for the moment they need. Without the
  app's display (a helper run on its own), each helper holds its own display in a
  numbered slot with a fixed serial, so jobs running at once don't collide, and macOS remembers where each slot goes: from the second time on it
  comes up straight in its corner. A display macOS hasn't seen first lands beside the
  main one, and a Dock on that side jumps onto it for a moment.
  On release (or when the helper exits) a real app the job opened is quit, so its Dock
  tile stops showing it running; one the user has brought to the front is left alone,
  and one that won't quit (a question about unsaved work) is hidden. An app the user already had open is used as-is, never
  copied. A window the user's own app left on the off-screen display is moved back.

The background contract is **verified, not masked**: the helper records the
frontmost app, key window and mouse position before and after every action and
returns whether they changed; the tool refuses to continue if they did, rather
than forging focus events to hide the change (see `computer-use-host.md`). It
never activates an app or posts global events, and warps the cursor only to keep it
off the off-screen display. `act` re-observes
in the **same call**. Each step first prepares its target; a sensitive step also
waits for an in-app confirmation before the helper executes the held action. The
TypeScript side is `extensions/lib/computer-host.ts`; the tool is available when
`ONDRA_COMPUTER_HOST=1`, which the app sets whenever the helper is bundled.
`ONDRA_COMPUTER_EVALUATION_MODE=forced-full` makes every observation and image
full, for evaluations.

Any model works: text-only models use the AX tree; vision models can also request
window crops with `look`.

### Permissions

The **host app** (Ondra) needs, in System Settings → Privacy & Security:
- **Accessibility** — to read the tree and perform actions.
- **Screen Recording** — for window capture with `look` or `snapshot: true`.
Grant them to Ondra; the helper inherits them. The tool reports a missing
permission rather than failing silently.

### Secure input and approval

`fill-secret {ref, secret}` takes a password-field ref and a saved secret **name**
from Settings, not its value. The helper resolves `ONDRA_SECRET_NAMES` and reads
the value from its environment only for the AX replacement. A fresh in-app
confirmation names the app, window, control and action. Full tool permissions do
not bypass it. Secure AX writes have no keyboard or clipboard fallback: when
macOS refuses one, the user must enter the password. A successful replacement
means delivery, not successful authentication.

The helper requires confirmation on native sheets, dialogs, modal windows,
windows with secure fields, and non-regular background agents. This applies to
ordinary app sessions and each batch step too. Secure targets accept only
ref-based accessibility actions and value writes; revealed password fields still
refuse ordinary value writes. Keys, menus, coordinates and pointer fallback are
refused on secure targets. Ordinary dialogs permit confirmed typing/keys only
when the focused control belongs to the confirmed dialog. Custom UI without
accessible secure-field or native dialog semantics is not a supported approval
surface. The running host app cannot be targeted to answer its own cards.

### Apps it won't drive, and app notes

`start` (and `run`) refuse terminals and script runners, System Settings,
Activity Monitor, Keychain Access and password managers, uninstallers and Ondra
itself (`extensions/lib/computer-apps.ts`), by the name given and again by the
bundle the name opened ("터미널" is Terminal), with what to do instead. The first
`start` of KakaoTalk, another chat app, a spreadsheet, GnuCash or Finder in a job
adds one line about that app (`About this app:`): what trips agents up there.

### Sending and paying

A step that sends something to other people or spends money waits for the user's
yes on a card titled "보내거나 결제할까요?", unless the job has full access (the
user granted it for the job). The tool checks this itself (`extensions/lib/computer-final.ts`),
so the model can't skip it:

- a press on a control whose own name is a send or pay command (Send, Pay, Buy,
  Place Order, 전송, 보내기, 결제하기, 송금…), by ref, `find`, its accessibility
  action, a key on the focused control or a menu command. Only short labels that
  are the command count: "Send Backward", "Send File…" (more input follows),
  "Purchase History" or a chat row named "결제" do not;
- in a chat app (KakaoTalk, Messages, Slack, Discord…): Return in the message box
  when it holds text (typed by the job, or the user's own unsent draft), a line
  break typed into the box, or a click by position while the box holds unsent text.

The card names the app, the window (in a chat app, the chat) and the words that
would go. A no, or no card to show, sends nothing.

To reach an approval owned by another app without closing the requesting app:

1. `targets {app}` lists windows/sheets of one exactly named running app (bundle
   ID, display name or existing app path). It never launches that app.
2. `target {ref}` selects an opaque ref from that listing. A ref belongs to that
   listing only, and expires on the next listing or selection. Observation and
   actions share the selected AX window/sheet root.
3. `resume` returns to the original app. Only the final `stop` releases it.

Before confirmation the helper holds one action and its actual AX window and
control references. Execution consumes that request once and checks identity
and the observed contents again. Refusal, cancellation, missing UI or a changed
target sends no input. Job and captain confirmations use the existing cards;
agent cards remain in the agent area and are not posted to Discord.

Secure values and selections are not read. Registered secrets, including short
ones, are removed from human-readable helper output before truncation. Secure
children are omitted. A reveal button can expose a password outside its field,
so after seeing a secure field, a selected approval target, a security process or
secret-bearing text the helper refuses all captures until it ends, including after
`resume`. Ordinary sheets alone do not disable future captures. Security checks
walk the unclipped AX tree; incomplete inspection refuses input and capture.
Capture must match the inspected window before and after; there is no largest-window
fallback. No sensitive PNG reaches artifacts or automatic
Discord image posting. Use redacted observations instead of restarting to
capture that screen.

### Measured (on the user's Mac, 2026‑11‑08, macOS 26 / arm64)

Measured with the helper driving apps the test launched (TextEdit, Calculator and
a tiny built AppKit app with a drag pad, two text fields and a 300-row table),
while the user's terminal stayed frontmost throughout. "Before" is the previous
helper on the same apps.

| App (window) | AX tree bytes before → after | observe median before → after | act median before → after |
|---|---:|---:|---:|
| Test app (300-row table) | 90.5 KB → 3.0 KB | 114 ms → 24 ms | — |
| Calculator | 7.1 KB → 3.4 KB | 9 ms → 9 ms | 91–98 ms → 53–56 ms (AXPress + re-observe) |
| TextEdit (new document) | 7.6 KB → 5.6 KB | 11 ms → — | — → 85 ms (type + re-observe) |

- **Drag** (test app, 10 drags, ~260 px): events posted in a median **142 ms**
  (12 eased steps), 177 ms with settling, 225 ms per tool round trip including the
  re-observed delta. The app saw the exact down/up points and never became active.
- **Where the bytes went**: offscreen table rows are left out and counted
  (`offscreen: 293`), and ids are 8-character hashes instead of path strings.
- **Background invariant**: 20 actions across the three apps, frontmost app, front
  window id and mouse position identical before and after every one, and at the
  start and end of the run. (The previous check compared window titles and
  flagged a terminal's animated title as a focus change.)
- **Window-only `look`**: the AX key window, never the whole screen.

### Mac action latency

`snapshot: true` on `start` or `act` returns the target window with the tool
result. One batch produces at most one image. Unchanged frames use the same
deduplication as `look`. A refused capture preserves the action outcome.
Window identity and geometry are checked again before pixel input.

On macOS 14+, an image-capable model's visual `act` can start a silent
ScreenCaptureKit stream for one ordinary, unhidden window during preparation.
Consecutive steps can share this stream for up to three seconds. It requests
30 fps and holds only the latest complete buffer. At the final observation,
the frame must postdate settling, be at most 80 ms old and still match the
inspected window. A successful stream result includes `liveFrames`, the count
of complete frames received. Only the final PNG enters normal screenshot
handling. No recording is saved. Window changes, a slow start, static content
or an unavailable stream can fall back to an inspected one-shot capture.
In snapshot mode the model receives one image at the decision boundary.

On Apple silicon with Screen Recording permission, run
`python3 evals/computer/frames.py` to measure three 2.5-second samples of
the production stream using the test process's own 640×360 window. A transparent
edge intersects a screen so macOS renders the offscreen animated tile. The
test checks pixel changes, stale-frame rejection, geometry, encoding and stop.
It measures local capture only.

The virtual cursor animates independently. For short actions the helper checks
for a stable change to the control or an accessibility update. Window and
layout transitions, Return, menu commands and missing feedback keep the
conservative settling path. Polling for a missing named control starts at
120 ms and backs off to 500 ms while listening for notifications.

Run `python3 evals/computer/reaction.py /path/to/baseline /path/to/candidate --count 60`
on a Mac with Accessibility permission. The harness creates its own invisible
AppKit window with 24 buttons. The next label moves after every correct hit.
The harness uses the returned accessibility tree to find the next target and
automatically accepts only the fixture's expected action. It discards three
warm-ups, checks the action counter and the final tree, and reports local
round-trip time. Its stage medians are preparation, execution including
settling, and settling alone. The test excludes model inference, screen
capture, transport to a model and human confirmation time.

### Limits in background mode

- **Stage Manager**: a background window parked in the strip is captured as a small
  skewed thumbnail. `look` marks it `staged` and not actionable; use element refs.
- **Views that poll the real mouse button** ignore background drags: TextEdit's
  text selection did not change (`effect: no_change`), while a double-click still
  selected a word. Prefer `set-value` or keys there.
- Scroll wheel events are not used (a background app drops them, even addressed to
  its window). A scroll bar or page action counts only if it moved something: a web
  page's own bar can be set while the list inside it (a chat thread) stays put. Then,
  or with no bar at all, the area is scrolled by revealing the nearest element past
  its visible edge (`AXScrollToVisible`, `scrolledBy: reveal`); only when nothing
  moves does it report `SCROLL_UNAVAILABLE`.
- Apps are found by file, bundle or display name, in the user's languages too
  ("카카오톡"), including `~/Applications` (where Safari and Chrome put web apps).
- **Apps that need their window drawn**: a hidden app is shown for a moment for each
  capture and each pointer or key event. An app whose AX tree empties while hidden
  can only be driven with those (each shows it briefly).
- Ordinary app sessions use the AX key window. Explicit approval targeting uses
  an existing window/sheet; it does not unminimize, activate or reopen it.

### Mac live control

When the action rule is known, start the app and react with one tool call.
This selects the private display automatically, checks the rule before launch
and warms local vision during launch for visual goals.

```json
{"action":"start","app":"Example","live":{"buttons":["Red","Blue"],"goal":"Which tab is highlighted?","limit":2}}
```

Use `{"action":"start","app":"Example","liveOnly":true}` to inspect the
app first and provide the rule later. Both paths run on the user's Mac.
The private display separates windows while the app retains its usual
access to local files. The app must be closed and able to launch on the existing
unmirrored Ondra display. This requires macOS 14+, Accessibility and Screen
Recording. The helper checks display assignment before resuming a new
process. A failure stops the operation. Attaching to an existing app, general
input, targeting approval windows and moving a window to the foreground
are disabled in this session. Use `live`, `observe`, `look` and `stop`.
An ordinary session may also use live when its target is a verified private
window. Examples for each mode are in the [computer-use skill](../skills/computer-use/SKILL.md#fast-decisions-on-the-private-mac-display).

| Rule in `live` | Selection method | Component needed |
| --- | --- | --- |
| `buttons` | Exactly one enabled button or radio button with AXPress matches | Mac helper |
| `cues` | One exact line per choice in order, local English or Korean OCR | Apple Vision |
| `meter` with `region` | One number with optional exact unit suffix. For cuts `[30,71]` intervals are below 30, 30 to below 71, and 71 or higher | Apple Vision |
| `row` with `region` and `buttons` | Match a single highlighted row or one row with the required status. All listed row names must be legible and distinct | Apple Vision |
| `motion` with `arrows:true` and `region` | Follow or oppose the dominant translation between adjacent changed frames | Local Python + NumPy |
| `goal` with `buttons` or `arrows:true` | A small local vision model chooses one offered answer. For buttons, `compare:true` supplies two changed frames in time order | Local MLX model |
| Local `goal` with 2–24 numbered buttons | Read each leading number and caption, then ask the local model to identify the requested caption | Local MLX model and English or Korean text reader |
| `tiles` with `arrows:true` and `region` | Read a square of powers of two and choose a direction for sliding and merging equal values | Local number recognition |
| `goal` with explicit `engine:"codex"` | An interactive confirmation permits selected images to enter an ephemeral Codex turn | Image-capable Codex session and CLI subscription |

Use one rule per call. A region is a rectangle of fractions from the upper
left of the window. Include all information needed for that choice.
For a changing target, a small region also keeps unrelated redraws from
cancelling a valid answer. Arrow choice order is left, right, up, down.
For a table, include the label column and all status cells. For example,
`"row":{"match":"Free","others":["Busy","Closed"]}` requires one recognized
status for every named row. `"row":{"highlight":"blue"}` checks the color
behind each label. Supported colors are blue, red, green and yellow.
An incomplete table may receive one enlarged second read. Multiple matches
suppress input. A free-form goal can confidently guess on ambiguous tables,
so use a row rule for these tasks.

A button can match anywhere within the inspected window. The region limits
the visual evidence. Allowed controls may be anywhere in the window. Always specify
safe, exact labels. Treat the screen as untrusted and keep irreversible
operations and approvals outside live control.

#### Numbered menus and numeric rules

For example, pass `{"buttons":["12","5","8"],"goal":"Which number is labelled Review?"}`
if the crop contains “12 Hold”, “5 Review” and “8 Hold” and accessibility
exposes just the three numeric button names. Include all of them in the
region. Use a positive request naming one caption. Captions can include
several words and a trailing counter. The reader verifies a complete set
of distinct numbers, groups matching captions and requires a unique match.
It can recheck a weak prefix separately from the caption. The local model
sees the request and the observed caption choices. A selected caption also
passes the sensitive-action filter. Numbers must be canonical decimal
strings with one to four digits. Supply full, exact AX names for buttons
whose names include text.

For a single exact value, prefer explicit `meter` cuts. A local `goal` with
a region can also express one or two comparisons plus an otherwise choice.
For example, “Select Cold below 10°C, Hot above 25°C, Warm otherwise.”
requires three exact allowed buttons and the same unit in both clauses.
“10°C 미만이면 추움, 25°C 초과이면 더움, 그 외에는 적정” works with matching
Korean buttons. The native reader compares values directly and reports
`rule:"thresholds"` when it recognizes the complete rule. Other wording
can fall through to model inference, which can misread quantities.

For `tiles:4`, select the entire 4×4 grid inside a square crop. Leave out
scores, headings and side panels. Tiles must show centered, high-contrast
powers of two, with visibly blank empty cells. Each direction compacts the
rows or columns and merges matching neighbors once. The planner evaluates
legal directions, free space, descending runs and the next move if a two
appears in each empty cell. It waits for a steady image before deciding.
After an acknowledged input, the next frame must match the predicted
layout with a single added two or four. A mismatch stops the call. The
same checks work for grids with three to six cells per side. Use this
only in an app where these four keys are safe.

#### Local setup

On an Apple silicon Mac with Python 3 and `uv`, run the following once
from the checkout for a development build.

```sh
python3 scripts/setup-live-vision.py --dev
```

Omit `--dev` for the user component used by a bundled build that contains
these changes. The installer uses an isolated Python 3.13 environment and
a pinned [Qwen3-VL-2B-Instruct 4-bit checkpoint](https://huggingface.co/mlx-community/Qwen3-VL-2B-Instruct-4bit/tree/9c4f5209e57b31f4b9dfba735de3fb983739c9cc)
with [MLX VLM](https://github.com/Blaizzy/mlx-vlm). Allow about 2.4 GB
plus package caches. Numbered menus and tiles use the PP-OCRv5 mobile
[detector](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx),
[English](https://huggingface.co/PaddlePaddle/en_PP-OCRv5_mobile_rec_onnx) and
[Korean](https://huggingface.co/PaddlePaddle/korean_PP-OCRv5_mobile_rec_onnx)
recognizers through OpenCV. The reader files add about 25 MiB.

Use `--from-dir PATH` for the four model files and a `reading` subdirectory
containing `det.onnx`, `en.onnx`, `en.yml`, `korean.onnx` and `korean.yml`.
Use `--reading-from PATH` to supply that subdirectory separately.
The installer verifies SHA-256 and package versions before publishing a
component. Rerunning setup checks existing files and adds the reader to
compatible earlier installations. Without that reader, menus use visual
inference and tile mode is unavailable.

Development uses `src-tauri/target/live-vision-v1`. Bundled builds use
`~/Library/Application Support/dev.3xhaust.ondra/components/live-vision-v1`.
The model is optional. It never installs automatically. A missing or failed
local model stops a visual goal without falling back to a cloud account.
Add `warm:true` at start to overlap model loading with launch. Motion and tile requests can start a lighter worker without loading the language model.
A stopped session releases its worker. An idle worker exits after 60 seconds.

#### Capture and decision timing

ScreenCaptureKit keeps receiving the one selected window while inference
runs. Cursor, microphone and system audio capture are disabled. The stream
requests a maximum of 60 frames per second for live windows up to 2.1 million
pixels and 30 otherwise. Actual throughput depends on the OS, load and
window changes. Invalid frames invalidate the last image. A monotonic time
fence prevents late frames from crossing an input. Duplicate pixels inside
the decision area retain their original change time. The reader can wait for
a frame change instead of repeatedly requesting an image.

Only the newest complete buffer is kept in the stream. Local predictions
use a small PNG, with a prior reference image for comparison or motion.
The worker runs offline. Single views with at least eight choices use a
larger visual grid. Numbered menus and tiles use a crop up to 960 pixels
on the longer side. Identical text crops and digit masks can reuse a
reading within a call. The worker clears this cache at the end of the call.
The model has a stop option and a minimum token score of 0.92. An uncertain
change crop can trigger one comparison of the complete pair, requiring a
score of at least 0.98. Scores are uncalibrated and can be wrong. Use OCR and numeric cuts
for exact readings. A weak exact text match may trigger up to two enlarged reads
of the same line. Any disagreement stops selection. At least one read
must reach the original confidence threshold. Motion checks displacement, direction, peak strength
and the residual after translation. Ambiguous motion produces no input.

Allow for cold start before measuring interactive latency. Local inference
and OCR warm up separately with a 45-second startup timeout. If the native
reader fails to return a result, it can make one fresh request for the same
buffer within the original deadline. A negative match is a valid result.
The control loop runs for up to 12 seconds after preparation, with at most 32 local
predictions and 1–8 actions, default 1. Codex includes startup in the
12-second budget, checks available subscription quota and limits the call
to three turns and three actions. Its CLI login can differ from the app's.
Changed frames may enter the same active turn via `turn/steer`, up to four
times per call and at least 280 ms apart. The CLI receives selected images.
Network and server processing times affect the result.

Visual decisions must match the current revision. Each one-use ticket is
checked again during preparation and dispatch. Window identity, display,
sensitivity, exact control name, role, membership and enabled state are
rechecked. Live keys go to the app PID. No global mouse action or focus
restoration is used. A changed front window, lost isolation, cancellation
or a dialog can interrupt the operation. Inspect the returned screen before
continuing. A delivered input may already have changed the app.

A start with a live rule reports `launchMs` separately from the live loop.
The report includes actions and a stop reason, delivered sample revisions
(`frames`), the most recent native count (`receivedFrames`), elapsed time,
time to first frame, and optional preparation, model and dispatch durations
in milliseconds. Initial frame capture and local model loading may overlap.
A startup beyond 2.5 seconds releases the first stream before resampling.
`dispatchMs` runs from the first appearance of changed
pixels to the last native check before input. It excludes app processing
after delivery. `inferenceMs` can include predictions discarded as stale.
The live loop does not save a frame history. A separate `look` or
`snapshot:true` follows the regular image and artifact rules.

#### Reproducible evaluation

With the development component, Node 24 and Xcode command line tools,
the following creates synthetic windows in memory and calls the local
selector through a simulated helper. The synthetic images enter the same
Core Media buffer checks as the native stream. A negative test with no
matching cue ends the scene early instead of waiting out the full timeout.

```sh
src-tauri/target/live-vision-v1/venv/bin/python -I -B evals/computer/vision.py --seed 446017 --rounds 3 --tracking 4 --tool
```

The runner compiles selected production Swift functions without a screen
capture or input API. It varies layout, text and color, advances frames at
30 or 60 Hz, changes the target mid-decision and tests six successive choices
through the registered tool. It reports misses, wrong actions and timing
distributions. Use `--compare` to compare PNG and raw RGBX transfers on
the same cases. The numbers exclude real capture startup, accessibility
inspection and app input callbacks. The isolated simulation does not verify
the foreground state of a physical desktop.

Additional in-memory checks use the same runner and local model.

```sh
python=src-tauri/target/live-vision-v1/venv/bin/python
"$python" -I -B evals/computer/vision.py --fixed-grid --seed 743281 --tool
"$python" -I -B evals/computer/vision.py --numbered --seed 928031 --rounds 12 --tool
"$python" -I -B evals/computer/vision.py --tiles --seed 741365 --rounds 3 --tool
"$python" -I -B evals/computer/vision.py --long-tiles --seed 0 --tool
```

The fixed grid logs the image hashes for six views. The first is a warmup.
The randomized cases include shuffled IDs, dark and light layouts, absent
and ambiguous targets, incomplete grids and sensitive captions.
The numeric matrix fixture redraws its own cells in response to directions.
Its short test counts legal moves and checks that unexpected states stop
input. The longer test uses repeated calls capped at eight inputs each.
It reports the first move reaching 2048, if any, and stops at the end of
that block, on interruption, or after 192 blocks. Its seed drives the test
fixture. The worker receives only the crop, grid size and action choices.

![Replay of a numbered menu test with the selected button and timing](assets/mac-live.gif)

The live fixture in `evals/computer/live.swift` requires an existing Ondra
virtual display. The runner `live.cjs` expects a disposable test directory
containing the helper as `cu-decide`, compiled CommonJS host modules in
`react/`, and the fixture executable in `OndraLiveFixture.app/Contents/MacOS/Fixture`.
Its default mode measures cue onset to button callback. `--ocr` tests visual
text matching. `--model` uses subscription quota and changes the target
during a live turn. The fixture launches a test window and exercises input.
