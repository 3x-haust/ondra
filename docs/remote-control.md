# Connections: working on another computer

A connected computer's projects show in this app's sidebar. Jobs in those projects run on that computer, with its files, tools and accounts. You don't need a remote desktop session. A connection goes both ways: each of the two computers can use the other.

## Setting it up

1. On either computer, open Settings › 연결, press **기기 추가**, then **연결 링크 복사**. The link (`ondra://connect/<id>?code=…`) works once and expires after 10 minutes.
2. On the other computer, open Settings › 연결, press **기기 추가** and paste the link. The computer that made the link then asks **허용 / 거절**.
3. Once allowed, each computer's projects appear automatically in the other's sidebar, in a workspace tab of the same name. A project added there later shows up too, and one removed there disappears.

The two devices reconnect on their own, with no new link needed. Older versions connected one way only (and had a **다른 기기에서 이 기기 쓰기** switch); such a connection becomes two-way by itself once both computers run this version.

## The Mac bar

The foot of the sidebar shows this device and each connected one. Drag a device left or right to reorder the bar, or use **왼쪽으로 옮기기 / 오른쪽으로 옮기기** in its menu. The order is kept (`settings.macOrder`), and ⌃1…⌃9 follow it.

Each connected device's mark shows its link: a filled green dot when connected, an amber ring that pulses while it connects or waits to be allowed, a red ring when it isn't connected, and a grey ring after **연결 끊기** here (`linkTone` in `src/state/mirror.ts`). Hovering the mark says the same in words.

## Hiding or removing a project

A project of another device has the same menu as one here: rename, sort, settings and remove all act on that device. **목록에서 숨기기** only takes it off the list here: it and its jobs stay off when that device sends its projects again. Settings › 연결 lists the hidden ones under the Mac, each with **다시 보이기**. The hidden set is kept per Mac (`settings.hosts[].hidden`).

## Sharing a workspace

The share button at the top right of a workspace's main chat lists the computers allowed in here, each with a check: whether it has this workspace. **다른 컴퓨터 연결 링크 복사** there makes the same link as Settings › 연결. There is no server and no account: the other computer works live in the workspace on this one, so this one has to be on, and what is asked there runs on this computer's AI accounts.

A computer that just connected has every workspace. Unchecking one keeps it to the others (`shareSpace` in `src/engine/remote.ts`, stored in `settings.deviceSpaces`), and checking all of them again gives it everything, new workspaces included. The same list is in the device's ⋯ menu in Settings › 연결.

## Disconnecting and removing

Each device has the same two actions, in Settings › 연결 and in the Mac bar's menu. Both act on the connection both ways:

- **연결 끊기** is for now and asks nothing. This Mac stops connecting to that device until **다시 연결**, even across restarts (`hosts[].off`), and that device's live connection here ends; the projects stay in the list. The other Mac shows "그 기기에서 연결을 끊었어요" and doesn't dial again until its user presses 다시 연결 or the app starts again.
- **제거** is for good and asks first. Getting back needs a new link. That device's projects, its jobs shown here, a run location set to it (`settings.computers`) and a workspace tab only it had all go, and it can't come in anymore (`remote/devices.json`; with the helper not running the file is changed directly, `remote_forget`). That Mac is told to forget this one and removes it on its side too. When it can't be reached, the goodbye waits in `settings.leaving` (shown in Settings as "연결되면 그 기기에서도 이 기기를 제거해요") and is tried at each launch and again with backoff (30 s doubling to 30 min) for 30 days.
- The other side saying no also cleans up: removed there, a refused request or a link that expired takes that device out of the list here (both ways) with a note saying why. Only "connections are off there" (an older version) is retried.

Jobs that a removed Mac started keep running on the Mac doing the work. A note names how many, with **정리**: it lists them and offers to stop and archive them. The device's ⋯ menu offers the same while any are left.

## What a connected Mac may do

The Mac doing the work checks every call (`src/engine/remoteRules.ts`):

