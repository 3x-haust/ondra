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

from lab_camera import Camera, camera_question, camera_view, direction, outdated, pause_requested
from lab_computer import Computer, FinalSpeech, VoiceCommand
from lab_dialog import Dialogue, PublicLookup, TurnTaking
from lab_presence import Presence, read_action
from lab_media import Listener, Models, Participant, Phrases, Speech, View, WindowShare, audioop, discord, scene_changed, unseal, video_types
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


@dataclass(frozen=True)
class Overlap:
    task: asyncio.Task
    room: object
    source: Speech
    profile: dict | None
    asked: str
    spoken: str
    saying: str


@dataclass(frozen=True)
class CallChoice:
    prompt: str
    answer: str
    provider: str
    version: int
    profile: dict | None


class Draft:
    def __init__(self, person, room, text, context):
        self.person = person
        self.segment = person.segment
        self.room = room
        self.text = text
        self.context = context
        self.began = time.monotonic()
        self.clock = Dialogue.clock()
        self.final_at = None
        self.valid = lambda: True
        self.ready = asyncio.Event()
        self.source = Speech()
        self.task = self.synthesis = self.phrases = None
        self.provider = ""
        self.work = ""
        self.choice = None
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
                and self.clock == Dialogue.clock()
                and self.key(text) == self.key(self.text) and time.monotonic() - self.began < 5 and self.valid())

    def synthesize(self, lab, words):
        if self.closed or self.synthesis or not words or not self.valid():
            return
        self.synthesis = lab.inference(lab.models.stream, self.source, (self.person.name,), words)
        self.synthesis.add_done_callback(lambda t: None if t.cancelled() else t.exception())
        self.ready.set()

    async def run(self, lab):
        def begin(line):
            if Dialogue.work(line) or Dialogue.call(line):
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
            prompt = lab.dialogue.prompt(self.text, self.context, style, memory, camera, True,
                                         ways=lab.dialogue.ways(), call=lab.methods(self.person, FinalSpeech(self.text), None))
            version, profile = lab.presence.version, lab.ahead.profile
            answer, self.provider = await lab.ahead.answer(prompt, begin)
            if not answer or self.closed:
                return
            if Dialogue.call(answer):
                if not lab.has_visual_input(self.person, self.text):
                    self.choice = CallChoice(prompt, answer, self.provider, version, profile)
                return
            if Dialogue.work(answer):
                if "work" in lab.call_tools()["tools"] and not lab.has_visual_input(self.person, self.text):
                    self.work = answer
                return
            reply = lab.dialogue.spoken(answer)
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
    uid: int | str
    room: str
    key: str
    created: float
    dismissed: bool = False
    received: bool = False
    lookup: asyncio.Task | None = None

    def dismiss(self):
        self.dismissed = True
        task, self.lookup = self.lookup, None
        if task and not task.done():
            task.cancel()

    @staticmethod
    def normalize(question):
        text = re.sub(r"[\s,.?!~。…]+", "", question).casefold()
        text = re.sub(r"[ㅋㅎㄱ]+$", "", text)
        if re.fullmatch(r"(?:(?:네가|너가|직접|좀|그거|그러면|그럼|니가)*(?:검색해|찾아|알아)(?:봐|봐줘|줘|보고|보자|보라고|봐봐)){1,3}", text):
            return "검색해봐"
        return text


