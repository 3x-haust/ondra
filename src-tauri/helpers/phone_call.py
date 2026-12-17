import asyncio
import base64
import json
import secrets
import sys
import time
from pathlib import Path

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root))

from discord_live import Lab, notify
from lab_media import Participant, WindowShare, audioop
from telegram_voice import TelegramCall, TelegramFailure
import numpy as np


class CallError(Exception):
    pass


class Link:
    def __init__(self, transport, ended):
        self.transport = transport
        self.ended = ended
        self.source = self.player = None

    def is_connected(self):
        return not self.ended.is_set()

    def play(self, speech, after, **options):
        self.source = speech
        self.player = asyncio.create_task(self.stream(speech, after))

    async def stream(self, speech, after):
        begin = time.monotonic()
        frames = 0
        error = None
        try:
            while self.is_connected() and not speech.cancelled:
                data = await asyncio.to_thread(speech.read)
                if not data or not self.is_connected() or speech.cancelled:
                    break
                await self.transport.write(audioop.tomono(data, 2, 0.5, 0.5))
                frames += 1
                await asyncio.sleep(max(0, begin + (frames - 3) * 0.02 - time.monotonic()))
            await asyncio.sleep(0.08)
        except Exception as exc:
            error = exc
            self.ended.set()
        finally:
            if self.source is speech:
                self.source = self.player = None
            after(error)

    def stop(self):
        if self.source:
            self.source.cleanup()
        if self.player:
            self.player.cancel()
        self.player = self.source = None
        self.transport.interrupt()

    async def close(self):
        player = self.player
        self.stop()
        if player:
            await asyncio.gather(player, return_exceptions=True)


class Desktop:
    def __init__(self, config, phone):
        self.phone = phone
        self.config = {key: config.get(key) for key in ("via", "owner", "team", "video", "lease")}
        self.proc = self.windows = None
        self.video = WindowShare()

    async def message(self):
        data = await self.proc.stdout.readline()
        if not data:
            raise CallError("client")
        event = json.loads(data)
        if event.get("error"):
            raise CallError(event["error"])
        return event

    async def open(self):
        self.proc = await asyncio.create_subprocess_exec(str(root / "call-native"), "call",
                                                         stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                                                         stderr=asyncio.subprocess.DEVNULL, limit=524288)
        self.proc.stdin.write(json.dumps(self.config).encode() + b"\n")
        await self.proc.stdin.drain()
        if (await self.message()).get("phase") != "microphone":
            raise CallError("client")
        return "microphone"

    async def frames(self):
        self.video.offered = True
        self.video.task = asyncio.create_task(self.video.run("--" + self.config["via"]))
        revision = -1
        try:
            while not self.phone.ended.is_set() and self.video.task and not self.video.task.done():
                await asyncio.sleep(0.06)
                frame = self.video.picture
                if frame is None:
                    continue
                if not self.phone.video:
                    self.phone.video_mode(4)
                if revision != self.video.revision or time.monotonic() - self.phone.received_at > 0.45:
                    revision = self.video.revision
                    self.phone.frame(frame)
        finally:
            self.video.sync(False)
            if self.phone.enabled:
                self.phone.video_mode(3)

    async def run(self, link):
        while not self.phone.ended.is_set():
            event = await self.message()
            phase = event.get("phase")
            if phase == "closed":
                return
            if phase == "connected" and not self.phone.voice:
                self.phone.attach(link)
                if self.config["video"]:
                    self.windows = asyncio.create_task(self.frames())
            elif not self.phone.voice and phase in ("microphone", "confirming"):
                self.phone.status(phase)
            elif self.phone.voice and "sound" in event:
                data = base64.b64decode(event["sound"], validate=True)
                if data and len(data) % 4 == 0 and len(data) <= 262144:
                    floats = np.frombuffer(data, dtype="<f4")
                    pcm = (np.nan_to_num(floats).clip(-1, 1) * 32767).astype("<i2").tobytes()
                    self.phone.pcm(pcm, event["rate"])

    async def write(self, chunk):
        self.proc.stdin.write(b"+" + base64.b64encode(chunk) + b"\n")
        await asyncio.wait_for(self.proc.stdin.drain(), 1)

    def interrupt(self):
        if self.proc and self.proc.returncode is None and not self.proc.stdin.is_closing():
            self.proc.stdin.write(b"-\n")

    async def close(self):
        if self.windows:
            self.windows.cancel()
            await asyncio.gather(self.windows, return_exceptions=True)
        if self.proc and self.proc.returncode is None:
            self.proc.stdin.close()
            try:
                await asyncio.wait_for(self.proc.wait(), 1.5)
            except asyncio.TimeoutError:
                self.proc.terminate()
                await asyncio.wait_for(self.proc.wait(), 1.5)