- A job call (tell, stop, merge, remove, …) goes ahead only on a job that device may reach: a job of a project it keeps, or one it started, and their subagents. Never a job shown here from a third Mac.
- Each Mac allowed in can be limited to some workspaces (its ⋯ menu in Settings › 연결; `settings.deviceSpaces`, missing = all). It is sent only those workspaces' projects, accounts, jobs, chats, results, routines and memory, and can only change things there. This keeps the other workspaces out of sight and out of reach of its buttons; it isn't a sandbox. A job, a terminal or main in a shared workspace runs as this computer's user, and can open what that user can.
- A message from that device is the user's own: it can't pass for one of this Mac's agents.

## Its screens and ports

- **Ports.** A `localhost` link in a job or workspace of another computer opens that computer's server: the address is carried over the connection to a port here, the same number when it is free and another one when not (`throughHost` in `src/engine/farPorts.ts`). ⌘/⌥-click on a file link shows the file on that computer.
- **The job's browser.** The browser tab of a job on another computer, its small picture and its canvas card show the live page of that computer. Clicks, scrolling, keys, pasting and **직접 하기** act there, and a login card opens that view (`src/engine/farBrowser.ts`, `src/ui/StreamView.tsx`).
- **Phones and simulators.** 디바이스 in another computer's workspace lists that computer's own: live screen, touch, keys, on and off, delete, and the workspace each belongs to. Screenshots and recordings are saved on that computer's Desktop (`src/engine/deviceOps.ts`).
- **Logging in.** When a login on the other computer waits for the browser to come back to `localhost:PORT`, `forwardForLogin(host, url)` holds that very port here until the login is over.

The host's app answers `app.` calls (`src/engine/farcalls/screens.ts`) and tells the helper which port to allow (`{"cmd":"allow","conn","port"}`), for that connection only. The other helper listens on 127.0.0.1 and ::1 (`forward`, `unforward`), and opens one more QUIC stream per TCP connection that starts with `{"t":"port","port":N}`; the host's helper answers `ok`, `denied` or `closed` and joins it to its own loopback port. Everything closes with the connection (`remote/host/src/ports.rs`). An older host doesn't know the call, and the link says that device needs an update.

## How it fits together