class Lab(discord.Client):
    def __init__(self, enabled, images=False, computer=False, profile=None, camera=False):
        intents = discord.Intents(guilds=True, voice_states=True, messages=True)
        super().__init__(intents=intents, max_messages=None)
        self.development = os.getenv("ONDRA_CALL_LAB") == "1"
        self.enabled = enabled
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
        self.dialogue = Dialogue(profile)
        self.presence = Presence(self)
        self.actions = set()
        self.ahead = Dialogue(profile)
        self.turn_taking = TurnTaking(profile)
        self.camera = Camera(camera, profile)
        self.images = images is True
        self.computer = computer is True
        self.controlling = False
        self.draft = None
        self.listener = None
        self.following = None
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.screen = WindowShare()
        self.valid = lambda: True
        self.latest = lambda: True
        self.warmed = False
        self.warming = None
        self.plain = False
        self.work = None
        self.metrics = dict(udp=0, pcm=0, peak=0, audible=0, incoming=0, decoded=0, chat=0, utterances=0, interrupted=0)
        self.metrics.update(offers=0, video_packets=0, images=0, partials=0, drafts=0, reused=0, early_ms=0)
        self.checking = os.getenv("ONDRA_CALL_CHECK") == "1"
        self.checked = 0
        self.check_until = time.monotonic() + 300

    async def setup_hook(self):
        if self.development and self.user.id != 1582231332329754699:
            raise ValueError("unexpected development bot")
        self.owner = self.application.owner.id
        flags = self.application_flags
        self.plain = flags.gateway_message_content or flags.gateway_message_content_limited
        self._connection._intents.message_content = self.plain
        self.work = asyncio.create_task(self.tick())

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
        if camera_question(text) or ("캠" in text and "화면" not in text):
            return False
        explicit = re.search(r"(?:화면\s*공유|공유\s*화면|화공|공유한\s*창)", text)
        if explicit or "화면" in text:
            return self.sharing(uid) or bool(explicit)
        if self.allowed_video(uid) and (direction(text) or self.camera.active(self, self.people.get(uid))):
            return False
        return self.sharing(uid) and self.screen.picture is not None

    @staticmethod
    def visual(text):
        compact = re.sub(r"[\s,.!?~]+", "", text)
        if re.search(r"(?:보지|보내지|찍지|올리지|분석하지|전송하지)마|(?:카메라|화면|캠)(?:꺼|끄|끊)", compact):
            return False
        if re.search(r"화면|공유한?창|화공|웹캠|내캠|카메라|내얼굴|내영상|손가락|손동작|몸짓|제스처", compact) or direction(text):
            return True
        if re.search(r"검색|찾아|알아봐|커밋|날씨|뉴스|일정|저장소|리서치|배포|코드|파일", compact):
            return False
        return bool(re.search(
            r"^(?:지금)?나(?:는|도)?(?:잘)?(?:안)?보(?:여|이)|무슨색|어떤색|색깔|어떻게생|몇개보|뭐가?보[여이일는]|(?:내가|나지금)(?:뭐|어디|무엇)|"
            r"(?:이거|이건|이게|저거|저건|저게|여기|이렇게)(?:지금|좀|는|가|잘|어떻게)*(?:뭐|뭔|보|봐|어때|어디|맞혀|맞춰)|"
            r"(?:방금|지금|아까).{0,8}(?:바뀌|변했|달라졌|흔들|움직|동작)|(?:내|이)손|^캠(?:에|좀|보|봐)", compact))

    @staticmethod
    def motion(text):
        return bool(re.search(r"움직|달라|바뀌|변했|변화|몸짓|동작|흔들|몇\s*번|방금|아까|했어|했게|중이|뭐\s*하[고는]|어떻게|따라|제스처", text))

    def has_visual_input(self, person, question):
        if self.visual(question):
            return self.sharing(person.uid) if self.want_screen(person.uid, question) else self.allowed_video(person.uid)
        return self.camera.active(self, person) and not re.search(
            r"검색|찾아|커밋|뉴스|파일|날씨|저장소|코드|일정|컴퓨터|리서치|보지\s*마|보내지\s*마|전송하지\s*마|꺼\s*줘", question)

    def direct_view(self, person, screen=False):
        if not (self.enabled and person.uid == self.owner and self.people.get(person.uid) is person and self.together(person.uid)):
            return False
        if person.uid in self.opted_out:
            return False
        if not screen and self.camera.paused:
            return False
        if not screen and self.camera.enabled:
            return self.camera.active(self, person)
        return self.images

    async def observe(self, person, question, pictures, draft=None, direct=False):
        uid = person.uid
        screen = self.want_screen(uid, question)
        active = (lambda: self.sharing(uid)) if screen else (lambda: self.allowed_video(uid))
        if draft and self.visual(question):
            connected = active()
            draft.valid = lambda: active() == connected and screen == self.want_screen(uid, question)
        if not active():
            return "공유 화면 연결 안 됨" if screen else "카메라 꺼짐"
        label = "선택한 공유 창" if screen else "카메라"
        if not self.has_visual_input(person, question):
            return label + " 연결됨"
        if screen:
            if self.screen.picture is None and self.screen.task and not draft:
                await self.screen.wait_frame()
            pictures = [self.screen.picture] if self.screen.picture is not None else []
            rev = self.screen.revision
        else:
            pictures = person.glimpse(time.monotonic())
            rev = person.video_epoch
        if not pictures:
            if draft:
                draft.valid = lambda: False
            return label + " 영상 미수신"
        if not screen and not self.motion(question):
            pictures = pictures[-1:]
        sample = pictures[-1]
        live = not screen and self.camera.active(self, person)
        motion = not screen and self.motion(question) and len(pictures) > 1

        def fresh():
            if not active() or self.people.get(uid) is not person or screen != self.want_screen(uid, question):
                return False
            if screen:
                return rev == self.screen.revision and sample is self.screen.picture
            latest = person.latest_frame(time.monotonic())
            if person.video_epoch != rev or latest is None:
                return False
            if live and not draft:
                return motion or not outdated(sample, person, time.monotonic())
            return not scene_changed(sample, latest)

        if draft:
            draft.valid = fresh
        if direct and not draft and self.direct_view(person, screen) and fresh():
            self.valid = lambda: self.direct_view(person, screen) and self.latest() and fresh()
            if screen:
                return View(label, pictures, self.valid)
            return camera_view(pictures, question, self.valid, live, person.mirror)
        return label + " 이미지 전송 꺼짐"

    def media_error(self, kind, exc):
        count = self.errors.get(kind, 0) + 1
        self.errors[kind] = count
        if count == 30:
            self.status(error=f"{kind} 수신 오류 ({type(exc).__name__})")

    def diagnose(self):
        if not self.checking or time.monotonic() - self.checked < 0.7:
            return
        self.checked = time.monotonic()
        if not self.voice:
            target = self.presence.target(None)
            me = target.guild.me if target else None
            permissions = target.permissions_for(me) if me else None
            self.write_stats(dict(phase=self.phase, joined=False, model=self.ready_models, live_camera=self.camera.enabled,
                                  plain=self.plain, owner_in_voice=target is not None,
                                  bot_role=bool(target and target.guild.self_role),
                                  connect=bool(permissions and permissions.view_channel and permissions.connect),
                                  speak=bool(permissions and permissions.speak),
                                  computer=self.computer, images_enabled=self.images, camera_active=False,
                                  primary=(self.dialogue.profile or {}).get("model", "").partition("/")[0]))
            return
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
                     video=self.voice.video, errors=self.errors, live_camera=self.camera.enabled,
                     computer=self.computer, images_enabled=self.images, camera_active=self.camera.active(self, self.people.get(self.owner)),
                     camera_error=self.camera.failed, primary=self.dialogue.selected[1].partition("/")[0] if self.dialogue.selected else None)
        self.write_stats(dict(stats, joined=True))

    @staticmethod
    def write_stats(stats):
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
        watching = self.camera.active(self, self.people.get(self.owner))
        state = dict(phase=self.phase, joined=joined, room=self.room.name if self.room else "",
                     cameraLive=watching and self.camera.seen > 0 and not self.camera.failed,
                     cameraError=watching and self.camera.failed,
                     latency=self.reply_ms, ready=self.ready_models, people=len(self.people), plain=self.plain,
                     cameras=sum(self.allowed_video(u) for u in self.people),
                     frames=sum(now - p.last_frame < 3 for p in self.people.values()) + int(self.screen.picture is not None), error=error)
        if state != self.last:
            notify("call", **state)
            self.last = state

    async def on_ready(self):
        notify("ready", id=str(self.user.id), name=self.user.name)
        await self.available()

    async def available(self):
        if self.voice and self.voice.is_connected():
            await self.sync_people()
            self.status("ready")
            self.presence.event("resumed")
        elif not self.lock.locked():
            self.status("waiting")

    async def on_resumed(self):
        notify("resumed")
        await self.available()

    async def on_disconnect(self):
        notify("reconnecting")
        self.presence.invalidate()
        self.status("reconnecting")

    def remove(self, uid):
        self.stop_lookups(uid)
        self.discard(uid)
        person = self.people.pop(uid, None)
        if not person:
            return
        if person.preview and not person.preview.done():
            person.preview.cancel()
        self.pending = deque((job for job in self.pending if job[0] is not person), maxlen=10)
        if self.active and self.current == uid and self.active is not asyncio.current_task():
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
        self.camera.bind(self, self.people.get(self.owner))
        self.screen.sync(self.sharing(self.owner))
        await self.voice.subscribe()
        self.status()

    async def on_voice_state_update(self, member, before, after):
        if not self.room or member.guild != self.room.guild:
            return
        if member.id == self.user.id:
            if self.voice and after.channel != self.room and not self.lock.locked():
                await self.leave()
            return
        was_here = before.channel == self.room
        here = after.channel == self.room
        if not (was_here or here):
            return
        if was_here and not here:
            self.opted.discard(member.id)
            self.opted_out.discard(member.id)
            if self.voice:
                self.voice.forget(member.id)
        if was_here != here:
            self.presence.event("arrived" if here else "departed", actor="owner" if member.id == self.owner
                                else "bot" if member.bot else "human")
        await self.sync_people()

    async def connect_room(self, target):
        async with self.lock:
            if not self.enabled or not target or self.owner not in target.voice_states:
                self.status("missing")
                return
            self.room = target
            if self.voice and self.voice.is_connected() and self.voice.channel == self.room:
                await self.sync_people()
                self.status("ready")
                return
            self.status("joining")
            self.start_warming()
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
                    return
                except Exception as exc:
                    self.voice = None
                    self.status("failed" if cls is AudioVoice else "joining", type(exc).__name__)
            self.room = None
            await self.release_audio()

    def start_warming(self):
        if not self.warmed:
            self.warmed = True
            self.warming = asyncio.create_task(self.warm())

    async def warm(self):
        try:
            if self.listener is None:
                self.listener = Listener()
            self.ahead.engine = self.camera.viewer.engine = self.dialogue.engine
            await asyncio.gather(self.listener.listen(b""), self.dialogue.warm(), self.ahead.warm(), self.inference(self.models.warm))
            self.ready_models = True
            self.status()
        except Exception as exc:
            self.warmed = False
            self.status(error="모델 로드 오류 " + type(exc).__name__)

    async def leave(self):
        async with self.lock:
            self.presence.invalidate()
            self.screen.sync(False)
            self.camera.reset()
            self.camera.paused = False
            voice, self.voice = self.voice, None
            self.room = None
            for uid in list(self.people):
                self.remove(uid)
            self.opted.clear()
            self.opted_out.clear()
            self.pending.clear()
            if not self.enabled:
                self.history.clear()
            try:
                if voice:
                    voice.stop()
                    await voice.disconnect(force=True)
            finally:
                await self.release_audio()
                self.status("left")

    async def release_audio(self):
        self.warmed = self.ready_models = False
        pending = set(self.recognizing)
        if self.warming:
            pending.add(self.warming)
            self.warming = None
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        await self.turn_taking.close()
        if self.listener:
            await self.listener.close()
            self.listener = None
        self.models = Models()

    async def control(self, action):
        if action == "disable":
            self.enabled = False
        if action in ("disable", "leave"):
            await self.leave()

    async def use_call_tool(self, data):
        ok = False
        try:
            ok = await self.presence.use(data["message"], data["callTool"], data.get("seconds"))
        finally:
            notify("callResult", id=data["id"], ok=ok)

    def message_targets(self, message):
        content = message.content
        mentions = [str(user.id) for user in message.mentions]
        bot = str(self.user.id)
        for role in getattr(message, "role_mentions", ()):
            tag = f"<@&{role.id}>"
            if getattr(role.tags, "bot_id", None) == self.user.id and tag in content:
                content = content.replace(tag, f"<@{bot}>")
                if bot not in mentions:
                    mentions.append(bot)
        return content, mentions

    def addressed(self, content):
        tag = rf"<@!?{self.user.id}>"
        named = r"^\s*@?(?:메타몽\s*실험|온드라|" + re.escape(self.user.name) + r")(?:아|이|야)?[ ,.!?~]*"
        called = bool(re.search(tag, content) or re.match(named, content))
        text = re.sub(named, "", re.sub(tag, "", content)).strip()
        return called, text

    def together(self, uid):
        return bool(self.voice and self.voice.is_connected() and self.room and
                    self.voice.channel == self.room and uid in self.room.voice_states)

    def personal(self, member):
        return self.people.get(member.id) or Participant(member.id, member.display_name[:32])

    def memory(self, uid, key, shared, finishing=None):
        recent = [(user, turn) for user, scope, turn in self.history if scope == key and (user == uid or shared)]
        if finishing:
            recent.append((uid, finishing))
        prior = [(user, turn) for user, turn in recent[:-6] if user == uid][-2:]
        names = {uid: "친구"}
        return [(names.setdefault(user, f"친구{len(names) + 1}"), text, answer)
                for user, (_, text, answer) in prior + recent[-6:]]

    def erase(self, uid):
        self.discard(uid)
        for item in self.requests.values():
            if item.uid == uid:
                item.key = ""
                item.dismiss()
        self.history = deque((turn for turn in self.history if turn[0] != uid), maxlen=48)
        self.pending = deque((job for job in self.pending if job[0].uid != uid), maxlen=10)
        if self.active and self.current == uid and self.active is not asyncio.current_task():
            self.active.cancel()
            if self.voice:
                self.voice.stop()

    async def on_interaction(self, interaction):
        if not self.enabled or (self.development and interaction.user.id != self.owner) or interaction.type.value not in (2, 3, 5):
            return
        if self.development and interaction.guild_id and (not self.room or interaction.guild_id != self.room.guild.id):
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

    def redirect(self, uid, command, overlapping=False):
        stop = bool(re.fullmatch(r"(?:메타몽아?|온드라야?|아니|야)?(?:컴퓨터(?:유즈|조작)?)?(?:멈춰|말그만|그만|잠깐만?|그만말해|그만읽어|조용히해|그만해|내말좀들어|말하지마|읽지마)(?:봐|줘)?", command))
        replace = not overlapping and bool(re.match(r"^(?:메타몽아?)?(?:아니|아|어|야)?(?:그거말고|그게아니라|잠깐|아니말고|됐고|멈추고|그만하고|다른거)", command))
        if stop or replace:
            if uid == self.owner:
                self.camera.request = ""
                self.camera.pending = None
                if stop and self.camera.task and not self.camera.task.done():
                    self.camera.task.cancel()
            for item in self.requests.values():
                if item.uid == uid and self.room and item.room == str(self.room.id):
                    item.dismiss()
            self.discard(uid)
            self.pending = deque((job for job in self.pending if job[0].uid != uid or
                                  (job[2] is not None and job[2].guild is None)), maxlen=10)
            if not self.following or self.following[2] is None or self.following[2].guild is not None:
                self.interrupt(uid, stop=stop)
        return stop, replace

    async def speak_mention(self, message, question):
        uid = message.author.id
        room, voice = self.room, self.voice
        person = self.people.get(uid)
        if (not room or message.guild != room.guild or not person or not self.together(uid)
                or uid in self.opted_out or self.lock.locked() or not self.dialogue.profiles()
                or isinstance(message.channel, (discord.VoiceChannel, discord.StageChannel))
                or (isinstance(message.channel, discord.Thread) and message.channel.is_private())):
            return False
        mid = str(message.id)
        if mid in self.requests:
            return True
        version = self.presence.version
        at = time.monotonic()

        def current():
            return (self.enabled and self.owner == uid and self.room is room and self.voice is voice
                    and self.people.get(uid) is person and uid not in self.opted_out and self.together(uid)
                    and self.presence.version == version and not self.lock.locked())

        plan = await self.plan(person, room, False)
        if not plan or not current():
            return False
        style, memory = plan
        context = self.memory(uid, ("room", room.id), True)
        call = dict(self.presence.state(), input="discord_text", tools=["say", "pass"])
        if PublicLookup.extension():
            call["tools"].append("lookup")
        ways = self.dialogue.ways()
        prompt = self.dialogue.prompt(question, context, style, memory, "", True, ways=ways, call=call)
        try:
            async with asyncio.timeout(10):
                answer, provider = await self.dialogue.answer(prompt)
        except (TimeoutError, OSError, ValueError):
            return False
        line, raw = Dialogue.split_call(answer)
        action = read_action(raw) if raw else None
        if Dialogue.call(answer):
            if not action or action["kind"] != "lookup" or "lookup" not in call["tools"]:
                return False
        elif not Dialogue.spoken(line) or Dialogue.work(line):
            return False
        if not current() or mid in self.requests or ways != self.dialogue.ways():
            return True
        if action and not self.start_lookup(person, question, action["query"], style, version=version):
            return True
        request = self.track_request(mid, uid, str(room.id), question)
        if line:
            self.results.append(dict(id=mid, origin=mid, uid=str(uid), room=request.room, reply=line, question=question,
                                     version=version, at=at, expires=time.time() + 25, internal=True))
        else:
            request.received = True
        self.metrics["provider"] = provider
        self.metrics["chat"] += 1
        return True

    async def on_message(self, message):
        if not self.enabled or message.author.bot:
            return
        member = message.author
        uid = member.id
        owner = uid == self.owner
        content, mentions = self.message_targets(message)
        called, text = self.addressed(content)
        if not text and not called and not getattr(message, "attachments", None):
            return
        command = re.sub(r"[\s!,.?~]+", "", text)
        direct = not message.guild
        if not self.voice or message.channel != self.room:
            if (owner and not direct and called and str(self.user.id) in mentions and not message.mention_everyone
                    and not getattr(message, "attachments", None) and 0 < len(text) <= 400 and not text.startswith("/")
                    and await self.speak_mention(message, text)):
                return
            reply = getattr(message, "reference", None)
            author = getattr(getattr(reply, "resolved", None), "author", None)
            notify("message", message=dict(
                id=str(message.id), channel=str(message.channel.id), guild=str(message.guild.id) if message.guild else None,
                author=dict(id=str(uid), name=member.display_name, bot=False), content=content,
                files=[item.url for item in getattr(message, "attachments", [])], mentions=mentions,
                reply_to=str(author.id) if author else None, reply_msg=str(reply.message_id) if reply and reply.message_id else None,
                at=message.created_at.isoformat(), voice=self.presence.offer_for(message, mentions) if owner else None))
            return
        if direct:
            if not owner:
                return
        else:
            if not self.room or message.guild != self.room.guild:
                return
            if not called and (message.mentions or message.role_mentions or message.mention_everyone):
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
        if text.startswith("/"):
            return
        if together:
            overlap = self.overlap(self.people[uid]) if uid in self.people else None
            stop, replace = self.redirect(uid, command, bool(overlap))
            if stop or replace:
                if uid in self.people:
                    self.people[uid].turn = time.monotonic()
                if stop:
                    return
            if self.waiting(uid, text) and self.phase == "speaking":
                return
            if overlap and not getattr(message, "attachments", None):
                if not await self.take_turn(self.people[uid], text, time.monotonic(), overlap, typed=True):
                    return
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
        if pause_requested(text):
            self.discard(person.uid)
            return
        if text and (not ending or text.rstrip(".。?？!~ ").endswith("했")):
            text = Draft.forecast(text)
        if self.draft:
            if self.draft.person is not person or self.draft.matches(person, self.room, text):
                return
            self.discard()
        if not text or self.active or self.pending or self.recognizing or not self.together(person.uid) or Request.normalize(text) == "검색해봐":
            return
        if self.has_visual_input(person, text) and self.direct_view(person, self.want_screen(person.uid, text)):
            return
        if any(p is not person and p.voiced >= 6 for p in self.people.values()):
            return
        if person.attempts >= 2 or self.ahead.lock.locked():
            return
        key = Draft.key(text)
        stable = person.partial_text == key
        person.partial_text = key
        compact = re.sub(r"[\s,.?!~？]", "", text)
        if len(compact) < 4:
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

    def prepare_next(self):
        if (not self.pending or self.draft or not self.active or self.active.done() or self.active.cancelling()
                or self.phase != "speaking" or self.recognizing or not self.following or self.controlling):
            return
        source = getattr(self.voice, "source", None)
        if (not isinstance(source, Speech) or source.cancelled or not source.complete
                or source.audio.qsize() > 205 or source.prepared):
            return
        person, text, message, _, at = self.pending[0]
        prior, words, origin, _, _ = self.following
        if (prior is not person or person.uid != self.owner or origin and origin.guild is None
                or message or not isinstance(text, FinalSpeech) or self.people.get(person.uid) is not person
                or person.turn != at or not self.together(person.uid) or person.voiced or self.ahead.lock.locked()
                or self.has_visual_input(person, text) or pause_requested(text) or not self.dialogue.profiles()):
            return
        source.prepared = True
        context = self.memory(person.uid, ("room", self.room.id), True, (person.name, words, source.complete))
        draft = self.draft = Draft(person, self.room, text, context)
        draft.final_at = at
        self.metrics["followups"] = self.metrics.get("followups", 0) + 1
        draft.task = asyncio.create_task(draft.run(self))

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
            if draft.choice and isinstance(question, FinalSpeech) and question == draft.text:
                return draft.choice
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

    def track_request(self, mid, uid, room, question):
        item = Request(uid, room, Request.normalize(question), time.monotonic())
        self.requests[mid] = item
        if len(self.requests) > 128:
            self.requests.pop(next(iter(self.requests))).dismiss()
        return item

    def stop_lookups(self, uid):
        for item in self.requests.values():
            if item.uid == uid and item.lookup:
                item.dismiss()

    def start_lookup(self, person, question, query, style, *, version=None):
        uid = person.uid
        room = self.room
        profile = self.dialogue.profile
        valid = self.latest() and self.valid() if version is None else self.presence.version == version
        if (not self.enabled or uid != self.owner or not room or not self.together(uid) or self.people.get(uid) is not person
                or not PublicLookup.extension() or not Dialogue.public_query(query)
                or not valid or uid in self.opted_out or self.waiting(uid, question)):
            return False
        mid = "search-" + uuid.uuid4().hex
        request = self.track_request(mid, uid, str(room.id), question)
        worker = PublicLookup(profile)
        worker.engine = self.dialogue.engine

        def current():
            return (self.enabled and self.room is room and self.people.get(uid) is person and self.together(uid)
                    and self.owner == uid and uid not in self.opted_out and self.dialogue.profile == profile
                    and (version is None or self.presence.version == version)
                    and self.requests.get(mid) is request and not request.dismissed)

        def enqueue(words):
            if not current():
                return
            self.results.append(dict(id=mid, origin=mid, uid=str(uid), room=request.room, reply=words,
                                     expires=time.time() + 30, internal=True, version=version))

        async def lookup():
            if not current():
                request.dismissed = True
                request.lookup = None
                return
            phrases = None
            result = ""

            def begin(first):
                nonlocal phrases
                if current() and not phrases:
                    phrases = Phrases(first)
                    enqueue(phrases)

            try:
                result = await worker.run(query, question, style, current, begin)
            except Exception as exc:
                self.media_error("검색", exc)
            finally:
                if phrases:
                    phrases.finish(result)
            if not current():
                request.dismissed = True
                request.lookup = None
            elif not phrases:
                enqueue(result or "검색 결과를 확인하지 못했어.")

        task = request.lookup = asyncio.create_task(lookup())
        self.actions.add(task)
        task.add_done_callback(self.actions.discard)
        self.metrics["lookups"] = self.metrics.get("lookups", 0) + 1
        return True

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
        mentions = self.message_targets(message)[1] if message else []
        if room and not files:
            earlier = self.waiting(uid, question)
            if earlier:
                self.metrics["repeats"] = self.metrics.get("repeats", 0) + 1
                return ""
        if room:
            self.track_request(mid, uid, room, question)
        voice = self.presence.offer_for(message, mentions) if message else self.presence.offer_call(mid, channel.guild, False)
        notify("turn", work=True, owner=str(self.owner), room=room, recent=recent, thread=isinstance(channel, discord.Thread),
               message=dict(id=mid, channel=str(channel.id), guild=guild, content=question, files=files,
                            author=dict(id=str(uid), name=person.name, bot=False), mentions=mentions, voice=voice,
                            at=message.created_at.isoformat() if message else discord.utils.utcnow().isoformat()))
        self.metrics["requests"] = self.metrics.get("requests", 0) + 1
        if room:
            ack = Dialogue.acknowledgement(decision)
            if ack:
                return ack
            self.history.append((uid, ("room", self.room.id), (person.name, question, "[작업 요청]")))
        return ""

    async def agent(self, person, question, message, pictures, context, start=None, choice=None):
        channel = message.channel if message else self.room
        dm = bool(message and message.guild is None)
        if message is None and person.uid == self.owner and not self.dialogue.profiles():
            self.status(error="통화 모델을 다시 선택해 주세요.")
            return {"reply": "통화 모델을 다시 골라 줘."}
        if not dm and self.together(person.uid) and self.waiting(person.uid, question):
            self.metrics["repeats"] = self.metrics.get("repeats", 0) + 1
            return {}
        if person.uid == self.owner and (dm or not self.together(person.uid)):
            return {"reply": self.dispatch_request(person, question, message, context)}
        visual = self.has_visual_input(person, question)
        if message is not None and not visual and person.uid == self.owner and not self.dialogue.profiles():
            return {"reply": self.dispatch_request(person, question, message, context)}
        plan = await self.plan(person, channel, dm)
        if plan is None:
            return {}
        style, memory = plan
        return await self.respond(person, question, message, pictures, context, start, visual, style, memory, choice)

    async def plan(self, person, channel, dm):
        key = uuid.uuid4().hex
        future = self.loop.create_future()
        self.turns[key] = future
        notify("turn", work=False, id=key, channel=str(channel.id), uid=str(person.uid), dm=dm)
        try:
            plan = await asyncio.wait_for(future, 0.15)
            if plan.get("skip"):
                return None
            return plan["style"], plan["memory"]
        except asyncio.TimeoutError:
            return self.dialogue.preferences(person.uid, channel.id, dm)
        finally:
            self.turns.pop(key, None)

    def call_tools(self):
        return dict(self.presence.state(), tools=["leave", "check", "work"])

    def methods(self, person, question, message):
        if self.owner != person.uid or not self.together(person.uid):
            return None
        call = self.call_tools()
        if PublicLookup.extension():
            call["tools"].append("lookup")
        if any(item.uid == person.uid and item.lookup and not item.dismissed and not item.received
               and item.room == str(self.room.id) for item in self.requests.values()):
            call["tools"].append("cancel_lookup")
        if self.computer and message is None and isinstance(question, FinalSpeech) and 0 < len(question) <= 350:
            call["tools"].append("computer")
        if self.camera.available(self, person):
            call["tools"].append("resume" if self.camera.paused else "pause")
            if self.camera.active(self, person):
                call["tools"].append("follow")
            call["watching"] = bool(self.camera.request)
        return call

    async def perform(self, plan, person, question, message, at):
        action = plan.get("action")
        if not action or not self.latest() or not self.valid() or plan["version"] != self.presence.version:
            return
        methods = self.methods(person, question, message)
        if not methods or action["kind"] not in methods["tools"] or self.people.get(person.uid) is not person:
            return
        if action["kind"] == "computer":
            self.controlling = True
            try:
                await self.run_computer(person, VoiceCommand(str(question)), at)
            finally:
                self.controlling = False
        elif action["kind"] in ("follow", "pause", "resume"):
            self.camera.change(self, person, action["kind"], question)
        else:
            await self.call_action(action, plan["version"])

    async def call_action(self, action, version):
        return await self.presence.act(action, version)

    async def respond(self, person, question, message, pictures, context, start, visual, style, memory, choice=None):
        uid = person.uid
        spoken = self.together(uid) and (message is None or message.guild is not None)
        version = self.presence.version
        ways = self.dialogue.ways()
        tools = self.methods(person, question, message) if spoken else None

        def prompt(camera):
            return self.dialogue.prompt(question, context, style, memory, camera, spoken, ways=ways, call=tools)

        reply = provider = ""
        direct = spoken and (message is None or message.channel.id == self.room.id)
        for attempt in range(2):
            self.valid = lambda: True
            camera = await self.observe(person, question, pictures, direct=direct) if spoken else "통화 밖"
            if not isinstance(camera, View):
                if visual and self.visual(question) and not (tools and "resume" in tools["tools"]):
                    if "꺼짐" in camera:
                        return {"reply": "지금은 사진 공유가 꺼져 있어서 볼 수 없어."}
                    return {"reply": "아직 영상이 안 들어왔어."}
                request = prompt(camera)
                if (choice and message is None and isinstance(question, FinalSpeech) and not visual
                        and choice.version == version and choice.profile == self.dialogue.profile and choice.prompt == request):
                    reply, provider = choice.answer, choice.provider
                    self.metrics["reused"] += 1
                else:
                    reply, provider = await self.dialogue.answer(request, start if spoken else None)
                break
            visual = True
            started = False

            def begin(line):
                nonlocal started
                if start and camera.valid():
                    started = True
                    start(line)

            label = camera.label + " 첨부"
            if camera.live:
                label += self.camera.context(time.monotonic())
                self.camera.not_before = time.monotonic() + 4
                self.camera.sample = camera.pictures[-1]
            reply, provider = await self.dialogue.answer(prompt(label), begin if start else None, view=camera)
            if not camera.valid():
                if started or not self.latest() or not self.direct_view(person, camera.label == "선택한 공유 창"):
                    return {"reply": ""}
                if attempt:
                    self.valid = lambda: True
                    return {"reply": "화면이 계속 바뀌어서 놓쳤어. 잠깐만 보여 줘."}
                continue
            if camera.unsupported:
                if camera.live:
                    self.camera.unsupported = self.camera.failed = True
                visual = False
                reply, provider = await self.dialogue.answer(prompt("선택한 모델은 사진 입력을 지원하지 않아. 영상을 볼 수 없어."), start)
                break
            if camera.live:
                self.camera.failed = not reply
                if reply:
                    self.camera.seen = time.monotonic()
            break
        line, raw = Dialogue.split_call(reply)
        action = read_action(raw) if raw else None
        if visual and (Dialogue.work(reply) or (action and action["kind"] in ("lookup", "cancel_lookup"))):
            if not direct or not tools or self.visual(question) or not self.latest() or not self.valid():
                return {"reply": "지금은 영상을 확인하기 어려워."}
            self.valid = lambda: True
            words = [(name, heard, "") for name, heard, _ in context if name == "친구"]
            request = self.dialogue.prompt(question, words, style, memory, "", spoken, ways=ways, call=tools)
            reply, provider = await self.dialogue.answer(request)
            line, raw = Dialogue.split_call(reply)
            action = read_action(raw) if raw else None
            if action and action["kind"] not in ("lookup", "cancel_lookup"):
                return {}
            visual = False
        self.metrics["provider"] = provider
        if Dialogue.call(reply):
            if (tools and action and action["kind"] in tools["tools"] and self.latest() and self.valid()
                    and self.together(uid) and self.people.get(uid) is person and ways == self.dialogue.ways()):
                if action["kind"] == "lookup":
                    if direct and self.start_lookup(person, question, action["query"], style):
                        return {"reply": line}
                    return {}
                if action["kind"] == "cancel_lookup":
                    self.stop_lookups(uid)
                    return {"reply": line}
                return {"reply": line, "action": action, "version": version}
            return {}
        if visual and not reply:
            return {"reply": "지금은 영상을 확인하기 어려워."}
        if Dialogue.work(reply):
            return {"reply": self.dispatch_request(person, question, message, context, reply)}
        if not reply:
            self.status(error="대화 모델 연결을 확인해 주세요.")
            reply = "지금 답변 연결이 끊겼어. 잠시 뒤에 다시 불러 줘."
        return {"reply": self.dialogue.spoken(reply)}

    def dismissed(self, data):
        item = self.requests.get(data.get("origin"))
        return bool(item.dismissed if item else data.get("internal"))

    def finish_lookup(self, data):
        request = self.requests.get(data.get("origin")) if data.get("internal") else None
        if request:
            request.received = True
            if request.lookup and not request.lookup.done():
                request.lookup.cancel()
            request.lookup = None

    def decline(self, data):
        self.finish_lookup(data)
        if not data.get("internal"):
            notify("spoken", id=data["id"], ok=None if self.dismissed(data) else False)

    def in_call(self, data):
        return (self.enabled and not self.dismissed(data) and str(self.owner) == data["uid"] and self.together(self.owner)
                and str(self.room.id) == data["room"] and self.owner not in self.opted_out
                and (data.get("version") is None or data["version"] == self.presence.version)
                and time.time() < data["expires"])

    def resolve(self, data):
        if "options" in data:
            self.stop_lookups(self.owner)
            options = data["options"]
            self.camera.reset()
            self.camera.enabled = options.get("camera") is True
            self.camera.viewer.profile = options.get("profile")
            self.images = options.get("images") is True
            self.computer = options.get("computer") is True
            self.dialogue.profile = self.ahead.profile = self.turn_taking.profile = options.get("profile")
            self.presence.invalidate()
            self.discard()
            self.pending = deque((job for job in self.pending if job[0].uid != self.owner), maxlen=10)
            if self.current == self.owner:
                self.interrupt(self.owner, stop=True)
            return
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

    async def confirm_command(self, request, title, message):
        if not title or not message or not self.computer:
            return False
        key = uuid.uuid4().hex
        future = self.loop.create_future()
        self.turns[key] = future
        notify("confirm", id=key, request=request, title=title, message=message)
        try:
            return (await asyncio.wait_for(future, 40)).get("approved") is True
        except asyncio.TimeoutError:
            return False
        finally:
            self.turns.pop(key, None)
            notify("confirm", id=key, closed=True)

    async def run_computer(self, person, command, at):
        uid, room = person.uid, self.room

        def current():
            return (self.enabled and uid == self.owner and self.room is room and self.together(uid)
                    and self.people.get(uid) is person and person.turn == at)

        async def confirm(title, message):
            return (valid() and await self.confirm_command(command.text, title, message)
                    and valid() and self.dialogue.profiles()[:1] == profiles[:1])

        if not current():
            return
        args = (person.name,)
        profiles = self.dialogue.profiles()
        if not self.computer:
            await self.say(uid, args, "에이전트 설정에서 음성으로 컴퓨터 조작을 켜 줘.", at)
            return
        if not profiles:
            await self.say(uid, args, "연결된 모델을 확인해 줘.", at)
            return
        images, profile = self.images, self.dialogue.profile

        def valid():
            return current() and self.computer and self.images == images and self.dialogue.profile == profile

        self.valid = valid
        prompt = "요청한 앱을 조작하고 앱에 보이는 글자를 선택한 모델로 보내요."
        if self.images:
            prompt += " 필요하면 해당 창의 이미지도 보내요."
        prompt += " 구독 사용량이나 API 비용이 발생할 수 있어요."
        worker = Computer()
        worker.engine = self.dialogue.engine
        preparing = asyncio.create_task(worker.prewarm(profiles[0], images))
        notice = asyncio.create_task(self.say(uid, args, "맥에서 명령을 확인해 줘.", at))
        try:
            try:
                allowed = await confirm("이 Mac에서 실행할까요?", prompt)
            finally:
                notice.cancel()
                await asyncio.gather(notice, return_exceptions=True)
            if not allowed or not valid():
                return
            self.status("thinking")
            await preparing
            if not valid() or self.dialogue.profiles()[:1] != profiles[:1]:
                return
            result = await worker.run(profiles[0], command, images, confirm, valid)
        finally:
            preparing.cancel()
            await asyncio.gather(preparing, return_exceptions=True)
            await worker.close()
        if not valid():
            return
        line = {
            "done": "요청한 조작을 마쳤어.",
            "unavailable": "컴퓨터 조작 도구나 모델 연결을 확인해 줘.",
            "cancelled": "조작을 중단했어.",
        }.get(result, "완료 여부를 확인하지 못했어. 화면을 확인해 줘.")
        await self.say(uid, args, line, time.monotonic())

    async def reply(self, person, question, message, pictures, at):
        uid = person.uid
        private = message is not None and message.guild is None
        if time.monotonic() - at > 25:
            if message or person.turn != at or not self.together(uid):
                return
            question = str(question)
            pictures = []
        if message is None and (self.people.get(uid) is not person or person.turn > at):
            return
        self.valid = lambda: True
        self.latest = (lambda: self.people.get(uid) is person and person.turn <= at) if message is None else (lambda: True)
        self.status("thinking")
        if not question:
            return
        if (not private and uid == self.owner and (message is None or (self.room and message.channel.id == self.room.id))
                and pause_requested(question) and self.camera.change(self, person, "pause")):
            await self.say(uid, (person.name,), "응, 이제 안 볼게.", at)
            return
        if not self.allowed_video(uid) or private:
            pictures = []
        voice = not private and self.together(uid)
        scope = ("dm", uid) if private else ("room", self.room.id)
        context = self.memory(uid, scope, voice)
        screen = voice and self.want_screen(uid, question)
        if voice and not screen and self.allowed_video(uid):
            if not pictures and self.visual(question):
                for _ in range(15):
                    if person.glimpse(time.monotonic()) or not self.allowed_video(uid):
                        break
                    await asyncio.sleep(0.08)
            if self.allowed_video(uid):
                pictures = person.glimpse(time.monotonic()) or (pictures if time.monotonic() - at < 2.6 else [])
            else:
                pictures = []
        args = (person.name,)
        player = phrases = None
        plan = {}
        def begin(first):
            nonlocal player, phrases
            if Dialogue.work(first) or Dialogue.call(first) or not voice or not self.together(uid) or not self.latest() or not self.valid():
                return
            if phrases:
                phrases.extend(first)
                return
            if player is not None:
                return
            phrases = Phrases(first)
            player = asyncio.create_task(self.say(uid, args, phrases, at))
        try:
            choice = None
            if voice and message is None:
                prepared = await self.use_draft(person, question, context, at)
                if isinstance(prepared, CallChoice):
                    choice = prepared
                elif prepared is not None:
                    if prepared:
                        self.history.append((uid, scope, (person.name, question, prepared)))
                    return
            plan = await self.agent(person, question, message, pictures, context, begin if voice else None, choice)
            reply = plan.get("reply")
            if not self.latest() and (not player or self.phase != "speaking"):
                return
            if not reply:
                await self.perform(plan, person, question, message, at)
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
            await self.perform(plan, person, question, message, at)
        finally:
            if phrases:
                phrases.finish("")
            if player and not player.done():
                player.cancel()
                await asyncio.gather(player, return_exceptions=True)

    async def camera_reply(self, person, line, at, current):
        self.valid = current
        self.latest = lambda: person.turn <= at and current()
        if current() and self.latest():
            self.metrics["provider"] = self.camera.provider
            await self.say(person.uid, (person.name,), line, at)

    async def result(self, person, data):
        self.latest = lambda: self.in_call(data) and self.people.get(person.uid) is person
        self.valid = lambda: True
        self.status("thinking")
        try:
            if self.latest():
                line = await self.say(person.uid, (person.name,), data["reply"], data.get("at", time.monotonic()), data)
                if line:
                    self.history.append((person.uid, ("room", self.room.id), (person.name, data.get("question", "[작업 결과]"), line)))
        finally:
            if not data.get("started"):
                self.decline(data)
            else:
                self.finish_lookup(data)

    async def prepare_audio(self):
        state = self.voice._connection
        for _ in range(100):
            if not state.dave_protocol_version or state.can_encrypt:
                return
            await asyncio.sleep(0.04)
        raise RuntimeError("voice encryption pending")

    async def start_audio(self):
        await self.voice.ws.speak()
        await asyncio.sleep(0.02)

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
            await self.prepare_audio()
            if not self.together(uid):
                return False
            while True:
                while self.recognizing or any(p.voiced for p in self.people.values()):
                    if not self.together(uid) or not self.latest() or time.monotonic() - at > 15:
                        return False
                    await asyncio.sleep(0.02)
                if not self.together(uid) or not self.valid() or not self.latest():
                    return False
                await self.start_audio()
                if not self.recognizing and not any(p.voiced for p in self.people.values()):
                    break
            if not self.together(uid) or not self.valid() or not self.latest():
                return False
            self.reply_ms = int((time.monotonic() - at) * 1000)
            self.status("speaking")
            self.voice.play(speech, after=finished, application="voip", signal_type="voice", bitrate=64, fec=True)
            if result_info is not None:
                result_info["started"] = True
                if not result_info.get("internal"):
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

    def overlap(self, person):
        if (self.phase != "speaking" or self.current != person.uid or not self.active or self.active.done()
                or self.active.cancelling() or not self.following or not self.voice or not self.room):
            return
        prior, question, message, _, _ = self.following
        if prior is not person or (message and message.guild is None):
            return
        source = getattr(self.voice, "source", None)
        if not isinstance(source, Speech) or source.cancelled:
            return
        return Overlap(self.active, self.room, source, self.dialogue.profile, str(question)[:400],
                       source.spoken[-350:], source.saying[:180])

    def listen_during_speech(self, person, now):
        if not person.overlap:
            person.overlap = self.overlap(person)
        turn = person.overlap
        if turn and self.active is turn.task and person.voiced >= 12 and now - person.spoke < 0.1:
            turn.source.soften(person.spoke + 0.16)

    async def take_turn(self, person, text, at, turn, typed=False):
        uid = person.uid

        def valid():
            return (self.enabled and self.room is turn.room and self.people.get(uid) is person and self.together(uid)
                    and self.dialogue.profile == turn.profile and person.turn < at and uid not in self.opted_out)

        def playing():
            return (valid() and self.active is turn.task and not turn.task.done() and not turn.task.cancelling()
                    and getattr(self.voice, "source", None) is turn.source and not turn.source.cancelled)

        if not valid():
            return False
        choice = ""
        if self.dialogue.profiles():
            details = dict(asked=turn.asked, spoken=turn.spoken, saying=turn.saying)
            context = self.memory(uid, ("room", self.room.id), True)[-3:]
            try:
                async with asyncio.timeout(7.5):
                    plan = await self.plan(person, self.room, False)
                    if not plan or not valid():
                        return False
                    prompt = self.dialogue.prompt(text, context, *plan, "", not typed,
                                                  ways=self.dialogue.ways(), overlap=details)
                    self.turn_taking.engine = self.dialogue.engine
                    choice, _ = await self.turn_taking.answer(prompt)
            except asyncio.TimeoutError:
                pass
            except Exception as exc:
                self.media_error("말차례", exc)
        if not valid():
            return False
        choice = TurnTaking.decision(choice)
        key = "overlap_" + choice
        self.metrics[key] = self.metrics.get(key, 0) + 1
        if choice == "pass":
            return False
        if choice in ("yield", "quiet") and playing():
            if choice == "yield":
                deadline = time.monotonic() + 0.54
                while playing() and turn.source.gap < 3 and time.monotonic() < deadline:
                    await asyncio.sleep(0.01)
                if playing() and turn.source.gap < 3:
                    turn.source.fading = True
                    try:
                        await asyncio.sleep(0.12)
                    finally:
                        turn.source.fading = False
            if playing():
                self.interrupt(uid)
        if choice == "quiet":
            person.turn = max(person.turn, at)
            return False
        return valid()

    def interrupt(self, uid, stop=False):
        if not self.active or self.active.done() or self.active.cancelling() or not self.voice:
            return
        if self.current != uid and not (stop and uid == self.owner):
            return
        if self.phase == "speaking" and self.following and self.room:
            previous, words, origin, _, _ = self.following
            if not self.controlling and words != "[카메라 변화]" and (origin is None or origin.guild is not None):
                source = getattr(self.voice, "source", None)
                heard = source.spoken if isinstance(source, Speech) else ""
                note = ((heard + " ") if heard else "") + "[답변 도중 끊김]"
                self.history.append((previous.uid, ("room", self.room.id), (previous.name, words, note)))
        self.active.cancel()
        self.voice.stop()
        self.metrics["interrupted"] += 1

    def admit(self, person, text, at, length):
        return text

    async def recognize(self, person, audio, at, frames, preview=None, overlap=None):
        overlap = overlap or self.overlap(person)
        try:
            if preview:
                text = await preview
            elif self.listener:
                text = await self.listener.listen(audio)
            else:
                text = await self.inference(self.models.transcribe, audio)
            text = self.admit(person, text, at, len(audio) / 32000)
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
            if command in ("기억지워", "내기억지워", "메타몽기억지워"):
                person.turn = at
                self.erase(uid)
                return
            stop, replace = self.redirect(uid, command, bool(overlap))
            if stop:
                person.turn = at
                return
            if self.waiting(uid, text) and self.phase == "speaking":
                return
            final = True
            if overlap and not replace:
                if not await self.take_turn(person, text, at, overlap):
                    return
            person.turn = at
            if self.pending and self.pending[-1][0] is person and self.pending[-1][2] is None and at >= self.pending[-1][4]:
                previous = self.pending.pop()[1]
                final = False
                text = (previous + " " + text)[-400:]
            if not replace and not overlap and self.active and not self.active.done() and self.phase == "thinking" and self.following:
                previous, words, origin, _, when = self.following
                if previous is person and origin is None and words != "[작업 결과]" and at > when and not self.active.cancelling():
                    self.active.cancel()
                    if at - when < 3.5 and not self.controlling and words != "[카메라 변화]":
                        final = False
                        text = (words + " " + text)[-400:]
            self.pending.append((person, FinalSpeech(text) if final else text, None, frames, at))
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
                if self.is_ready() and not self.lock.locked():
                    await self.leave()
                continue
            now = time.monotonic()
            if self.draft and (now - self.draft.began >= 5 or not self.together(self.draft.person.uid)
                               or self.draft.segment != self.draft.person.segment):
                self.discard()
            if self.screen.offered and not self.sharing(self.owner):
                self.screen.sync(False)
            for person in list(self.people.values()):
                if isinstance(self.voice, Voice) and self.allowed_video(person.uid):
                    try:
                        self.voice.refresh_camera(person, now)
                    except Exception as exc:
                        self.media_error("영상 갱신", exc)
                if person.voiced:
                    self.listen_during_speech(person, now)
                self.preview(person, now)
                audio = person.utterance(now)
                overlap = person.overlap
                if not person.voiced:
                    person.overlap = None
                if audio:
                    self.metrics["utterances"] += 1
                    if len(self.recognizing) < 8:
                        frames = person.glimpse(now) if self.allowed_video(person.uid) else []
                        preview = person.preview if person.preview_at == person.spoke else None
                        person.preview = None
                        task = asyncio.create_task(self.recognize(person, audio, person.spoke, frames, preview, overlap))
                        self.recognizing.add(task)
                        task.add_done_callback(self.recognizing.discard)
            self.prepare_next()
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
            if (not self.active and self.results and not self.pending and not self.recognizing
                    and not any(p.voiced for p in self.people.values())):
                result = self.results.popleft()
                who = self.people.get(self.owner)
                if who:
                    self.current = who.uid
                    self.following = (who, result.get("question", "[작업 결과]"), None, [], time.monotonic())
                    self.active = asyncio.create_task(self.result(who, result))
                else:
                    self.decline(result)
            if not self.active and self.pending:
                self.current = self.pending[0][0].uid
                self.following = self.pending.popleft()
                self.active = asyncio.create_task(self.reply(*self.following))
            self.camera.update(self, now)
            if not self.active and not self.lock.locked() and self.phase in ("speaking", "thinking", "ready", "hearing"):
                self.status(("hearing" if any(p.voiced >= 5 for p in self.people.values()) else "ready") if self.voice else "left")

    async def close(self):
        self.enabled = False
        for job in self.actions:
            job.cancel()
        task = self.draft.task if self.draft else None
        self.discard()
        if task:
            await asyncio.gather(task, return_exceptions=True)
        self.screen.sync(False)
        for task in self.recognizing:
            task.cancel()
        if self.work:
            self.work.cancel()
        if self.active:
            self.active.cancel()
            await asyncio.gather(self.active, return_exceptions=True)
        await self.presence.close()
        if self.actions:
            await asyncio.gather(*self.actions, return_exceptions=True)
        await self.camera.close()
        await self.dialogue.close()
        await self.ahead.close()
        await self.release_audio()
        await super().close()
        self.pool.shutdown(wait=False, cancel_futures=True)


async def main():
    config = json.loads(sys.stdin.readline())
    client = Lab(config["enabled"], **config.get("options", {}))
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
                data = json.loads(command)
                if "callTool" in data:
                    task = asyncio.create_task(client.use_call_tool(data))
                    client.actions.add(task)
                    task.add_done_callback(client.actions.discard)
                else:
                    client.resolve(data)
            else:
                await client.control(command)


if __name__ == "__main__":
    asyncio.run(main())
