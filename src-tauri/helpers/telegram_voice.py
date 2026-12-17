import asyncio
import json
import re
import sys
import time
from pathlib import Path

root = Path(__file__).resolve().parent
sys.path[:0] = [str(root / "telegram"), str(root / "transport")]


class TelegramFailure(Exception):
    pass


def client_for(access):
    from telethon import TelegramClient
    from telethon.sessions import StringSession
    return TelegramClient(StringSession(access.get("session")), int(access["app"]), access["hash"],
                          device_model="Ondra Calls", connection_retries=1, request_retries=1, flood_sleep_threshold=0)


async def prompt(kind, **values):
    helper = await asyncio.create_subprocess_exec(str(root / "call-native"), "setup",
                                                  stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                                                  stderr=asyncio.subprocess.DEVNULL)
    try:
        data, _ = await asyncio.wait_for(helper.communicate(json.dumps(dict(kind=kind, **values)).encode() + b"\n"), 180)
        if not data or helper.returncode != 0:
            raise TelegramFailure("cancelled")
        return json.loads(data)
    finally:
        if helper.returncode is None:
            try:
                helper.terminate()
            except ProcessLookupError:
                pass
            await helper.wait()


async def authorize(client):
    from telethon.errors import SessionPasswordNeededError
    login = await client.qr_login()
    for _ in range(4):
        wait = asyncio.create_task(login.wait())
        display = asyncio.create_task(prompt("qr", url=login.url))
        try:
            done, _ = await asyncio.wait([wait, display], return_when=asyncio.FIRST_COMPLETED)
            if display in done:
                raise TelegramFailure("cancelled")
            try:
                return wait.result()
            except SessionPasswordNeededError:
                display.cancel()
                await asyncio.gather(display, return_exceptions=True)
                return await client.sign_in(password=(await prompt("password"))["password"])
            except asyncio.TimeoutError:
                await login.recreate()
        finally:
            wait.cancel()
            display.cancel()
            await asyncio.gather(display, wait, return_exceptions=True)
    raise TelegramFailure("cancelled")


async def setup(data):
    if "logout" in data:
        if not data["logout"]:
            return dict(revoked=True)
        client = client_for(data["logout"])
        try:
            await client.connect()
            return dict(revoked=bool(await client.log_out()))
        finally:
            await client.disconnect()
    owner = data["pair"]
    if not re.fullmatch("[1-9][0-9]{0,15}", owner):
        raise TelegramFailure("peer")
    fields = await prompt("keys")
    access = dict(app=int(fields["app"]), hash=fields["hash"], owner=owner)
    if not 0 < access["app"] < 2**31 or not re.fullmatch("[0-9a-fA-F]{32}", access["hash"]):
        raise TelegramFailure("account")
    client = client_for(access)
    ok = False
    try:
        await client.connect()
        account = await authorize(client)
        if not account or account.bot or account.id == int(owner):
            raise TelegramFailure("self")
        from telethon.tl.types import PeerUser
        handle = fields["user"].strip().lstrip("@")
        if handle and not re.fullmatch("[A-Za-z][a-zA-Z0-9_]{3,31}", handle):
            raise TelegramFailure("peer")
        try:
            if handle:
                person = await client.get_entity("@" + handle)
            else:
                from telethon.tl.functions.contacts import GetContactsRequest
                people = (await client(GetContactsRequest(hash=0))).users
                person = next((p for p in people if p.id == int(owner)), None)
            if not person or person.id != int(owner) or getattr(person, "bot", True) or getattr(person, "deleted", False):
                raise TelegramFailure("peer")
            target = await client.get_input_entity(PeerUser(person.id))
            if not target.access_hash:
                raise TelegramFailure("peer")
        except Exception:
            raise TelegramFailure("peer")
        access.update(session=client.session.save(), caller=str(account.id), peer=str(target.access_hash))
        ok = True
        return access
    finally:
        if not ok and client.is_connected():
            try:
                await asyncio.wait_for(client.log_out(), 5)
            except Exception:
                pass
        await client.disconnect()


def sources(video):
    from ntgcalls import MediaSource
    from pytgcalls.types import RecordStream
    from pytgcalls.types.raw import AudioStream, AudioParameters, Stream, VideoStream, VideoParameters
    audio = AudioParameters(48000, 1)
    external = MediaSource.EXTERNAL
    camera = VideoStream(external, "", VideoParameters(320, 240, 2)) if video else None
    outgoing = Stream(microphone=AudioStream(external, "", audio), camera=camera)
    incoming = RecordStream(audio=True, audio_parameters=audio, camera=video)
    return outgoing, incoming