class Phone(Lab):
    def __init__(self, ended, **options):
        super().__init__(True, **options)
        self.ended = ended
        self.checking = False
        self.owner = "phone"
        self.video = False
        self.sound = bytearray()
        self.input_rate = self.rate = None
        self.received_at = 0

    def together(self, uid):
        return bool(self.enabled and uid == self.owner and self.voice and self.voice.is_connected())

    def sharing(self, uid):
        return False

    def allowed_video(self, uid):
        return self.together(uid) and self.video and (self.images or self.camera.enabled)

    def status(self, phase=None, error=""):
        if phase:
            self.phase = phase
        current = self.people.get(self.owner)
        watching = self.camera.active(self, current)
        state = dict(phase=self.phase, joined=self.together(self.owner), ready=self.ready_models,
                     cameraLive=watching and self.camera.seen > 0 and not self.camera.failed,
                     cameraError=watching and self.camera.failed, canVideo=self.camera.enabled or self.images,
                     live=self.camera.enabled, paused=self.camera.paused, error=error)
        if state != self.last:
            self.last = state
            notify("call", **state)

    def dispatch_request(self, person, question, message, context, decision=""):
        if not decision:
            return "대화 연결을 확인해 줘."
        return "그 일은 메신저 채팅으로 보내 줘."

    async def plan(self, person, channel, dm):
        return self.dialogue.preferences(person.uid, channel.id, True)

    async def prepare_audio(self):
        if not self.together(self.owner):
            raise ConnectionError()

    async def start_audio(self):
        await asyncio.sleep(0)

    def call_tools(self):
        return dict(joined=self.together(self.owner), tools=["leave"])

    async def call_action(self, action, version):
        if action["kind"] == "leave" and self.together(self.owner):
            self.ended.set()
            return True
        return False

    async def control(self, action):
        if action in ("leave", "disable"):
            self.ended.set()

    def attach(self, link):
        self.voice = link
        self.room = link
        self.room.id = secrets.token_hex(16)
        self.people[self.owner] = Participant(self.owner, "친구")
        self.status("ready" if self.ready_models else "connecting")
        self.start_warming()
        self.work = asyncio.create_task(self.tick())

    async def warm(self):
        await super().warm()
        if not self.ready_models:
            self.status("failed", "목소리를 준비하지 못했어요.")
            await asyncio.sleep(0.25)
            self.ended.set()
        elif self.together(self.owner) and self.phase == "connecting":
            self.status("ready")

    def video_mode(self, mode):
        person = self.people.get(self.owner)
        if not person:
            return
        self.camera.reset()
        self.discard()
        person.reset_video()
        self.received_at = 0
        self.video = mode in (4, 5) and (self.camera.enabled or self.images)
        person.mirror = mode != 5
        self.status()

    def resolve(self, data):
        super().resolve(data)
        if "options" in data:
            self.video_mode(4 if self.video and self.people[self.owner].mirror else 5 if self.video else 3)

    def pcm(self, data, rate):
        if not self.together(self.owner) or not data or len(data) % 2 or not 8000 <= rate <= 192000:
            return
        if self.input_rate != rate:
            self.input_rate = rate
            self.rate = None
            self.sound.clear()
        raw, self.rate = audioop.ratecv(data, 2, 1, rate, 16000, self.rate)
        self.sound.extend(raw)
        person = self.people[self.owner]
        while len(self.sound) >= 640:
            person.listen_pcm(bytes(self.sound[:640]))
            del self.sound[:640]

    def frame(self, image):
        if not self.allowed_video(self.owner) or self.camera.paused:
            return
        now = time.monotonic()
        if now - self.received_at >= 0.08:
            self.received_at = now
            self.people[self.owner].remember_frame(now, image)

    async def close(self):
        self.enabled = False
        self.ended.set()
        self.sound.clear()
        self.rate = None
        if self.voice:
            await self.voice.close()
        await super().close()
        self.people.clear()
        self.history.clear()


async def controls(phone):
    reader = asyncio.StreamReader()
    transport, _ = await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    try:
        while line := await reader.readline():
            phone.resolve(json.loads(line))
    finally:
        phone.ended.set()
        transport.close()


async def serve(config):
    ended = asyncio.Event()
    async with Phone(ended, **config["options"]) as phone:
        parent = asyncio.create_task(controls(phone))
        transport = None
        started = False
        jobs = []
        try:
            if config["via"] not in ("telegram", "slack", "imessage"):
                raise CallError("client")
            models = phone.dialogue.profiles()
            if not models:
                raise CallError("model")
            if config["video"]:
                if not (phone.images or phone.camera.enabled):
                    raise CallError("video")
                async with asyncio.timeout(8):
                    await phone.dialogue.connect(*models[0])
                    if not await phone.dialogue.verify_model(*models[0]):
                        raise CallError("video")
            if ended.is_set():
                return
            transport = TelegramCall(config, phone) if config["via"] == "telegram" else Desktop(config, phone)
            done = asyncio.create_task(ended.wait())
            opening = asyncio.create_task(asyncio.wait_for(transport.open(), 18))
            jobs.extend([done, opening])
            await asyncio.wait(jobs, return_when=asyncio.FIRST_COMPLETED)
            if ended.is_set():
                return
            initial = await opening
            notify("dial", phase="dialing")
            started = True
            phone.status(initial)
            phone.start_warming()
            link = Link(transport, ended)
            running = asyncio.create_task(transport.run(link))
            jobs.append(running)
            finished, _ = await asyncio.wait([done, running], return_when=asyncio.FIRST_COMPLETED)
            if running in finished:
                await running
        except Exception as exc:
            reason = str(exc) if isinstance(exc, (CallError, TelegramFailure)) else "client"
            if started:
                phone.status("failed", reason)
            else:
                notify("dial", error=reason)
        finally:
            ended.set()
            parent.cancel()
            for job in jobs:
                job.cancel()
            await asyncio.gather(parent, *jobs, return_exceptions=True)
            if phone.voice:
                await phone.voice.close()
                phone.voice = None
            if transport:
                await transport.close()


if __name__ == "__main__":
    asyncio.run(serve(json.loads(sys.stdin.readline())))
