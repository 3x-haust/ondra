import asyncio
import json
import os
import tempfile
import re
import struct
import socket
import sys
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

out = sys.stdout
sys.stdout = sys.stderr
sys.path.insert(0, str(Path(__file__).resolve().parent))

from lab_dialog import Dialogue
from lab_media import Listener, Models, Participant, Phrases, Speech, WindowShare, audioop, discord, scene_changed, unseal, video_types
from discord.gateway import DiscordVoiceWebSocket
from discord.voice_state import ConnectionFlowState, VoiceConnectionState


def notify(kind, **data):
    print(json.dumps(dict(kind=kind, **data), ensure_ascii=False), file=out, flush=True)


class CallSocket(DiscordVoiceWebSocket):
    async def received_binary_message(self, msg):
        state = self._connection
        code = msg[2]
        stats = state.voice_client.client.metrics
        tag = "event" + str(code)
        stats[tag] = stats.get(tag, 0) + 1
        if code not in (self.MLS_WELCOME, self.MLS_ANNOUNCE_COMMIT_TRANSITION) or not state.dave_session:
            return await super().received_binary_message(msg)
        self.seq_ack = int.from_bytes(msg[:2], "big")
        transition = int.from_bytes(msg[3:5], "big")
        session = state.dave_session
        try:
            if code == self.MLS_WELCOME:
                session.process_welcome(msg[5:])
            elif not session.process_commit(msg[5:]):
                return
            version = state.dave_protocol_version
            session.prepare_transition(transition, version)
            if transition == 0:
                if not session.ready:
                    session.execute_transition(transition)
            else:
                state.dave_pending_transitions[transition] = version
                await self.send_transition_ready(transition)
        except Exception as exc:
            state.voice_client.client.media_error("MLS" + type(exc).__name__, exc)
            await state._recover_from_invalid_commit(transition)

    async def received_message(self, msg):
        state = self._connection
        session = state.dave_session
        if session and msg["op"] == self.DAVE_PREPARE_TRANSITION:
            data = msg["d"]
            session.prepare_transition(data["transition_id"], data["protocol_version"])
        await super().received_message(msg)


class VideoSocket(CallSocket):
    async def send_as_json(self, payload):
        if payload["op"] == self.IDENTIFY:
            payload["d"].update(video=True, streams=[])
        elif payload["op"] == self.SELECT_PROTOCOL:
            codecs = [dict(type="audio", name="opus", priority=1000, payload_type=120)]
            for index, pt in enumerate((105, 107), 1):
                name = video_types[pt]
                codecs.append(dict(type="video", name=name, priority=index * 1000, payload_type=pt,
                                   rtx_payload_type=pt + 1, encode=False, decode=True))
            payload["d"].update(codecs=codecs, rtc_connection_id=str(uuid.uuid4()))
        await super().send_as_json(payload)


class AudioState(VoiceConnectionState):
    socket_class = CallSocket

    @property
    def can_encrypt(self):
        return bool(self.dave_protocol_version and self.dave_session and self.dave_session.can_encrypt)

    async def _execute_transition(self, transition_id):
        if self.dave_session:
            self.dave_session.execute_transition(transition_id)
        await super()._execute_transition(transition_id)

    async def _connect_websocket(self, resume):
        seq = getattr(self.ws, "seq_ack", -1)
        ws = await self.socket_class.from_connection_state(self, resume=resume, hook=self.hook, seq_ack=seq)
        self.state = ConnectionFlowState.websocket_connected
        return ws

    def send_packet(self, packet):
        super().send_packet(packet)
        self.voice_client.client.metrics["udp"] += 1


class VideoState(AudioState):
    socket_class = VideoSocket


