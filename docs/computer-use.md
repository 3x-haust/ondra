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

### On the user's screen

Off at first. With **Settings → Labs → Give your pet work by voice** on, `start` and `run` on a Mac open the app on the user's screen; otherwise it stays in the background. Each job has its own cursor in its own color (eight, lowest free first) with the job's `title`, and a bubble with the latest `say`. The app's window comes forward once at the start; after that the job works there without taking the pointer or the front app. `src-tauri/src/pet.rs` hands out the colors and keeps two jobs out of one app: the second gets `APP_BUSY`. An app the job itself opened moves aside when it would cover another job's window. `show: false`, `liveOnly`, evaluations and Windows stay in the background.

`mark` draws over the app to explain something: `point`, `circle`, `box`, `underline`, `highlight`, `arrow` or `note`, each with an optional card of text. Drawings made by ref follow the element and the window. They leave when the time is up (20 s by default, 60 at most), when the window closes or changes size, or, for drawings by pixel, at the next action. They take no clicks and are not in the images `look` returns.

### The desktop pet's hands

One job at a time is the pet's: it carries the cursor instead of a name tag. The window comes forward once the keyboard
has been idle for 1.5 s; after 4 s of typing it stays behind instead. The app stays open
after `stop`. The helper reports each cursor spot as a `hand` event (coordinates and the
kind of step, never text) and the pet follows it. One job holds the pet at a time, until
it stops or is quiet for two minutes; other jobs
use their own cursors. `live` works in the shown app too, as long as
its window is whole on one of the user's screens: the same checks run right before each
press, and it waits while the user is active in that app. While the user is moving the pointer or
typing in the shown app, a step waits up to 5 s before it gives up with `USER_ACTIVE`.

### Talking to the pet

Turn on **Settings → Labs → Give your pet work by voice**, with **Listen through the microphone** left on (off at first, Mac only). The microphone stays on while the setting is on. Say the first pet's name ("온디야") and it answers, or put the request in the same breath ("온디야, 계산기 열어 줘"). After that it needs no name until 20 quiet seconds pass. A bubble with a dot is up for as long as it takes what you say as talk.

Before the name, speech is recognized on the Mac, compared with the name and thrown away. Nothing is stored or sent. Pressing the pet does the same as its name, and pressing it again ends the talk. **Turn the microphone off** in the pet's right-click menu closes the microphone until you press the pet or reopen the app. If the microphone fails, it tries again by itself.

The pet uses the same speech recognition, call model and speech synthesis as [calls](calls.md), with the Mac's own microphone and speakers. macOS voice processing (echo cancellation) turns other apps' sound down while it is on, so it is used only on speakers and only while the pet is in a talk. While it waits for its name, and always on headphones, the microphone is read as it is and only sound well above the room's noise counts as speech. Sound stays on the Mac. The recognized words, recent talk and the name of the front app go to the selected call model, and so does anything said nearby that the recognizer turns into words.

Computer work runs beside the conversation. The pet keeps listening and answering while it works, a correction goes into the job that is running, and "stop" ends it. Asking it to be quiet only ends the speech. It says each step in a few words as it does it, skipping lines it has already moved past, and then speaks the result. Coding, long research and documents go to the main chat, and its answer is read aloud.

Pressing the pet replaces the approval that a call needs for each spoken command. Sending, paying, passwords and system dialogs still wait for a press on the card above the pet. A spoken yes does not count there. Deleting has no such card unless the app itself asks. The pet is told to name what it will delete and wait for an answer.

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
Before a coordinate click or scroll, the helper checks the window, its
geometry and the pixels at the point against the last actionable capture.
A drag checks both ends in a single fresh image. The helper compares the
24-pixel tile containing each point and its neighbors. A mismatch expires
the coordinates with `NEEDS_LOOK`. The check stays on the Mac. It retains
tile hashes for the current observation and sends no additional images to
the model. An unchanged patch cannot prove that an action is still appropriate.
Reassess the task after a navigation or user intervention.

The optional pointer overlay animates independently of input. Its travel
time grows logarithmically with distance, up to 210 ms. An ease-out curve
covers seven eighths of the distance in the first half of the animation.
The overlay leaves the physical pointer in place.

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