- **The network.** `remote/host` is the `ondra-remote` helper, written in Rust on iroh. Each Mac keeps a key in `<data dir>/remote/key` (0600); the public half is its address. Macs reach each other over QUIC. That is hole-punched UDP when possible, or a relay when not. Either way the traffic is end-to-end encrypted. Only Macs listed in `remote/devices.json` get in. One helper process plays both sides: it accepts other Macs and dials out to them. It runs while this Mac has a device in either list, or while 기기 추가 is open. The app drives it over stdin/stdout, and the Macs' own first lines are described at the top of `main.rs`.
- **Both ways.** A Mac dialing says `"both": true` in its hello. When the host answers ok, the dialing helper adds the host to its own `devices.json` before anything else, and the host, seeing `both`, adds the dialing Mac to its `settings.hosts` and dials back (`dialBack` in `hosts.ts`). So one link and one 허용 connect both ways, and a one-way connection from an older version becomes two-way at its next connect. The dial back may arrive before the dialing Mac has read the ok: an entry added that way (`back`) that hears "unknown" tries again while that Mac is still connected in, and is let go quietly otherwise. A hangup or a newer dial makes a dial still on its way give up, so an ok that comes after 제거 lets nobody in.
- **Letting in stays the user's.** Only a link the user pastes here (or a device the user allowed here) goes both ways. A link an agent adds (`ondra_app remote.add`) is dialed without `both` (`hosts[].oneWay`): this Mac uses that device, and that device isn't let in here by it.
- **From older versions.** At startup, before the helper runs: a device removed in an older version and not told yet (`settings.leaving`) is no longer let in, and with 다른 기기에서 이 기기 쓰기 left off (`settings.remote: false`), devices that only came in here aren't either. Devices this Mac uses become two-way.
- **Saying why.** A Mac removing another dials it with `"bye": true` in its hello; the host forgets it and answers `{"t":"bye"}`. A host ending a connection closes it with a reason the other side reads: `revoked` (removed) or `dropped` (cut for now). Older hosts also say `off` (hosting turned off).
- **Older versions.** A field or answer a peer doesn't know is ignored. An older host doesn't know a goodbye: it lets the Mac in instead, which then hangs up and tells its user to remove it on that device too. An older client hears a "cut for now" as a plain disconnect and dials again. An older Mac doesn't say `both`, so it is only dialed back once it is updated.
- **The side doing the work** is `src/engine/remote.ts`. It sends the jobs of the projects the other Mac keeps: first each whole job, then only what changed (a job's fields, and its entries from the first one that differs). It does what the other Mac asks with the same functions the window uses: create, tell, stop, merge, queue edits and so on.
- **The side looking on** is `src/engine/hosts.ts` and `src/state/mirror.ts`. Those jobs are held in memory and never written to this Mac's state.json. `taskById`, `projectById`, `projectsShown` and `tasksShown` include them, so the sidebar and the job view work unchanged. The engine's own loops (scheduler, PR watching and so on) read `state.tasks`, which doesn't include them. An action on another device's job is sent there; see `far()` at the top of each action in `tasks.ts`.

## The same workspace on both

A workspace belongs to the computer that has it. Its tab on another computer shows that computer's own copy of what you see and change there, live (`src/state/shared.ts`):

- **Chats.** Main's chat and each project's chat are that computer's: what was typed there shows here, and what is typed here goes to its main, which answers there. Stop, clear, edit, ask again and main's question cards act there too (`say`, `mainStop`, `mainClear`, `mainEdit`, `decide`). The Discord agent's chat stays on its computer, except for a channel whose place (Settings › 에이전트 › 일하는 곳) is a workspace of a connected computer that shares its chats: that computer's own agent chat talks there, on its own accounts. The computer that holds the bot passes the words on with what main is told (`agentSay`), asks its small questions there (`agentOneShot`), and posts the replies and questions as they come back in the chat it sees; that chat's discord tool comes back to the holder (`agentHands`, without that computer's files). The computer says it can in its info (`agentTalk`). Away, older or failing to take the words, the talk is the holder's as before (`src/engine/agentTalk.ts`, `talkHost` in `src/engine/agentPlaces.ts`).
- **Screen state.** What is folded in the sidebar, the request board open or closed, the canvas's cards where they were dragged, the views' choices kept per workspace (`viewState` keys `sp:<space>/…`, not the canvas camera) and the text typed in a main chat and not sent yet. A change on either computer shows on the other a moment later (`ui`).
- **Settings.** Settings › 일반 has a **기기** row when a connected computer shares its settings: pick it to see and change its settings there (`setSetting`, the list in `SHARED_SETTINGS` of `src/engine/appSettings.ts`). Zoom, default models, local checks, review models and updates stay per computer.

A device asks for this with `same: true` in its `watch`; the host then sends `{t:"chat"}`, `{t:"ui"}` and `{t:"settings"}` (first all of it, then what changed, and never back what that device just changed). A device kept to some workspaces gets the chats and screen state of those only, and never the settings or the Discord agent, which are the whole app's. Each id is the host's own; the client puts them in the workspace tab (`h:<host>:<space>`) and back. A device that once shared keeps its tabs on its own chats while it is away (`settings.hosts[].same`). An older Ondra on either side leaves things as before: its tabs keep this computer's own main. What is typed in a main chat always goes to a main, never straight to that computer as a job: with a computer that doesn't share its chats, this computer's main takes it when the workspace has an account here, and otherwise the chat says that computer's main can't be reached.

## Files, terminals and memory of those jobs

Everything a job's panels read comes from the Mac it runs on: the changes and their diff, the files and find in files, its results, screenshots and pictures in its replies, PRs, issues and git (commit, push, PR), the binary-analysis trace, the skills in the `/` menu and `/remember`. The client asks with `far.*` calls (`src/engine/far.ts`); the host answers in `src/engine/farHost.ts`.

