# Voice and video calls

Open **Settings → Agent → Voice and video calls**. Select the current model in **Call model**. Search by name, then click the model or press Enter. Use **Manage accounts** on the Mac to connect another provider. You can make a selection before joining a call.

![Choosing a model in Voice and video calls](assets/call-model.png)

**Same as agent** follows the agent’s current account and model. Choosing a specific model saves that account and model for calls in the agent’s local workspace. Chat and job defaults stay unchanged. A paired device with access to the agent can also change this setting. A live change cancels pending voice approvals and clears the previous camera observation. If a pinned model becomes unavailable, reconnect the account or choose another model.

The model must be reachable. The app checks the engine’s image input capability before encoding or sending a picture. A text-only model can still have a conversation. Image input works with connected remote models, including Claude, GPT and configured HTTPS providers that expose image support. Direct API connections may incur charges. The app does not move camera images to another account when the selected model fails. The Mac handles speech recognition and speech synthesis locally.

## Conversation and timing

The selected call model receives the Mac’s local date, time, time zone and recent conversation. It can calculate elapsed time or decide that it needs to check a source. During a public lookup, the agent can speak a short opening while the search runs. Only the public query goes to Brave Search. If Brave is unavailable or has no usable excerpts, the same query goes to Naver Search. The call model receives the request and a limited set of matching search excerpts. A public lookup cannot perform computer actions. Leaving the call, changing models or cancelling the lookup discards its pending answer.

Ondra keeps listening while it talks. Sustained overlapping speech gently lowers the agent’s outgoing audio. Your device volume stays the same. The selected model interprets the overlap using conversation history, the current phrase and call preferences. It can keep talking through a listener’s reaction, prepare an answer to a follow-up, yield to a correction or finish speaking. An explicit stop command interrupts playback immediately upon recognition. The model can take a few seconds to interpret a less direct request. If that decision times out, playback continues and the utterance waits for the next turn.

Overlapping speech and lookups can use additional requests on the selected account. Latency and accuracy depend on recognition, the call model, the network and the available evidence. Short spoken answers based on search excerpts can omit details. Ask for a deeper check when the underlying source matters.

## Discord

Connect a bot you own and enable Discord voice chat. The gateway starts in standby. Join a voice channel, then mention the bot account in a chat on that server. If the bot can read the channel's messages, you can also mention its dedicated role. Ondra checks which bot Discord assigned the role to. A direct message can also address the bot when there is one unambiguous room.

When you and the bot are in the same voice channel, you can mention it in a regular text channel on that server to ask for a spoken reply. The call model uses your call preferences and recent conversation in the voice room to choose where to answer. A spoken answer plays in the room without a second copy in text. Everyone there can hear it. Public searches can start while the first sentence plays. Ordinary questions, text-only requests and call controls keep their chat route. This decision can add latency and uses the selected model’s quota. Direct messages, other servers and attachments stay outside this path.

Edit **Agent → Memory → Voice and video calls** to describe how you want the agent to act. You might want it to wait for an invitation, stay while someone is present and check again before leaving an empty room. You can also ask the agent to change its call preferences. Changes apply to subsequent decisions. Clearing the card removes your instructions. The card does not enable monitoring of unrelated text channels.

The agent can join the owner’s current room, leave a connection or ask to check the room after an interval it chooses. The room snapshot distinguishes people, bots and unknown members. It counts membership independently of microphone consent. The model reads the situation, recent conversation and memory. A recheck opens a fresh decision. It cannot execute a queued departure. Membership changes invalidate old decisions.

An invitation is tied to the current owner, message and room. The app checks the original words against the proposed call change. A stale request, unavailable model or mismatch leaves the call unchanged. The bot needs permission to connect and speak. Other people can opt into the conversation in the voice channel with **참여** and opt out with **참여 종료**. The camera and computer controls are reserved for the owner.

## Calls from a direct message

Link your own account in the messenger settings, keep the Mac awake, and enable **Messenger calls** after configuring a supported service. Ask for an audio or video call in the linked one-to-one chat. Ondra uses the paired account as the destination. A phone number or different contact written in a message cannot change the destination. The app never sends call links, opens a public server or makes a cellular call. A request to dial and a connected media session have distinct statuses. Only one messenger call can be active.

### Telegram