On macOS 14+ with Accessibility and Screen Recording, `start` prefers an
existing unmirrored Ondra display for eligible closed apps. The app retains
its usual access to local files. A single exact button click can use the live
checks without a separate rule. Standard background control remains available
for existing windows, incompatible displays and ordinary actions. Set
`liveOnly:false` to start in standard mode. Windows retains its own driver and
approval flow. Neither ordinary path needs a local vision model.

To supply a rule at launch, include it in `start`.

```json
{"action":"start","app":"Example","live":{"buttons":["Red","Blue"],"goal":"Which tab is highlighted?","limit":2}}
```

A `mode:"standard"` report with `actions:[]` means no live input was sent.
Use the observed screen to decide the next step. When the private display
is mandatory, add `liveOnly:true` to `start`, with or without a rule. This
requires a closed app and a verified private window. A strict session
permits only `live`, `observe`, `look` and `stop`. See the
[computer-use skill](../skills/computer-use/SKILL.md#fast-decisions-on-the-private-mac-display).

| Rule in `live` | Selection method | Component needed |
| --- | --- | --- |
| `buttons` | Exactly one enabled button or radio button with AXPress matches | Mac helper |
| `cues` | One exact line per choice in order, accessible static text or English or Korean OCR | Mac helper and Apple Vision |
| `meter` with `region` | One number with optional exact unit suffix. For cuts `[30,71]` intervals are below 30, 30 to below 71, and 71 or higher | Apple Vision |
| `row` with `region` and `buttons` | Match a single highlighted row or one row with the required status. All listed row names must be legible and distinct | Apple Vision |
| `motion` with `arrows:true` and `region` | Follow or oppose the dominant translation between adjacent changed frames | Pixel comparisons |
| `goal` with `buttons` or `arrows:true` | A connected model selects one available choice. For buttons, `compare:true` supplies two frames in time order | Active GPT or Claude image subscription |
| `numbered` with 2–24 numeric buttons | Verify the button positions and each status at two scales, then act on a unique match | Mac helper and Apple Vision |
| `tiles` with `arrows:true` and `region` | Read a square of powers of two and choose a direction for sliding and merging equal values | Mac system font comparison and deterministic move search |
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

#### Choosing a model

Capture, change detection and input checks run on the Mac. For a free-form
visual goal, the selected remote model must support image input and the
session needs an interactive approval channel. The first use asks about
sending the selected window or crop, the goal and allowed labels. A request
can include a preceding frame for comparisons. Each live call can ask for
up to three decisions. A prediction has a nine-second deadline within the
twelve-second decision loop. These requests use the connected subscription
or incur charges from the configured API provider.

If the service is unavailable before input, automatic mode can return a
standard observation without acting. An explicit `engine:"connected"` requires
the connected model. Use `engine:"codex"` only to request the separately
confirmed Codex CLI account. A cancellation, refusal or uncertain answer
stops selection. The app disables `warm` and `engine:"local"`. Installed
vision weights do not change the fallback.

#### Repeated actions

For numbered controls, provide the exact accessibility labels and the
visible status words. For example, `{"buttons":["12","5","8"],"numbered":{"match":"Next","others":["Skip"]},"limit":3}`
can select the button marked “5 Next 2”. Include all buttons in the crop.
The trailing counter is irrelevant. Each label has to map to one enabled
control and the readings must agree at two scales. A click rechecks that
the control is in the same place. For a separately labeled percentage or
other number, prefer `meter` with explicit ascending cuts. A narrow set
of simple threshold goals can also compile into a meter rule.

For movement, include a single moving object in a tight region. The
direction rule compares consecutive images, checks the dominant displacement
and verifies how much of the changed area that displacement explains. A
diagonal, a jump in frame numbers or insufficient contrast can prevent input.

For `tiles:4`, include the entire four-by-four grid in a square region.
Supported sizes range from three to six cells per side. Cells need a solid
background and centered, legible powers of two. The helper compares digit
outlines against system fonts, and the planner simulates valid moves. The
next board must match the predicted result with one new 2 or 4. A different
font, animation, score overlay or low contrast can interrupt the sequence.
These rules require no model install, Python runtime or network.

#### Capture and decision timing

ScreenCaptureKit keeps receiving the one selected window while inference
runs. Cursor, microphone and system audio capture are disabled. The stream
requests a maximum of 60 frames per second for live windows up to 2.1 million
pixels and 30 otherwise. Actual throughput depends on the OS, load and
window changes. Invalid frames invalidate the last image. A monotonic time
fence prevents late frames from crossing an input. Duplicate pixels inside
the decision area retain their original change time. The reader can wait for
a frame change instead of repeatedly requesting an image.

The stream keeps the newest complete buffer. For a connected image goal
the helper waits briefly for drawing to settle, captures the selected
window or region and arms a one-shot change notification. The notification
carries a request ID and no pixels. A change during inference prompts a
fresh capture. The client aborts obsolete work and ignores late answers.
Cancelled requests still count toward the three-request limit and may
consume quota. A steady stream of changes can exhaust the time budget.

A stream can shift colors slightly even when the content is still. For a
single-image goal, a pending decision can continue only if the same window
produces a byte-identical PNG and the allowed controls are unchanged.
Dispatch always uses the newest ticket. Frame comparisons require the
original sequence. A plain button can use a single checked accessibility snapshot
without starting a video stream. For exact cues, the helper first checks
unique static text. A weak English OCR result needs supporting reads of the
same text on the same buffer. Status tables and numeric ranges apply
stricter checks. All readers may abstain.

OCR preparation uses a synthetic image while the first frame arrives.
During repeated visual actions, the next read can run while the app handles
the current input. A different frame, rule or control layout invalidates
that read. For numbered controls the helper hashes each region and the
remaining background. It can recheck changed controls at two scales when
the layout and surrounding pixels match. Ambiguous crops fall back to the
full region. Reading ahead never issues input.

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
in milliseconds. For streamed frames, `dispatchMs` starts when changed
pixels appear. For a standalone button it starts at the accessibility
inspection. Both end at the last native check before input, excluding app work
after delivery. A stream redraw may restart this local clock even when
the independently captured PNG is identical. Use `elapsedMs` for the
whole loop. `inferenceMs` lists completed model requests, including
answers that later failed a check. `cancelled` counts interrupted predictions
and `reconfirmed` counts decisions retained after an identical recapture.
`readAhead` counts prepared readings used by a later step.
The live loop does not save a frame history. A separate `look` or
`snapshot:true` follows the regular image and artifact rules.

#### Voice and video calls

Open Settings → Agent → Voice and video calls. The Mac voice component
provides local speech recognition and playback. Dialogue and images use
the selected remote model when it supports those inputs. [Call setup](calls.md)
covers native messenger calls, camera orientation and the computer approval
prompt. Voice commands get only the computer tool. Saved workflows, secret
filling and the separate CLI login are unavailable.

#### Reproducible evaluation

On macOS 14 or later, use Node 24, Xcode command line tools and Python
with Pillow. These synthetic tests run without capturing a real window,
sending inputs or using a model account.

```sh
python3 evals/computer/vision.py --native-grid
python3 evals/computer/vision.py --native-rules --seed 741365 --rounds 4 --tracking 4 --tool
```

The first command checks 24 positions with eight counters each, then
reports reading latency. The second checks moving shapes at 30 and 60 Hz,
abstention on diagonals, and grids with different sizes, fonts and colors.
It verifies decoded cells against the fixture and stops after an unexpected
transition. The separate development evaluator still permits explicit
comparisons with historical models. It has no effect on runtime selection.

![Replay of a numbered menu test with the selected button and timing](assets/mac-live.gif)

On a Mac with Screen Recording access, `python3 evals/computer/frames.py`
measures the ordinary stream using an offscreen test window. Add `--live`
to request the live rate and compare successive frames. The test reports
the incoming rate and how often a 60 Hz reader observed a new buffer.
Age runs from the sample's display timestamp to that read. It excludes
inference and input latency.

The live fixture in `evals/computer/live.swift` requires an existing Ondra
virtual display. The runner `live.cjs` expects a disposable test directory
containing the helper as `cu-decide`, compiled CommonJS host modules in
`react/`, and the fixture executable in `OndraLiveFixture.app/Contents/MacOS/Fixture`.
Its default mode measures cue onset to button callback. `--ocr` tests visual
text matching. `--changing` simulates a one-second provider and two content
changes. `--coordinates` checks rejection of stale pixels and reuse after
a fresh look. `--before-prepare` and `--before-press` change the cue on either
side of preparation. `--expired` holds the input until its ticket expires.
These checks run offline. `--model` uses subscription quota and changes the target
during a live turn. The fixture launches a test window and exercises input.