- **What the other Mac may reach.** Only paths inside the folders of the projects it added and of the jobs it sees (folder, worktree, results folder) and its own attachments folder, after following links. A file one of those jobs named itself (a screenshot in a reply) can be read on its own, but not listed around. A folder as wide as the home folder never counts, so a job started in `~` shows no files. Jobs and projects in a call must be ones the Mac sees. The rules are in `src/engine/farPaths.ts`. A Mac that may use every workspace is not held to those folders: it reaches any file its user could open there.
- **Sizes.** A diff or a trace comes in one answer of at most 3 MB (the changes bar says 일부만 when cut); a file to read is at most 2 MB, as here. Pictures, videos and pages are fetched in 512 KB pieces into `<data dir>/remote/cache` (by path and version, dropped after a week unused), up to 48 MB each. An HTML page comes with every file it links to (pictures, styles, scripts, fonts, other pages, followed through styles and scripts too; at most 400 files and 200 MB), laid out as there under `<data dir>/remote/sites/<mac>/…` so its relative links work; it is copied again when the page changes there, and a file that device won't share is left out. Attachments go the other way the same way, into `<data dir>/attachments/remote` there, up to 100 MB each; the message then names the paths there.
- **Terminal.** A job's terminal tab opens a shell there in the app (`far.ptyOpen`), and so does the terminal of a workspace or project without a job. Keys go as `{t:"pty-in"}` and size changes as `{t:"pty-size"}`, with no answer. The output comes back as `{t:"pty",id,data}` every 40 ms at most, then `{t:"pty",id,exit}`. A Mac may keep six open, and they close when it goes.
- **On that computer's screen.** 편집기 / Finder for those jobs open on the host (`far.editor`, `far.reveal`); a Windows host opens File Explorer and its editor.
- **Memory.** In a workspace of another computer the Memory page is that computer's: read, add, edit, pin, retire, restore, tidy and its history (`src/state/memoryBook.ts`).
- **Older Ondra.** A Mac whose Ondra doesn't know a `far.*` call answers `unknown: …`, and the panel says to update it. The new message kinds are ignored by older versions, and the helper carries them as any other line.

## Everything else of that computer

A connected computer works there as if sitting at it. Two things carry this:

- **Its lists** (`src/engine/farShelf.ts`, `src/state/shelf.ts`). The host sends results, routines, side questions and chats, suggestions, picked accounts and models, project order and context use as `{t:"shelf",name,…}`, first whole and then only what changed. Memory, the journal and the tidy state are sent only while a page asks for them.
- **App calls** (`src/engine/farCalls.ts`, `src/engine/farcalls/`). An edit, delete or button on another computer's item is sent as `app.<name>` and the host runs the same function its own window uses. The client picks the computer from the id (`h:<host>:<space>`, `r:<host>:<project>`, a job's `host`).

A computer kept to some workspaces (`part` in the host's info) gets the lists of those only, without the memory that applies everywhere. Its app calls are the ones in `src/state/partCalls.ts`, and `src/engine/farPart.ts` checks for each which workspace it touches; a call not listed there is refused. The memory's version history and the app's settings stay with computers that have every workspace, and a screen that needs them says so. An older host doesn't say `app` in its info, and the screen says to update it.

A new feature that changes state needs both sides: the function sends itself to the host when the item isn't this computer's, and the call is listed under `src/engine/farcalls/`. `src/engine/twoDevices.test.ts` runs two devices against each other; add the action there. If it belongs to a workspace, add it to `PART_CALLS` with its rule as well.

## Not there yet

- The QR code for a Telegram call account shows on the other computer's own screen.
- ⌘C doesn't copy text out of the other computer's browser page.
- A page opened through a carried port reaches only that port, not other `localhost` ports of the other computer.

## Building

The helper needs Rust 1.91 (iroh). The app keeps its own toolchain. `src-tauri/helpers/build.sh` builds `ondra-remote` into `src-tauri/binaries`.

For a test with two copies of the app on one Mac, use debug builds. Set `ONDRA_DATA_DIR` and `ONDRA_DEVBRIDGE_PORT` per copy, and build with `VITE_TEST_HOOKS=1` for `window.__ui`.