Telegram allows a [private call](https://core.telegram.org/method/phone.requestCall) from a user account. A bot can receive your request. A separate user account you control places the call. Establish this connection once on the Mac.

1. Pair the recipient with the Ondra bot in a private chat. Under **Telegram calling account**, choose **Pair with QR**.
2. Provide your own [Telegram application credentials](https://core.telegram.org/api/obtaining_api_id) in the local dialog. Enter your receiving username or keep the recipient in the calling account’s contacts.
3. Scan the QR from **Settings → Devices** in the dedicated calling account. Approve only your own sign-in. The recipient’s numeric Telegram ID must match the linked owner. The Mac stores this Telegram session in the local vault. A signed-in session grants access to the account. Use an account dedicated to Ondra.
4. Ask for a call. Telegram rings the paired recipient. The call uses the remote audio stream and the agent’s synthesized speech. A video call shows a generated audio symbol to the other end. The app does not use the Mac’s physical camera or microphone on this route. Leaving, revoking the connection or an upgrade to a group call ends the agent’s participation.

Disconnect the calling account to log out. If Telegram is unreachable, also remove the session under **Devices** in Telegram.

### FaceTime and Slack

Use a separate Mac account for the agent. iMessage requests open the [FaceTime or FaceTime Audio handler](https://developer.apple.com/library/archive/featuredarticles/iPhoneURLScheme_Reference/FacetimeLinks/FacetimeLinks.html) for the paired iMessage address. A phone-number-shaped iMessage address still uses FaceTime. Slack requests open the paired member’s [profile in the same workspace](https://docs.slack.dev/interactivity/deep-linking/). Start the [one-to-one huddle](https://slack.com/help/articles/4402059015315-Use-huddles-in-Slack/) from that profile. Slack desktop and a separate workspace member are required. The Slack bot itself cannot supply an audio stream through the [Calls API](https://docs.slack.dev/apis/web-api/using-the-calls-api/).

These two routes need someone at the Mac. Confirm the recipient and call type in the desktop client. Choose **Ondra Voice** as the call app’s microphone before starting the call. The Mac’s physical microphone and camera can reveal your surroundings if selected. Ondra does not change the system default microphone. Use **Call permissions → Test audio** to check the temporary virtual microphone with a synthetic signal. macOS may ask for system audio recording access.

After confirming a one-to-one connection in the local dialog, Ondra receives only the calling process’s audio through a [Core Audio tap](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps). Close unrelated calls from the same app first. Do not add other participants. If the virtual microphone is unavailable or the calling process cannot be isolated, audio does not connect. Disconnecting Ondra stops its audio. End the underlying call in the desktop client as well. For video, select the call window in the macOS window picker. This shares the selected window, including visible controls and labels. A protected or unavailable window may provide no video.

## Camera, images and control

**Call permissions** lets you turn off the default capabilities separately.

- Live camera can send changed frames and frames during speech while the owner’s camera is on. Ask to watch for changes. Turning off the camera ends observation. Front camera images use the caller’s left and right. Reading text uses the original image. Desktop call windows and Telegram feeds do not report the sender’s lens. The app treats such feeds as front-facing unless you request the original view.
- On-demand images share up to three recent frames from the owner’s camera or a selected window per observation. Turn off both image options to prevent camera images.
- Voice commands for computer use require approval on this Mac. Review the transcript and target before accepting. While the confirmation is open, Ondra can start an idle computer tool process and check the selected model. The tool receives the command only after approval. Cancelling or changing the call settings closes the prepared process. The model can receive app text. Window images require the image permission. See [Computer use](computer-use.md) for the execution paths and limits.

## The voice component

Calls and [talking to the pet](computer-use.md#talking-to-the-pet) need speech helpers for Apple silicon with macOS 14.2 or later. The app does not carry them. The first time you turn one of them on, it downloads three parts, about 6 GB in all, checks every file against a pinned SHA-256 and keeps them in the `components` folder of its data directory. It checks for free storage first and continues where it stopped.

| Part | Where it comes from |
|---|---|
| `voice` | This repo's release: Python 3.13, the Discord transport and the helpers |
| `voice-tts` | [Qwen3-TTS 1.7B CustomVoice, 8-bit](https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit), Apache-2.0 |
| `voice-asr` | [Qwen3-ASR 1.7B, 8-bit](https://huggingface.co/mlx-community/Qwen3-ASR-1.7B-8bit), Apache-2.0 |

`scripts/voice-models.json` pins the model revision and files. `scripts/bundle-voice.mjs` packs `voice` during a release from a trusted folder with `python` and `transport`, set with `ONDRA_VOICE_ASSETS`. Its libraries keep their own licenses, some of them GPL and LGPL: see [Voice component dependencies](voice-dependencies.md).

Selected-window video for desktop calls needs macOS 15.2 or later. To build the runtime by hand, run these from the repo root with Xcode command line tools installed.

```sh
bash scripts/prepare-telegram.sh "$TRUSTED_VOICE_RUNTIME" "$FRESH_TELEGRAM_DIR"
bash scripts/prepare-voice.sh "$TRUSTED_VOICE_RUNTIME" "$NEW_RUNTIME_DIR" "$SIGNING_IDENTITY" "$FRESH_TELEGRAM_DIR"
```

The optional first command prepares the pinned Telegram packages. Leave out that step and the fourth argument for a build without Telegram calls. The voice build also accepts a trusted `telegram` folder in the source runtime. See [Telegram dependencies](telegram-dependencies.md). The destination must be new. The script compiles the helpers and runs packaged tests. Restart the matching build of Ondra after installing the component.