class Voice(discord.VoiceClient):
    supported_modes = ("aead_xchacha20_poly1305_rtpsize",)
    video = True

    def create_connection_state(self):
        self.packet_lock = threading.Lock()
        self.audio = {}
        self.sources = {}
        self.camera = {}
        self.repair = {}
        self.subscribed = None
        state = VideoState if self.video else AudioState
        return state(self, hook=self.signal)

    def _encrypt_aead_xchacha20_poly1305_rtpsize(self, header, data):
        with self.packet_lock:
            return super()._encrypt_aead_xchacha20_poly1305_rtpsize(header, data)

    def nack(self, stream, first, lost):
        head = struct.pack(">BBHI", 0x81, 205, 3, self._connection.ssrc)
        body = struct.pack(">IHH", stream, first, (1 << (lost - 1)) - 1)
        self._connection.send_packet(self._encrypt_aead_xchacha20_poly1305_rtpsize(head, body))

    def refresh_camera(self, person, now):
        stream = self.camera.get(person.uid)
        if not stream or not self.video or not self.client.allowed_video(person.uid):
            return
        if person.extended_sequence is not None and now - person.reported >= 1:
            person.reported = now
            total = person.extended_sequence - person.report_start + 1
            missing = max(0, total - person.report_count)
            delta = max(0, missing - person.report_lost)
            person.report_lost = missing
            loss = (min(255, delta * 256 // max(1, total)) << 24) | min(missing, 0x7fffff)
            head = struct.pack(">BBHI", 0x81, 201, 7, self._connection.ssrc)
            body = struct.pack(">IIIIII", stream, loss, person.extended_sequence & 0xffffffff, 0, 0, 0)
            self._connection.send_packet(self._encrypt_aead_xchacha20_poly1305_rtpsize(head, body))
            person.video_stats["reports"] += 1
        if now - max(person.last_frame, person.requested_frame) < 2:
            return
        person.requested_frame = now
        head = struct.pack(">BBHI", 0x81, 206, 2, self._connection.ssrc)
        packet = self._encrypt_aead_xchacha20_poly1305_rtpsize(head, struct.pack(">I", stream))
        self._connection.send_packet(packet)

    def forget(self, uid):
        self.sources = {s: u for s, u in self.sources.items() if u != uid}
        self.camera.pop(uid, None)
        self.repair.pop(uid, None)
        self.audio.pop(uid, None)

    async def subscribe(self, socket=None):
        if not self.video or not self.is_connected():
            return
        wants = {"any": 0}
        for uid, stream in self.audio.items():
            if uid in self.client.people:
                wants[str(stream)] = 100
        for uid, stream in self.camera.items():
            if stream and self.client.allowed_video(uid):
                wants[str(stream)] = 100
        ws = socket or self._connection.ws
        if self.subscribed != (ws, wants):
            await ws.send_as_json({"op": 15, "d": wants})
            self.subscribed = (ws, wants)

    async def signal(self, ws, msg):
        data = msg.get("d")
        if msg["op"] in (4, 14) and isinstance(data, dict):
            self.client.metrics["codec"] = str(data.get("video_codec") or "")[:10]
        if not isinstance(data, dict) or not data.get("user_id"):
            return
        uid = int(data["user_id"])
        if uid == self.client.user.id:
            return
        if msg["op"] == 5:
            self.sources[int(data["ssrc"])] = uid
            self.audio[uid] = int(data["ssrc"])
            await self.subscribe(ws)
        elif msg["op"] == 12:
            self.client.metrics["offers"] += 1
            if data.get("audio_ssrc"):
                self.sources[int(data["audio_ssrc"])] = uid
                self.audio[uid] = int(data["audio_ssrc"])
            streams = [s for s in data.get("streams") or [] if s.get("ssrc") and s.get("active", True) and s.get("type", "video") == "video"]
            self.client.metrics["streams"] = len(streams)
            stream = int(streams[0]["ssrc"] if streams else data.get("video_ssrc") or 0)
            repair = int((streams[0].get("rtx_ssrc") if streams else None) or data.get("rtx_ssrc") or 0)
            old = self.repair.pop(uid, None)
            if old and self.sources.get(old) == uid:
                self.sources.pop(old)
            if stream and repair and repair != stream:
                self.repair[uid] = repair
                self.sources[repair] = uid
            if self.camera.get(uid) != stream:
                previous = self.camera.get(uid)
                if previous and self.sources.get(previous) == uid:
                    self.sources.pop(previous, None)
                person = self.client.people.get(uid)
                if person:
                    person.reset_video()
                self.camera[uid] = stream
            if stream:
                self.sources[stream] = uid
            await self.subscribe(ws)
        elif msg["op"] == 13:
            self.forget(uid)

    def send_audio_packet(self, data, *, encode=True):
        if encode:
            stats = self.client.metrics
            stats["pcm"] += 1
            stats["peak"] = max(stats["peak"], audioop.max(data, 2))
            if audioop.rms(data, 2) > 120:
                stats["audible"] += 1
        super().send_audio_packet(data, encode=encode)

    def receive(self, packet):
        if len(packet) < 32 or packet[0] >> 6 != 2 or 192 <= packet[1] <= 223:
            return
        self.loop.call_soon_threadsafe(self.handle, packet)

    def handle(self, packet):
        client = self.client
        if client.voice is not self or not self.is_connected():
            return
        seq, timestamp, ssrc = struct.unpack_from(">HII", packet, 2)
        pt = packet[1] & 127
        if client.checking and pt != 120:
            key = "pt" + str(pt)
            client.metrics[key] = client.metrics.get(key, 0) + 1
        uid = self.sources.get(ssrc)
        person = client.people.get(uid)
        if not person:
            return
        state = self._connection
        try:
            if pt == 120:
                client.metrics["incoming"] += 1
                if not state.dave_protocol_version or state.can_encrypt:
                    person.hear(state, unseal(packet, state.secret_key))
                    client.metrics["decoded"] += 1
            elif client.allowed_video(uid) and self.camera.get(uid):
                stream = self.camera[uid]
                if pt in video_types and ssrc == stream:
                    data = unseal(packet, state.secret_key)
                elif pt - 1 in video_types and self.repair.get(uid) == ssrc:
                    data = unseal(packet, state.secret_key)
                    if len(data) < 3:
                        return
                    seq, = struct.unpack_from(">H", data)
                    pt, data = pt - 1, data[2:]
                else:
                    return
                client.metrics["video_packets"] += 1
                last = person.last_frame
                person.ordered(state, video_types[pt], data, seq, timestamp, bool(packet[1] & 128),
                               lambda first, lost: self.nack(stream, first, lost))
                if person.last_frame > last:
                    client.metrics["images"] += 1
        except Exception as exc:
            if pt != 120:
                client.metrics["video_error"] = type(exc).__name__
            client.media_error("음성" if pt == 120 else "카메라", exc)


class AudioVoice(Voice):
    video = False


class Draft:
    def __init__(self, person, room, text, context):
        self.person = person
        self.segment = person.segment
        self.room = room
        self.text = text
        self.context = context
        self.began = time.monotonic()
        self.final_at = None
        self.valid = lambda: True
        self.ready = asyncio.Event()
        self.source = Speech()
        self.task = self.synthesis = self.phrases = None
        self.provider = ""
        self.work = ""
        self.silent = False
        self.closed = False

    @staticmethod
    def forecast(text):
        stem = text.strip().rstrip(".…!?。？~ ")
        if re.search(r"(?:나랑|우리|같이|함께|너랑)\s*(?:놀|가|보|하|먹|걷|듣|쉬|웃|시작하|얘기하|공부하|연습하|산책하)$", stem):
            return stem + "자"
        if re.search(r"(?:추천|정리|번역|설명|요약|비교|소개|선택|확인)(?:해)?$", stem):
            return stem + (" 줘" if stem.endswith("해") else "해 줘")
        if re.search(r"(?:알려|골라|말해|읽어|맞혀|찾아|가르쳐)$", stem):
            return stem + " 줘"
        if re.search(r"(?:뭐|어디|어떻게|누가|언제|왜).*했$", stem):
            return stem + "지?"
        return text

    @staticmethod
    def key(text):
        key = re.sub(r"\s+", " ", text).strip().rstrip(".。!~ ")
        key = re.sub(r"뭐\s*하기로", "뭐 하기로", key)
        key = re.sub(r"무슨\s*색", "무슨 색", key)
        key = re.sub(r"([해려라어혀아])\s+줘(?=[.。?？!~]*$)", r"\1줘", key)
        key = re.sub(r"무슨\s*색(?:이야|깔이야|인가요|이에요)?[?？]?$", "무슨 색?", key)
        key = re.sub(r"(?<=[니냐지까자줘])[?？]$", "", key)
        return re.sub(r"(추천|설명|정리|번역|시작)(?:해\s*줘|해\s*주세요)$", r"\1해줘", key)

    def matches(self, person, room, text):
        return (not self.closed and self.person is person and self.room is room and self.segment == person.segment
                and self.key(text) == self.key(self.text) and time.monotonic() - self.began < 5 and self.valid())

    def synthesize(self, lab, words):
        if self.closed or self.synthesis or not words or not self.valid():
            return
        self.synthesis = lab.inference(lab.models.stream, self.source, (self.person.name,), words)
        self.synthesis.add_done_callback(lambda t: None if t.cancelled() else t.exception())
        self.ready.set()

    async def run(self, lab):
        def begin(line):
            if Dialogue.work(line):
                return
            if self.phrases:
                self.phrases.extend(line)
            elif not self.closed:
                self.phrases = Phrases(line)
                self.synthesize(lab, self.phrases)
        try:
            style, memory = lab.dialogue.preferences(self.person.uid, self.room.id, False)
            camera = await lab.observe(self.person, self.text, [], self)
            if self.closed or not self.valid():
                return
            prompt = lab.dialogue.prompt(self.text, self.context, style, memory, camera, True)
            answer, self.provider = await lab.ahead.answer(prompt, begin)
            if not answer or self.closed:
                return
            if Dialogue.work(answer):
                self.work = answer
                return
            reply = lab.dialogue.natural(answer, self.text, self.context)
            self.silent = not reply
            if self.phrases:
                self.phrases.finish(reply)
                self.phrases = None
            elif reply:
                self.synthesize(lab, reply)
        except Exception as exc:
            lab.media_error("답변 준비", exc)
        finally:
            if self.phrases:
                self.phrases.finish("")
                self.phrases = None
            self.ready.set()

    def close(self):
        self.closed = True
        self.source.cleanup()
        if self.phrases:
            self.phrases.finish("")
            self.phrases = None
        if self.task and not self.task.done():
            self.task.cancel()
        self.ready.set()


@dataclass
class Request:
    uid: int
    room: str
    key: str
    created: float
    dismissed: bool = False
    received: bool = False
    reminded: bool = False

    @staticmethod
    def normalize(question):
        text = re.sub(r"[\s,.?!~。…]+", "", question).casefold()
        text = re.sub(r"[ㅋㅎㄱ]+$", "", text)
        if re.fullmatch(r"(?:(?:네가|너가|직접|좀|그거|그러면|그럼|니가)*(?:검색해|찾아|알아)(?:봐|봐줘|줘|보고|보자|보라고|봐봐)){1,3}", text):
            return "검색해봐"
        return text


class Lab(discord.Client):
    def __init__(self, enabled):
        intents = discord.Intents(guilds=True, voice_states=True, messages=True)
        super().__init__(intents=intents, max_messages=None)
        self.enabled = self.requested = enabled
        self.voice = self.room = self.owner = None
        self.people = {}
        self.opted = set()
        self.opted_out = set()
        self.history = deque(maxlen=48)
        self.current = None
        self.turns = {}
        self.results = deque()
        self.requests = {}
        self.recognizing = set()
        self.reply_ms = 0
        self.ready_models = False
        self.notice = ""
        self.notice_until = 0
        self.pending = deque(maxlen=10)
        self.active = None
        self.phase = "starting"
        self.last = None
        self.errors = {}
        self.lock = asyncio.Lock()
        self.models = Models()
        self.dialogue = Dialogue()
        self.ahead = Dialogue()
        self.draft = None
        self.listener = None
        self.following = None
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.screen = WindowShare()
        self.vision_warm = None
        self.vision_retry = 0
        self.valid = lambda: True
        self.latest = lambda: True
        self.warmed = False
        self.plain = False
        self.work = None
        self.metrics = dict(udp=0, pcm=0, peak=0, audible=0, incoming=0, decoded=0, chat=0, utterances=0, interrupted=0)
        self.metrics.update(offers=0, video_packets=0, images=0, partials=0, drafts=0, reused=0, early_ms=0)
        self.checking = os.getenv("ONDRA_CALL_CHECK") == "1"
        self.checked = 0
        self.check_until = time.monotonic() + 300

    async def setup_hook(self):
        if self.user.id != 1582231332329754699:
            raise ValueError("unexpected development bot")
        self.owner = self.application.owner.id
        flags = self.application_flags
        self.plain = flags.gateway_message_content or flags.gateway_message_content_limited
        self._connection._intents.message_content = self.plain
        self.work = asyncio.create_task(self.tick())
        if self.enabled:
            self.warmed = True
            asyncio.create_task(self.warm())

    def inference(self, fn, *args):
        return self.loop.run_in_executor(self.pool, fn, *args)

    def allowed_video(self, uid):
        if uid not in self.people or not self.room:
            return False
        state = self.room.voice_states.get(uid)
        return bool(state and state.self_video)

    def sharing(self, uid):
        return bool(uid == self.owner and self.together(uid) and uid in self.people and
                    getattr(self.room.voice_states.get(uid), "self_stream", False))

    def screen_command(self, uid, command):
        if not self.sharing(uid):
            return False
        if command in ("화면연결", "공유연결", "화면공유연결", "화면다시연결"):
            self.screen.sync(True, choose=True)
        elif command in ("화면끊어", "화면연결해제", "화면공유끊어", "공유연결해제"):
            self.screen.stop()
        else:
            return False
        return True

    def want_screen(self, uid, text):
        if re.search(r"카메라|캠|얼굴|손동작|손가락|내가 입은", text):
            return False
        explicit = re.search(r"(?:화면\s*공유|공유\s*화면|화공|공유한\s*창)", text)
        return bool(explicit or (self.sharing(uid) and (self.screen.picture or "화면" in text)))

    @staticmethod
    def visual(text):
        return bool(re.search(r"보[여이일는]|보니|봐|생겼|사진|손|몸짓|움직|바뀌|달라졌|변했|동작|흔들|제스처|몇\s*개|색|화면|영상|캠|카메라|얼굴|화공|이(?:거|건|게|렇게)|저[거건게]|맞혀|맞춰|어때|뭐\s*(?:입|들|같|하[고는]|야)|뭔지|어디게|어떻게\s*생", text))

    @staticmethod
    def motion(text):
        return bool(re.search(r"움직|달라|바뀌|변했|변화|몸짓|동작|흔들|몇\s*번|방금|아까|했어|했게|중이|뭐\s*하[고는]|어떻게|따라|제스처", text))

    async def prepare_vision(self):
        try:
            await self.inference(self.models.warm_vision)
        except Exception as exc:
            self.media_error("영상 준비", exc)
            self.vision_retry = time.monotonic() + 30
            self.vision_warm = None

    async def observe(self, person, question, pictures, draft=None):
        uid = person.uid
        screen = self.want_screen(uid, question)
        active = (lambda: self.sharing(uid)) if screen else (lambda: self.allowed_video(uid))
        if draft and self.visual(question):
            connected = active()
            draft.valid = lambda: active() == connected and screen == self.want_screen(uid, question)
        if not active():
            return "공유 화면 연결 안 됨" if screen else "카메라 꺼짐"
        label = "선택한 공유 창" if screen else "카메라"
        if not self.visual(question):
            return label + " 연결됨"
        for attempt in range(2):
            if not active():
                return label + " 연결 종료"
            if screen:
                pictures = [self.screen.picture] if self.screen.picture is not None else []
                rev = self.screen.revision
            else:
                pictures = person.glimpse(time.monotonic()) or (pictures if not attempt else [])
                rev = person.video_epoch
            if not pictures:
                if draft:
                    draft.valid = lambda: False
                return label + " 영상 미수신"
            if not screen and not self.motion(question):
                pictures = pictures[-1:]
            sample = pictures[-1]
            def fresh():
                if not active():
                    return False
                if screen != self.want_screen(uid, question):
                    return False
                if screen:
                    return rev == self.screen.revision and not scene_changed(sample, self.screen.picture)
                frames = person.glimpse(time.monotonic())
                return (person.video_epoch == rev and bool(frames)
                        and (not draft or not scene_changed(sample, frames[-1])))
            try:
                args = (pictures, question, True) if screen else (pictures, question)
                caption = await self.inference(self.models.describe, *args)
                if fresh() and caption:
                    if draft:
                        draft.valid = fresh
                    else:
                        self.valid = fresh
                    return label + " 관찰 " + caption
            except Exception as exc:
                self.media_error("영상 해석", exc)
                break
        if draft:
            draft.valid = lambda: False
        return label + " 최근 변화로 확인 불가"

    def media_error(self, kind, exc):
        count = self.errors.get(kind, 0) + 1
        self.errors[kind] = count
        if count == 30:
            self.status(error=f"{kind} 수신 오류 ({type(exc).__name__})")

    def diagnose(self):
        if not self.checking or not self.voice or time.monotonic() - self.checked < 0.7:
            return
        self.checked = time.monotonic()
        states = self.room.voice_states
        listener = states.get(self.owner)
        bot = states.get(self.user.id)
        state = self.voice._connection
        session = state.dave_session
        stats = dict(self.metrics, phase=self.phase, room=len(states), people=len(self.people), model=self.ready_models,
                     bot_muted=bool(bot and (bot.self_mute or bot.mute or bot.suppress)),
                     deafened=bool(listener and (listener.deaf or listener.self_deaf)),
                     same_room=self.owner in states, plain=self.plain, sources=len(self.voice.audio),
                     dave=state.dave_protocol_version, encrypted=state.can_encrypt, latency=self.reply_ms,
                     members=len(session.get_user_ids()) if session and state.can_encrypt else 0,
                     key=bool(session and session.can_encrypt), group=bool(session and session.epoch is not None),
                     cameras=sum(self.allowed_video(u) for u in self.people),
                     offered=sum(bool(self.voice.camera.get(u)) for u in self.people),
                     receiving=sum(self.checked - p.last_frame < 3 for p in self.people.values()),
                     shares=sum(bool(getattr(states.get(u), "self_stream", False)) for u in self.people),
                     camera_stats=[p.video_stats for u, p in self.people.items() if self.allowed_video(u)],
                     video=self.voice.video, errors=self.errors)
        directory = Path.home() / "Library/Caches/dev.3xhaust.ondralab"
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as f:
            json.dump(stats, f)
        os.replace(f.name, directory / "call-check.json")

    def status(self, phase=None, error=""):
        if phase:
            self.phase = phase
        now = time.monotonic()
        joined = bool(self.voice and self.voice.is_connected())
        if error:
            self.notice, self.notice_until = error, now + 6
        elif self.notice_until > now:
            error = self.notice
        if joined and self.people and getattr(self.voice, "_connection", None) and self.voice._connection.dave_protocol_version and not self.voice._connection.can_encrypt:
            error = "음성 암호화 연결 중"
        if joined and not self.voice.video and not error:
            error = "영상 연결 실패 · 음성 전용"
        state = dict(phase=self.phase, joined=joined, room=self.room.name if self.room else "일반",
                     latency=self.reply_ms, ready=self.ready_models, people=len(self.people), plain=self.plain,
                     cameras=sum(self.allowed_video(u) for u in self.people),
                     frames=sum(now - p.last_frame < 3 for p in self.people.values()) + int(self.screen.picture is not None), error=error)
        if state != self.last:
            notify("call", **state)
            self.last = state

    async def on_ready(self):
        notify("ready", id=str(self.user.id), name=self.user.name)
        await self.connect_room()

    async def on_resumed(self):
        notify("resumed")
        await self.connect_room(self.room)

    async def on_disconnect(self):
        notify("reconnecting")
        self.status("reconnecting")

    def remove(self, uid):
        self.discard(uid)
        person = self.people.pop(uid, None)
        if not person:
            return
        self.pending = deque((job for job in self.pending if job[0] is not person), maxlen=10)
        if self.active and self.current == uid:
            self.active.cancel()
            self.active = None
            if self.voice:
                self.voice.stop()
        person.reset_video()
        person.preview = None
        person.audio.clear()
        person.pre.clear()

    async def sync_people(self):
        if not self.voice or not self.room:
            return
        states = self.room.voice_states
        allowed = (self.opted | {self.owner}) - self.opted_out
        for uid in list(self.people):
            if uid not in states or uid not in allowed:
                self.remove(uid)
        for uid in allowed.intersection(states):
            if uid not in self.people:
                member = self.room.guild.get_member(uid)
                name = member.display_name if member else "친구"
                self.people[uid] = Participant(uid, name[:32])
            if not states[uid].self_video:
                self.people[uid].reset_video()
        self.screen.sync(self.sharing(self.owner))
        await self.voice.subscribe()
        self.status()

    async def on_voice_state_update(self, member, before, after):
        if not self.room or member.guild != self.room.guild:
            return
        if member.id == self.user.id:
            if self.voice and after.channel != self.room:
                self.requested = False
                await self.leave()
            return
        if before.channel == self.room and after.channel != self.room:
            self.opted.discard(member.id)
            self.opted_out.discard(member.id)
            if self.voice:
                self.voice.forget(member.id)
        await self.sync_people()

    async def connect_room(self, target=None):
        async with self.lock:
            if not self.requested:
                self.status("left")
                return
            rooms = [ch for guild in self.guilds if guild.name == "놀자" for ch in guild.voice_channels if ch.name == "일반"]
            if len(rooms) != 1:
                self.status("missing")
                return
            self.room = target or rooms[0]
            if self.voice and self.voice.is_connected() and self.voice.channel == self.room:
                await self.sync_people()
                self.status("ready")
                return
            self.status("joining")
            for cls in (Voice, AudioVoice):
                try:
                    previous = self.room.guild.voice_client
                    if previous:
                        await previous.disconnect(force=True)
                    voice = await asyncio.wait_for(self.room.connect(cls=cls, timeout=12, reconnect=False,
                                                                     self_deaf=False, self_mute=False), 16)
                    self.voice = voice
                    try:
                        voice._connection.socket.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 2 * 1024 * 1024)
                    except OSError:
                        pass
                    voice._connection.add_socket_listener(voice.receive)
                    await self.sync_people()
                    self.status("ready")
                    if not self.warmed:
                        self.warmed = True
                        asyncio.create_task(self.warm())
                    return
                except Exception as exc:
                    self.voice = None
                    self.status("failed" if cls is AudioVoice else "joining", type(exc).__name__)

    async def warm(self):
        try:
            if self.listener is None:
                self.listener = Listener()
            self.ahead.engine = self.dialogue.engine
            await asyncio.gather(self.listener.listen(b""), self.dialogue.warm(), self.ahead.warm(), self.inference(self.models.warm))
            self.ready_models = True
            self.status()
        except Exception as exc:
            self.warmed = False
            self.status(error="모델 로드 오류 " + type(exc).__name__)

    async def leave(self):
        async with self.lock:
            self.screen.sync(False)
            voice, self.voice = self.voice, None
            for uid in list(self.people):
                self.remove(uid)
            self.opted.clear()
            self.opted_out.clear()
            self.pending.clear()
            if not self.enabled:
                self.history.clear()
            if voice:
                voice.stop()
                await voice.disconnect(force=True)
            self.status("left")

    async def control(self, action):
        self.enabled = action != "disable"
        self.requested = action == "join"
        if not self.requested:
            await self.leave()
        elif self.is_ready():
            await self.connect_room()

    def addressed(self, message):
        tags = [str(self.user.id)]
        for role in getattr(message, "role_mentions", ()):
            if role.name == self.user.name or getattr(role.tags, "bot_id", None) == self.user.id:
                tags.append("&" + str(role.id))
        tag = r"<@!?(?:" + "|".join(tags) + r")>"
        named = r"^\s*@?메타몽\s*실험(?:아|이)?[ ,.!?~]*"
        called = bool(re.search(tag, message.content) or re.match(named, message.content))
        text = re.sub(named, "", re.sub(tag, "", message.content)).strip()
        return called, text

    def together(self, uid):
        return bool(self.voice and self.voice.is_connected() and self.room and
                    self.voice.channel == self.room and uid in self.room.voice_states)

    def personal(self, member):
        return self.people.get(member.id) or Participant(member.id, member.display_name[:32])

    def memory(self, uid, key, shared):
        recent = [(user, turn) for user, scope, turn in self.history if scope == key and (user == uid or shared)]
        prior = [(user, turn) for user, turn in recent[:-6] if user == uid][-2:]
        names = {uid: "친구"}
        return [(names.setdefault(user, f"친구{len(names) + 1}"), text, answer)
                for user, (_, text, answer) in prior + recent[-6:]]

    def erase(self, uid):
        self.discard(uid)
        for item in self.requests.values():
            if item.uid == uid:
                item.key = ""
                item.dismissed = True
        self.history = deque((turn for turn in self.history if turn[0] != uid), maxlen=48)
        self.pending = deque((job for job in self.pending if job[0].uid != uid), maxlen=10)
        if self.active and self.current == uid:
            self.active.cancel()
            if self.voice:
                self.voice.stop()

    async def on_interaction(self, interaction):
        if not self.enabled or interaction.user.id != self.owner or interaction.type.value not in (2, 3, 5):
            return
        if interaction.guild_id and (not self.room or interaction.guild_id != self.room.guild.id):
            return
        notify("interaction", data=dict(id=str(interaction.id), application_id=str(interaction.application_id),
               type=interaction.type.value, token=interaction.token, channel_id=str(interaction.channel_id),
               guild_id=str(interaction.guild_id) if interaction.guild_id else None, data=interaction.data,
               message={"id": str(interaction.message.id)} if interaction.message else None,
               user=dict(id=str(interaction.user.id), username=interaction.user.name)))

    def waiting(self, uid, question):
        if uid != self.owner or not self.room:
            return None
        key = Request.normalize(question)
        return next((item for item in reversed(self.requests.values())
                     if item.uid == uid and item.room == str(self.room.id) and item.key == key
                     and not item.dismissed and not item.received and time.monotonic() - item.created < 120), None)

    def redirect(self, uid, command):
        stop = bool(re.fullmatch(r"(?:메타몽아?|아니|야)?(?:멈춰|말그만|그만|잠깐만?|그만말해|그만읽어|조용히해|그만해|내말좀들어|말하지마|읽지마)(?:봐|줘)?", command))
        replace = bool(re.match(r"^(?:메타몽아?)?(?:아니|아|어|야)?(?:그거말고|그게아니라|잠깐|아니말고|됐고|멈추고|그만하고|다른거)", command))
        if stop or replace:
            for item in self.requests.values():
                if item.uid == uid and self.room and item.room == str(self.room.id):
                    item.dismissed = True
            self.discard(uid)
            self.pending = deque((job for job in self.pending if job[0].uid != uid or
                                  (job[2] is not None and job[2].guild is None)), maxlen=10)
            if not self.following or self.following[2] is None or self.following[2].guild is not None:
                self.interrupt(uid, stop=stop)
        return stop, replace

    async def on_message(self, message):
        if not self.enabled or message.author.bot:
            return
        member = message.author
        uid = member.id
        owner = uid == self.owner
        called, text = self.addressed(message)
        if not text and not getattr(message, "attachments", None):
            return
        command = re.sub(r"[\s!,.?~]+", "", text)
        direct = not message.guild
        if direct:
            if not owner:
                return
        else:
            if not self.room or message.guild != self.room.guild:
                return
            if owner and isinstance(message.channel, discord.Thread) and message.channel.parent_id in (
                    self.room.id, *(c.id for c in self.room.guild.text_channels if c.name == "일반")):
                self.dispatch_request(self.personal(member), text, message, [])
                return
            if message.channel != self.room and not (isinstance(message.channel, discord.TextChannel) and message.channel.name == "일반"):
                if not (owner and isinstance(message.channel, discord.VoiceChannel) and uid in message.channel.voice_states):
                    return
            if not called and (message.mentions or message.role_mentions or message.mention_everyone):
                return
        if owner and re.fullmatch(r"(?:(?:이|내|여기|지금|일반)?(?:음성|보이스|통화)?(?:채널|채팅|방|채팅방)?(?:에|으로|로)?)?(?:들어와|들어와줘|참가해|와줘|입장|접속해|통화하자)", command):
            guild = self.room.guild if self.room else next((g for g in self.guilds if g.name == "놀자"), None)
            target = next((c for c in guild.voice_channels if uid in c.voice_states), None) if guild else None
            if target and target != self.room:
                await self.leave()
            self.requested = True
            await self.connect_room(target)
            return
        if owner and re.fullmatch(r"(?:(?:이|그)?(?:음성|보이스|통화)?(?:채널|채팅|방|채팅방)?(?:에서)?)?(?:나가|나가줘|퇴장|통화끊어|통화종료|연결끊어)", command):
            await self.control("leave")
            return
        if command in ("기억지워", "내기억지워", "기억초기화", "대화지워"):
            self.erase(uid)
            await message.add_reaction("✅")
            return
        together = self.together(uid) and not direct
        if together and self.screen_command(uid, command):
            return
        busy = self.active or any(x.uid == uid and not x.received and not x.dismissed and time.monotonic() - x.created < 120
                                  for x in self.requests.values())
        if together and (command in ("참여", "참여할게", "참여종료") or (command == "그만" and not busy)):
            if command in ("참여", "참여할게"):
                self.opted.add(uid)
                self.opted_out.discard(uid)
            else:
                self.opted.discard(uid)
                self.opted_out.add(uid)
                self.erase(uid)
            await self.sync_people()
            await message.add_reaction("✅")
            return
        if not (owner or called or (together and uid in self.people)):
            return
        if not direct and not (self.plain or called):
            return
        if not direct and not called and message.channel != self.room and re.match(r"^@?메타몽", text):
            return
        if text.startswith("/"):
            return
        if together:
            stop, replace = self.redirect(uid, command)
            if stop or replace:
                if uid in self.people:
                    self.people[uid].turn = time.monotonic()
                if stop:
                    return
            if self.waiting(uid, text) and self.phase == "speaking":
                return
            if not replace and self.following and self.active and not self.active.done():
                prior, _, origin, _, _ = self.following
                if prior.uid == uid and (origin is None or origin.guild is not None) and self.phase == "speaking":
                    if self.dialogue.backchannel(text):
                        return
                    if uid in self.people:
                        self.people[uid].turn = time.monotonic()
                    self.interrupt(uid)
        self.metrics["chat"] += 1
        if owner and (getattr(message, "attachments", None) or len(text) > 400):
            self.dispatch_request(self.personal(member), text, message, [])
            return
        self.enqueue(self.personal(member), text[:400], message)

    def enqueue(self, person, question, message=None, at=None):
        self.discard()
        now = time.monotonic()
        public = message is None or message.guild is not None
        frames = person.glimpse(now) if public and self.allowed_video(person.uid) else []
        if message and self.phase == "thinking" and self.active and not self.active.done() and not self.active.cancelling() and self.following:
            last, words, origin, _, when = self.following
            if origin and origin.channel == message.channel and person.uid == last.uid and now - when < 1.5:
                self.active.cancel()
                if Request.normalize(words) != Request.normalize(question):
                    question = (words + " " + question)[-400:]
        if message and self.pending:
            last, words, previous, images, when = self.pending[-1]
            if previous and previous.channel == message.channel and person.uid == last.uid and now - when < 1:
                if Request.normalize(words) != Request.normalize(question):
                    question = (words + " " + question)[-400:]
                self.pending.pop()
        self.pending.append((person, question, message, frames, at or now))

    def discard(self, uid=None):
        if self.draft and (uid is None or uid == self.draft.person.uid):
            self.draft.close()
            self.draft = None

    def consider(self, person, segment, text, ending):
        if segment != person.segment or not person.voiced or self.people.get(person.uid) is not person or self.is_closed():
            return
        if text and (not ending or text.rstrip(".。?？!~ ").endswith("했")):
            text = Draft.forecast(text)
        if self.draft:
            if self.draft.person is not person or self.draft.matches(person, self.room, text):
                return
            self.discard()
        if not text or self.active or self.pending or self.recognizing or not self.together(person.uid) or Request.normalize(text) == "검색해봐":
            return
        if any(p is not person and p.voiced >= 6 for p in self.people.values()):
            return
        if person.attempts >= 2 or self.ahead.lock.locked():
            return
        key = Draft.key(text)
        stable = person.partial_text == key
        person.partial_text = key
        compact = re.sub(r"[\s,.?!~？]", "", text)
        if len(compact) < 4 or self.dialogue.backchannel(text):
            return
        if re.search(r"(?:들려|보여|보이니|보이냐|들리니|말그만|멈춰|잠깐만?|나가|지워|연결|끊어|그만해|조용히해)$", compact):
            return
        if not ending and not stable and not re.search(r"(?:줘|해|자|야|어|지|봐|까|니|요|래|돼|다|네|뭐|색|왜|얼마)[.。?？!~]*$", text):
            return
        if not ending and person.attempts and not stable and not re.search(r"(?:줘|지|니|까|야|요)[.。?？!~]*$", text):
            return
        if not ending and not stable and re.search(r"(?:을지|할지|는지|인지|그리고|지만|서|근데|라고|는데|니까|해도)$", compact):
            return
        if self.motion(text) and self.visual(text) and not ending:
            return
        if person.uid != self.owner or not self.dialogue.profiles():
            return
        context = self.memory(person.uid, ("room", self.room.id), True)
        if self.dialogue.quiet(text, context):
            return
        draft = self.draft = Draft(person, self.room, text, context)
        person.attempts += 1
        self.metrics["drafts"] += 1
        draft.task = asyncio.create_task(draft.run(self))

    def preview(self, person, now):
        if not self.listener or not self.ready_models or person.voiced < 6 or self.listener.lock.locked():
            return
        if person.preview_at == person.spoke or (person.preview and not person.preview.done()):
            return
        gap = now - person.spoke
        ending = gap >= 0.045
        if ending:
            if gap >= person.pause():
                return
        elif (self.active or self.pending or self.recognizing or person.voiced < 18
              or person.voiced - person.partial_at < min(40, 8 + person.voiced // 16)):
            return
        segment = person.segment
        person.partial_at = person.voiced
        person.preview_at = person.spoke
        person.preview = asyncio.create_task(self.listener.listen(b"".join(person.audio)))
        def ready(task):
            if task.cancelled() or task.exception() or task is not person.preview:
                return
            settled = ending and person.preview_at == person.spoke
            if not settled:
                self.metrics["partials"] += 1
            self.consider(person, segment, task.result(), settled)
        person.preview.add_done_callback(ready)

    async def use_draft(self, person, question, context, at):
        draft = self.draft
        if not draft or draft.person is not person:
            return None
        self.draft = None
        try:
            if draft.final_at != at or draft.context != context or not draft.matches(person, self.room, question):
                return None
            await draft.ready.wait()
            if not self.latest() or not self.together(person.uid):
                return ""
            if not draft.matches(person, self.room, question):
                return None
            if draft.work:
                line = self.dispatch_request(person, question, None, context, draft.work)
                return await self.say(person.uid, (person.name,), line, at) if line else ""
            if draft.silent:
                return ""
            if not draft.synthesis:
                return None
            self.valid = draft.valid
            result = await self.say(person.uid, (person.name,), draft, at)
            if result:
                self.metrics["reused"] += 1
                self.metrics["early_ms"] = max(0, round((at - draft.began) * 1000))
                if self.metrics["early_ms"]:
                    self.metrics["anticipated"] = self.metrics.get("anticipated", 0) + 1
            self.metrics["provider"] = draft.provider
            return result or ""
        finally:
            draft.close()

    def dispatch_request(self, person, question, message, context, decision=""):
        uid = person.uid
        if uid != self.owner:
            return "일을 맡기려면 봇 주인이 직접 부탁해야 해."
        if not self.enabled or (message is None and not self.latest()):
            return ""
        private = message is not None and message.guild is None
        if message is None and (not self.together(uid) or self.people.get(uid) is not person):
            return ""
        channel = message.channel if message else self.room
        room = str(self.room.id) if not private and self.together(uid) else None
        guild = None if private else str(channel.guild.id)
        recent = [[heard[:400], said[:400]] for who, heard, said in context if who == "친구"][-4:] if room else []
        mid = str(message.id) if message else "voice-" + uuid.uuid4().hex
        files = [file.url for file in getattr(message, "attachments", [])]
        mentions = [str(u.id) for u in getattr(message, "mentions", [])]
        if room and not files:
            earlier = self.waiting(uid, question)
            if earlier:
                self.metrics["repeats"] = self.metrics.get("repeats", 0) + 1
                if not earlier.reminded and time.monotonic() - earlier.created >= 4:
                    earlier.reminded = True
                    return "아직 찾는 중이야." if re.search("검색|찾아", question) else "응, 아직 보고 있어."
                return ""
        if room:
            self.requests[mid] = Request(uid, room, Request.normalize(question), time.monotonic())
            if len(self.requests) > 128:
                self.requests.pop(next(iter(self.requests)))
        notify("turn", work=True, owner=str(self.owner), room=room, recent=recent, thread=isinstance(channel, discord.Thread),
               message=dict(id=mid, channel=str(channel.id), guild=guild, content=question, files=files,
                            author=dict(id=str(uid), name=person.name, bot=False), mentions=mentions,
                            at=message.created_at.isoformat() if message else discord.utils.utcnow().isoformat()))
        self.metrics["requests"] = self.metrics.get("requests", 0) + 1
        if room:
            ack = Dialogue.acknowledgement(decision, question) if decision else ""
            if ack:
                return ack
            self.history.append((uid, ("room", self.room.id), (person.name, question, "[작업 요청]")))
        return ""

    async def agent(self, person, question, message, pictures, context, start=None):
        channel = message.channel if message else self.room
        dm = bool(message and message.guild is None)
        if not dm and self.together(person.uid) and self.waiting(person.uid, question):
            return {"reply": self.dispatch_request(person, question, message, context)}
        if person.uid == self.owner and (dm or not self.together(person.uid)):
            return {"reply": self.dispatch_request(person, question, message, context)}
        if not self.dialogue.profiles() and person.uid == self.owner:
            return {"reply": self.dispatch_request(person, question, message, context)}
        key = uuid.uuid4().hex
        future = self.loop.create_future()
        self.turns[key] = future
        notify("turn", work=False, id=key, channel=str(channel.id), uid=str(person.uid), dm=dm)
        try:
            plan = await asyncio.wait_for(future, 0.15)
            if plan.get("skip"):
                return {}
            style, memory = plan["style"], plan["memory"]
        except asyncio.TimeoutError:
            style, memory = self.dialogue.preferences(person.uid, channel.id, dm)
        finally:
            self.turns.pop(key, None)
        uid = person.uid
        spoken = self.together(uid) and (message is None or message.guild is not None)
        camera = await self.observe(person, question, pictures) if spoken else "통화 밖"
        prompt = self.dialogue.prompt(question, context, style, memory, camera, spoken)
        reply, provider = await self.dialogue.answer(prompt, start if spoken else None)
        self.metrics["provider"] = provider
        if Dialogue.work(reply) or (not reply and uid == self.owner):
            return {"reply": self.dispatch_request(person, question, message, context, reply)}
        if not reply:
            self.status(error="대화 모델 연결을 확인해 주세요.")
            reply = "지금 답변 연결이 끊겼어. 잠시 뒤에 다시 불러 줘."
        if spoken:
            reply = self.dialogue.natural(reply, question, context)
        return {"reply": "" if reply.strip().lower() == "[pass]" else reply}

    def dismissed(self, data):
        item = self.requests.get(data.get("origin"))
        return bool(item and item.dismissed)

    def decline(self, data):
        notify("spoken", id=data["id"], ok=None if self.dismissed(data) else False)

    def in_call(self, data):
        return (self.enabled and not self.dismissed(data) and str(self.owner) == data["uid"] and self.together(self.owner)
                and str(self.room.id) == data["room"] and self.owner not in self.opted_out
                and time.time() < data["expires"])

    def resolve(self, data):
        if "room" in data:
            item = self.requests.get(data.get("origin"))
            if item:
                item.received = True
            if self.in_call(data) and len(self.results) < 6:
                self.results.append(data)
            else:
                self.decline(data)
            return
        future = self.turns.get(data.get("id"))
        if future and not future.done():
            future.set_result(data)

    async def reply(self, person, question, message, pictures, at):
        uid = person.uid
        private = message is not None and message.guild is None
        if time.monotonic() - at > 25:
            return
        if message is None and (self.people.get(uid) is not person or person.turn > at):
            return
        self.valid = lambda: True
        self.latest = (lambda: self.people.get(uid) is person and person.turn <= at) if message is None else (lambda: True)
        self.status("thinking")
        if not question:
            return
        if not self.allowed_video(uid) or private:
            pictures = []
        voice = not private and self.together(uid)
        scope = ("dm", uid) if private else ("room", self.room.id)
        context = self.memory(uid, scope, voice)
        if voice and message is None and self.dialogue.quiet(question, context):
            return
        compact = re.sub(r"[\s,.?!~]", "", question)
        camera_check = re.fullmatch(r"(?:메타몽아?)?(?:지금)?(?:나|카메라|내카메라|영상|화면|내화면|얼굴|내얼굴|내영상|내캠|캠)(?:가|이|는|좀)?(?:잘)?(?:안)?(?:보여|보이니|보여요|보이냐|보이세요|보임)", compact)
        screen = voice and self.want_screen(uid, question)
        if voice and not screen and self.allowed_video(uid):
            if not pictures and (camera_check or re.search("카메라|손|보여|영상|화면|이거|이게|봐", question)):
                for _ in range(15):
                    if person.glimpse(time.monotonic()) or not self.allowed_video(uid):
                        break
                    await asyncio.sleep(0.08)
            if self.allowed_video(uid):
                pictures = person.glimpse(time.monotonic()) or (pictures if time.monotonic() - at < 2.6 else [])
            else:
                pictures = []
        if screen and re.fullmatch(r"(?:메타몽아?)?(?:지금)?(?:내)?(?:공유한화면|공유화면|화면공유|화공)(?:이|가|는)?(?:잘)?(?:안)?(?:보여|보여요|보이니|보이냐|보임)", compact):
            camera_check = True
        args = (person.name,)
        player = phrases = None
        def begin(first):
            nonlocal player, phrases
            if Dialogue.work(first) or not voice or not self.together(uid) or not self.latest() or not self.valid():
                return
            if phrases:
                phrases.extend(first)
                return
            if player is not None:
                return
            phrases = Phrases(first)
            player = asyncio.create_task(self.say(uid, args, phrases, at))
        try:
            if voice and camera_check:
                if screen:
                    if not self.sharing(uid):
                        reply = "공유 화면은 아직 연결 안 됐어."
                    elif self.screen.picture is None:
                        reply = "맥에서 공유할 창을 고르면 보여."
                    else:
                        self.valid = lambda: self.sharing(uid) and self.screen.picture is not None
                        reply = "응, 공유한 창 보여."
                elif pictures:
                    epoch = person.video_epoch
                    self.valid = lambda: self.allowed_video(uid) and person.video_epoch == epoch
                    reply = "응, 보여."
                elif self.allowed_video(uid):
                    reply = "켠 건 보이는데 아직 화면이 안 와."
                else:
                    reply = "내 쪽에선 아직 꺼져 있어."
            elif (voice and uid == self.owner and Request.normalize(question) == "검색해봐"
                  and any(who == "친구" for who, _, _ in context)):
                reply = self.dispatch_request(person, question, message, context, "(work) 잠깐, 내가 찾아볼게.")
            elif voice and message is None and re.fullmatch(r"(?:메타몽아?)?(?:내말|내목소리|목소리|소리)?(?:잘)?(?:들려|들리니|들리냐|들려요)", compact):
                reply = "응, 잘 들려!"
            else:
                if voice and message is None:
                    prepared = await self.use_draft(person, question, context, at)
                    if prepared is not None:
                        if prepared:
                            self.history.append((uid, scope, (person.name, question, prepared)))
                        return
                plan = await self.agent(person, question, message, pictures, context, begin if voice else None)
                reply = plan.get("reply")
            if not reply or not self.latest():
                return
            if player:
                phrases.finish(reply)
                phrases = None
                reply = await player
            elif voice and self.together(uid):
                reply = await self.say(uid, args, reply, at)
            elif message is not None:
                await message.reply(reply, mention_author=False, allowed_mentions=discord.AllowedMentions.none())
            else:
                return
            if reply:
                self.history.append((uid, scope, (person.name, question, reply)))
        finally:
            if phrases:
                phrases.finish("")
            if player and not player.done():
                player.cancel()
                await asyncio.gather(player, return_exceptions=True)

    async def result(self, person, data):
        self.latest = lambda: self.in_call(data) and self.people.get(person.uid) is person
        self.valid = lambda: True
        self.status("thinking")
        try:
            if self.latest():
                line = await self.say(person.uid, (person.name,), data["reply"], time.monotonic(), data)
                if line:
                    self.history.append((person.uid, ("room", self.room.id), (person.name, "[작업 결과]", line)))
        finally:
            if not data.get("started"):
                self.decline(data)

    async def say(self, uid, args, reply, at, result_info=None):
        if isinstance(reply, Draft):
            speech, synthesis = reply.source, reply.synthesis
        else:
            speech = Speech()
            synthesis = self.inference(self.models.stream, speech, args, reply)
        done = asyncio.Event()
        failures = []
        def finished(error):
            if error:
                failures.append(error)
            self.loop.call_soon_threadsafe(done.set)
        try:
            while not speech.primed and not synthesis.done():
                await asyncio.sleep(0.005)
            if synthesis.done():
                line = await synthesis
                if not speech.started:
                    if not line or speech.cancelled or not self.together(uid) or not self.valid() or not self.latest():
                        return False
                    speech = Speech()
                    self.metrics["synthesis_retries"] = self.metrics.get("synthesis_retries", 0) + 1
                    synthesis = self.inference(self.models.stream, speech, args, line)
                    while not speech.primed and not synthesis.done():
                        await asyncio.sleep(0.005)
                    if synthesis.done():
                        await synthesis
                        if not speech.started:
                            return False
            if not self.together(uid):
                return False
            state = self.voice._connection
            for _ in range(100):
                if not state.dave_protocol_version or state.can_encrypt:
                    break
                await asyncio.sleep(0.04)
            if state.dave_protocol_version and not state.can_encrypt:
                raise RuntimeError("voice encryption pending")
            if not self.together(uid):
                return False
            while True:
                while self.recognizing or any(p.voiced for p in self.people.values()):
                    if not self.together(uid) or not self.latest() or time.monotonic() - at > 15:
                        return False
                    await asyncio.sleep(0.02)
                if not self.together(uid) or not self.valid() or not self.latest():
                    return False
                await self.voice.ws.speak()
                await asyncio.sleep(0.02)
                if not self.recognizing and not any(p.voiced for p in self.people.values()):
                    break
            if not self.together(uid) or not self.valid() or not self.latest():
                return False
            self.reply_ms = int((time.monotonic() - at) * 1000)
            self.status("speaking")
            self.voice.play(speech, after=finished, application="voip", signal_type="voice", bitrate=64, fec=True)
            if result_info is not None:
                result_info["started"] = True
                notify("spoken", id=result_info["id"], ok=True)
                self.metrics["spoken_results"] = self.metrics.get("spoken_results", 0) + 1
            await asyncio.wait_for(done.wait(), timeout=240)
            result = await synthesis
            if failures:
                raise failures[0]
            return result
        finally:
            self.metrics["underflows"] = speech.underflows
            speech.cleanup()
            if self.voice and self.voice.source is speech:
                self.voice.stop()

    def interrupt(self, uid, stop=False):
        if not self.active or self.active.done() or self.active.cancelling() or not self.voice:
            return
        if self.current != uid and not (stop and uid == self.owner):
            return
        if self.phase == "speaking" and self.following and self.room:
            previous, words, origin, _, _ = self.following
            if origin is None or origin.guild is not None:
                self.history.append((previous.uid, ("room", self.room.id), (previous.name, words, "[답변 도중 끊김]")))
        self.active.cancel()
        self.voice.stop()
        self.metrics["interrupted"] += 1

    async def recognize(self, person, audio, at, frames, preview=None):
        try:
            if preview:
                text = await preview
            elif self.listener:
                text = await self.listener.listen(audio)
            else:
                text = await self.inference(self.models.transcribe, audio)
            uid = person.uid
            if self.people.get(uid) is not person or time.monotonic() - at > 15 or at <= person.turn:
                return
            if self.draft and self.draft.person is person:
                if text and self.draft.matches(person, self.room, text):
                    self.draft.final_at = at
                else:
                    self.discard(uid)
            if not text:
                return
            command = re.sub(r"[\s!,.?~]+", "", text)
            if self.screen_command(uid, command):
                return
            if self.phase == "speaking" and self.dialogue.backchannel(text):
                return
            person.turn = at
            if uid == self.owner and command in ("나가", "메타몽나가", "음성방나가", "메타몽나가줘", "통화끊어"):
                await self.control("leave")
                return
            if command in ("기억지워", "내기억지워", "메타몽기억지워"):
                self.erase(uid)
                return
            stop, replace = self.redirect(uid, command)
            if stop or (self.waiting(uid, text) and self.phase == "speaking"):
                return
            if not replace and self.phase == "speaking" and self.active and self.voice:
                if self.current == uid and (len(command) >= 3 or command in ("아니", "왜", "뭐", "잠깐")):
                    self.interrupt(uid)
            if self.pending and self.pending[-1][0] is person and self.pending[-1][2] is None and at >= self.pending[-1][4]:
                text = (self.pending.pop()[1] + " " + text)[-400:]
            if not replace and self.active and not self.active.done() and self.phase == "thinking" and self.following:
                previous, words, origin, _, when = self.following
                if previous is person and origin is None and words != "[작업 결과]" and at > when and not self.active.cancelling():
                    self.active.cancel()
                    if at - when < 3.5:
                        text = (words + " " + text)[-400:]
            self.pending.append((person, text, None, frames, at))
        except Exception as exc:
            self.media_error("음성 인식", exc)

    async def tick(self):
        while not self.is_closed():
            await asyncio.sleep(0.02)
            if self.checking and time.monotonic() >= self.check_until:
                self.checking = False
            if self.checking:
                try:
                    self.diagnose()
                except Exception:
                    self.checking = False
            if self.voice and not self.voice.is_connected():
                if self.requested and self.is_ready() and not self.lock.locked():
                    self.status("reconnecting")
                    await asyncio.sleep(2)
                    if self.requested:
                        await self.connect_room(self.room)
                continue
            now = time.monotonic()
            if self.draft and (now - self.draft.began >= 5 or not self.together(self.draft.person.uid)
                               or self.draft.segment != self.draft.person.segment):
                self.discard()
            if self.screen.offered and not self.sharing(self.owner):
                self.screen.sync(False)
            if self.ready_models and self.vision_warm is None and now >= self.vision_retry and (self.screen.picture or any(self.allowed_video(u) for u in self.people)):
                self.vision_warm = asyncio.create_task(self.prepare_vision())
            for person in list(self.people.values()):
                if self.voice and self.allowed_video(person.uid):
                    try:
                        self.voice.refresh_camera(person, now)
                    except Exception as exc:
                        self.media_error("영상 갱신", exc)
                self.preview(person, now)
                audio = person.utterance(now)
                if audio:
                    self.metrics["utterances"] += 1
                    if len(self.recognizing) < 8:
                        frames = person.glimpse(now) if self.allowed_video(person.uid) else []
                        preview = person.preview if person.preview_at == person.spoke else None
                        person.preview = None
                        task = asyncio.create_task(self.recognize(person, audio, person.spoke, frames, preview))
                        self.recognizing.add(task)
                        task.add_done_callback(self.recognizing.discard)
            if self.active and self.active.done():
                job, self.active = self.active, None
                self.current = None
                self.following = None
                if not job.cancelled() and job.exception():
                    name = type(job.exception()).__name__
                    self.errors[name] = self.errors.get(name, 0) + 1
                    self.status("ready" if self.voice else "left", "응답 오류 " + name)
                    continue
            while self.results and not self.in_call(self.results[0]):
                self.decline(self.results.popleft())
            if not self.active and self.results and not self.pending:
                result = self.results.popleft()
                who = self.people.get(self.owner)
                if who:
                    self.current = who.uid
                    self.following = (who, "[작업 결과]", None, [], time.monotonic())
                    self.active = asyncio.create_task(self.result(who, result))
                else:
                    self.decline(result)
            if not self.active and self.pending:
                self.current = self.pending[0][0].uid
                self.following = self.pending.popleft()
                self.active = asyncio.create_task(self.reply(*self.following))
            if not self.active and not self.lock.locked() and self.phase in ("speaking", "thinking", "ready", "hearing"):
                self.status(("hearing" if any(p.voiced >= 5 for p in self.people.values()) else "ready") if self.voice else "left")

    async def close(self):
        task = self.draft.task if self.draft else None
        self.discard()
        if task:
            await asyncio.gather(task, return_exceptions=True)
        self.screen.sync(False)
        if self.vision_warm:
            self.vision_warm.cancel()
        for task in self.recognizing:
            task.cancel()
        if self.work:
            self.work.cancel()
        if self.active:
            self.active.cancel()
            await asyncio.gather(self.active, return_exceptions=True)
        await self.dialogue.close()
        await self.ahead.close()
        if self.listener:
            await self.listener.close()
        await super().close()
        self.pool.shutdown(wait=False, cancel_futures=True)


async def main():
    config = json.loads(sys.stdin.readline())
    client = Lab(config["enabled"])
    reader = asyncio.StreamReader()
    await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    async with client:
        bot = asyncio.create_task(client.start(config.pop("token")))
        while not bot.done():
            cmd = asyncio.create_task(reader.readline())
            await asyncio.wait([cmd, bot], return_when=asyncio.FIRST_COMPLETED)
            if bot.done():
                cmd.cancel()
                await bot
                break
            if not cmd.result():
                break
            command = cmd.result().decode().strip()
            if command.startswith("{"):
                client.resolve(json.loads(command))
            else:
                await client.control(command)


if __name__ == "__main__":
    asyncio.run(main())