def picture(frame):
    import av
    import numpy as np
    from PIL import Image
    w, h = frame.info.width, frame.info.height
    if w < 16 or h < 16 or w * h > 4096 * 2160 or w % 2 or h % 2 or len(frame.frame) != w * h * 3 // 2:
        return
    pixels = np.frombuffer(frame.frame, dtype=np.uint8).reshape((h * 3 // 2, w))
    image = av.VideoFrame.from_ndarray(pixels, format="yuv420p").to_image()
    rotation = int(frame.info.rotation.value)
    if rotation in (90, 180, 270):
        image = image.rotate(-rotation, expand=True)
    image.thumbnail((960, 720), Image.Resampling.BILINEAR)
    return image


def avatar():
    import av
    import numpy as np
    from PIL import Image, ImageDraw
    image = Image.new("RGB", (320, 240), "#141c2c")
    pen = ImageDraw.Draw(image)
    for x, height in enumerate((18, 42, 70, 50, 26)):
        mid = 160 + 18 * (x - 2)
        pen.rounded_rectangle((mid-5, 120-height//2, mid+5, 120+height//2), radius=5, fill="#75baff")
    return av.VideoFrame.from_ndarray(np.asarray(image), format="rgb24").reformat(format="yuv420p").to_ndarray().tobytes()


class TelegramCall:
    def __init__(self, config, phone):
        self.access = config["telegram"]
        self.target = int(config["owner"])
        if self.target <= 0 or self.access["owner"] != str(self.target) or self.target == int(self.access["caller"]):
            raise TelegramFailure("peer")
        self.phone = phone
        self.video = config.get("video") is True
        self.client = self.calls = self.sender = None
        self.started = self.joined = False
        self.next_frame = self.last_frame = 0
        self.queue = asyncio.Queue(maxsize=15)
        self.current = None

    async def open(self):
        from telethon.tl.types import InputPeerUser
        from pytgcalls import PyTgCalls
        from pytgcalls.pytgcalls_session import PyTgCallsSession
        self.client = client_for(self.access)
        await self.client.connect()
        if not await self.client.is_user_authorized():
            raise TelegramFailure("account")
        me = await self.client.get_me()
        if not me or me.bot or int(self.access["caller"]) != me.id:
            raise TelegramFailure("account")
        peer = await self.client.get_entity(InputPeerUser(self.target, int(self.access["peer"])))
        if not peer or peer.id != self.target or peer.bot or peer.deleted:
            raise TelegramFailure("peer")
        PyTgCallsSession.notice_displayed = True
        target = self.target

        class PrivateCall(PyTgCalls):
            requested = False

            async def play(self, chat_id, stream=None, config=None):
                if self.requested or chat_id != target or stream is None:
                    raise TelegramFailure("closed")
                self.requested = True
                return await super().play(chat_id, stream, config)

        self.calls = PrivateCall(self.client)
        self.calls.on_update()(self.update)
        await self.calls.start()
        return "dialing"

    async def run(self, link):
        from pytgcalls.types import CallConfig
        outgoing, incoming = sources(self.video)
        if self.phone.ended.is_set():
            return
        self.started = True
        await self.calls.play(self.target, outgoing, CallConfig(timeout=50))
        if self.phone.ended.is_set():
            return
        await self.calls.record(self.target, incoming)
        if self.phone.ended.is_set():
            return
        self.joined = True
        self.phone.attach(link)
        self.sender = asyncio.create_task(self.pump())
        await self.phone.ended.wait()

    async def update(self, client, event):
        from pytgcalls.types import ChatUpdate, Device, Direction, StreamFrames
        if event.chat_id != self.target or self.phone.ended.is_set():
            return
        if isinstance(event, ChatUpdate):
            if event.status & (ChatUpdate.Status.LEFT_CALL | ChatUpdate.Status.MIGRATE_TO_CONFERENCE_CALL):
                self.phone.ended.set()
            return
        if not self.joined or not isinstance(event, StreamFrames) or event.direction != Direction.INCOMING:
            return
        if event.device in (Device.MICROPHONE, Device.SPEAKER):
            for frame in event.frames:
                self.phone.pcm(frame.frame, 48000)
        if self.video and event.device == Device.CAMERA and event.frames:
            now = time.monotonic()
            if now >= self.next_frame:
                self.next_frame = now + 0.09
                self.last_frame = now
                if not self.phone.video:
                    self.phone.video_mode(4)
                if not self.phone.camera.paused:
                    try:
                        photo = picture(event.frames[-1])
                        if photo is not None:
                            self.phone.frame(photo)
                    except (ValueError, OSError):
                        pass

    async def pump(self):
        from pytgcalls.types import Device, Frame
        sample = avatar() if self.video else None
        due = time.monotonic()
        next_icon = due
        try:
            while not self.phone.ended.is_set():
                now = time.monotonic()
                if self.phone.video and now - self.last_frame > 1.2:
                    self.phone.video_mode(3)
                if sample and now >= next_icon:
                    await self.calls.send_frame(self.target, Device.CAMERA, sample, Frame.Info(width=320, height=240))
                    next_icon = now + 0.5
                if self.current is None:
                    self.current = self.queue.get_nowait() if not self.queue.empty() else bytes(1920)
                data, self.current = self.current[:960], self.current[960:] or None
                await self.calls.send_frame(self.target, Device.MICROPHONE, data)
                due = max(now - 0.04, due) + 0.01
                await asyncio.sleep(max(0, due - time.monotonic()))
        except Exception:
            self.phone.ended.set()

    async def write(self, chunk):
        await asyncio.wait_for(self.queue.put(chunk), 1)

    def interrupt(self):
        self.current = None
        while not self.queue.empty():
            self.queue.get_nowait()

    async def close(self):
        self.joined = False
        if self.sender:
            self.sender.cancel()
            await asyncio.gather(self.sender, return_exceptions=True)
        try:
            if self.calls and self.started:
                await asyncio.wait_for(self.calls.leave_call(self.target), 3)
        except Exception:
            pass
        finally:
            try:
                if self.client:
                    await self.client.disconnect()
            finally:
                if self.calls and hasattr(self.calls, "_binding"):
                    self.calls.remove_handler(self.update)
                    self.calls._binding = None
                    self.calls.executor.shutdown(wait=False, cancel_futures=True)
                self.calls = self.client = None


if __name__ == "__main__":
    try:
        result = asyncio.run(asyncio.wait_for(setup(json.loads(sys.stdin.readline())), 320))
    except TelegramFailure as exc:
        result = dict(error=str(exc))
    except Exception:
        result = dict(error="account")
    print(json.dumps(result), flush=True)
