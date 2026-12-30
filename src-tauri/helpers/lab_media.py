import os
import io
import asyncio
import base64
import json
import queue
import re
import struct
import sys
import time
from collections import deque
from pathlib import Path

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root / "transport"))

import certifi

os.environ["SSL_CERT_FILE"] = certifi.where()
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"

import audioop
import av
import davey
import discord
import nacl.secret
import numpy as np
import webrtcvad
import _native_voice as native

discord.opus.load_opus(str(root / "transport/av/.dylibs/libopus.0.dylib"))
video_types = {101: "AV1", 103: "H265", 105: "H264", 107: "VP8", 109: "VP9"}


class VoiceFilter:
    def __init__(self):
        from ai_edge_litert.interpreter import Interpreter
        self.model = Interpreter(model_path=str(root / "transport/yamnet.tflite"), num_threads=1)
        self.model.allocate_tensors()
        self.waveform = self.model.get_input_details()[0]["index"]
        self.output = self.model.get_output_details()[0]["index"]

    @staticmethod
    def speech(scores):
        spoken = max(scores[0], scores[1], scores[2], scores[3], scores[5], scores[12])
        noise = max(scores[13:24].max(), scores[33:46].max())
        return spoken >= 0.42 and spoken > noise * 1.6

    def accepts(self, audio):
        size = 15600
        if len(audio) < size:
            left = (size - len(audio)) // 2
            audio = np.pad(audio, (left, size - len(audio) - left))
        voiced = cough = 0
        for start in np.linspace(0, len(audio) - size, 1 + int(np.ceil((len(audio) - size) / 7200)), dtype=int):
            self.model.set_tensor(self.waveform, audio[start:start + size])
            self.model.invoke()
            scores = self.model.get_tensor(self.output)[0]
            voiced += int(self.speech(scores))
            cough += int(max(scores[42:46]) > 0.6)
        return voiced >= 2 or voiced > cough


CALL_TERMS = ["계산기", "카메라", "영상 통화", "컴퓨터", "화면 공유", "메타몽", "온드라", "디스코드", "깃허브", "PR", "커밋", "요약", "끝말잇기"]
if (called := os.environ.get("ONDRA_CALL_NAME", "").strip()) and called not in CALL_TERMS:
    CALL_TERMS.append(called)


def echoed_terms(text):
    terms = [word.lower() for word in CALL_TERMS]
    words = re.sub(r"[^가-힣a-z]", "", text.lower())
    return any("".join(terms[i:i + 3]) in words for i in range(len(terms) - 2)) or bool(re.search(r"(.{6,})\1\1", words))


def spoken_text(result):
    text = result["text"].strip()
    words = re.sub(r"[^가-힣a-z0-9]", "", text.lower())
    if not words or re.fullmatch(r"(?:크흠|콜록|에취|켁|흠|헛기침|기침소리|cough|coughing|sneeze|웃음소리|음악|박수)+", words):
        return ""
    if re.fullmatch(r"(시청해주셔서감사합니다|자막.*|구독과좋아요.*)", words):
        return ""
    short = len(words) <= 2
    if "segments" in result and not any(s.get("no_speech_prob", 0) < (0.32 if short else 0.55)
               and s.get("avg_logprob", -1) > (-0.95 if short else -1.08)
               and s.get("compression_ratio", 1) < 2.4 for s in result["segments"]):
        return ""
    return re.sub(r"((?:최근|최신|마지막)\s*(?:커밋|PR|이슈))\s*(?:세계|색에|색의)(?=\s*(?:확인|요약|알려|보여|읽))",
                  r"\1 세 개", text[:400], flags=re.I)


class Leveler:
    TARGET = 2600

    def __init__(self):
        self.level = None
        self.gain = None

    def apply(self, samples):
        size = 480
        loud = [float(np.sqrt(np.mean(samples[i:i + size] ** 2))) for i in range(0, len(samples), size)]
        voiced = [x for x in loud if x > 330]
        if voiced:
            now = float(np.sqrt(np.mean(np.square(voiced))))
            self.level = now if self.level is None else self.level * 0.7 + now * 0.3
        if self.level is None:
            return samples
        want = min(1.7, max(0.6, self.TARGET / self.level))
        start = want if self.gain is None else self.gain
        self.gain = start + (want - start) * 0.5
        return samples * np.linspace(start, self.gain, len(samples), dtype=np.float32)


def voice_model(variable, name):
    return Path(os.environ.get(variable) or root / name)


class Models:
    MANNER = "친한 친구에게 편하게 말하듯, 밝고 자연스럽게 또박또박 말해."

    def __init__(self):
        self.tts = self.detector = self.asr = None
        self.recent_speech = {}
        self.manner = dict(temperature=0.55)

    def warm(self):
        from mlx_audio.tts.utils import load_model
        if self.tts is None:
            self.tts = load_model(str(voice_model("ONDRA_VOICE_TTS", "model")))
            full = getattr(self.tts.config, "tts_model_size", "") == "1b7"
            self.manner = dict(temperature=0.8, instruct=self.MANNER) if full else dict(temperature=0.55)

    def transcribe(self, pcm, warm=False):
        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        if self.detector is None:
            self.detector = VoiceFilter()
        level = float(np.sqrt(np.mean(audio * audio)))
        if 0 < level < 0.035:
            audio = np.clip(audio * min(8, 0.035 / level), -1, 1)
        if not warm and not self.detector.accepts(audio):
            return ""
        if self.asr is not False:
            try:
                import mlx.core as mx
                if self.asr is None:
                    from mlx_audio.stt.utils import load_model
                    self.asr = load_model(str(voice_model("ONDRA_VOICE_ASR", "qwen-asr")))
                samples = mx.array(audio)
                limit = 16 if warm else min(200, 28 + len(audio) // 1100)
                result = self.asr.generate(samples, language="Korean", max_tokens=limit, hotwords=CALL_TERMS)
                if not warm and echoed_terms(result.text):
                    result = self.asr.generate(samples, language="Korean", max_tokens=limit)
                    if echoed_terms(result.text):
                        return ""
                return spoken_text({"text": result.text})
            except (OSError, ValueError, ImportError, RuntimeError):
                if not (root / "whisper").is_dir():
                    self.asr = None
                    raise
                self.asr = False
        import mlx_whisper
        audio = np.pad(audio, (960, 2400))
        result = mlx_whisper.transcribe(
            audio, path_or_hf_repo=str(root / "whisper"), language="ko",
            temperature=0.0, condition_on_previous_text=False, verbose=None,
            hallucination_silence_threshold=None, without_timestamps=True, initial_prompt="메타몽, 온드라, 디스코드.",
        )
        text = spoken_text(result)
        if re.sub(r"[^가-힣]", "", text) in ("메타몽온드라디스코드", "온드라디스코드"):
            return ""
        return text

    @staticmethod
    def for_voice(text, name):
        line = re.sub(r"<@!?[0-9]+>|https?://\S+", "", text)
        line = re.sub(r"[ㅋㅎㅠㅜ]{2,}|[*#_`]", "", line)
        line = re.sub(r"\s+", " ", line)
        if name and re.search(r"[a-z0-9]", name, re.I):
            line = re.sub(r"(?i)(?<![a-z0-9])@?" + re.escape(name) + r"(?:님|씨)?(?![a-z0-9])", "", line)
            suffix = re.search(r"(?i)\s+([0-9][a-z0-9]+)[.…]*$", line)
            if suffix and name.lower().startswith(suffix[1].lower()):
                line = line[:suffix.start()]
        line = re.sub(r"(?:\s*[:,，]\s*)+([.?!]|$)", r"\1", line)
        line = re.sub(r"^[,.:，\s]+", "", line).strip()
        line = re.sub(r"[,，:]+$", "", line).strip()
        return line if re.search(r"[a-z가-힣0-9]", line, re.I) else ""

    @staticmethod
    def segments(text):
        while len(text) > 80:
            ends = [m.end() for m in re.finditer(r"[.!?。]\s+|,\s+", text[:80]) if m.end() >= 24]
            cut = ends[-1] if ends else text.rfind(" ", 24, 80)
            if cut < 0:
                cut = 80
            yield text[:cut].strip()
            text = text[cut:].strip()
        if text:
            yield text

    def speak(self, text, source):
        return self.stream(source, (), text)

    def stream(self, source, args, reply):
        key = None
        if isinstance(reply, str) and len(reply) <= 36:
            key = self.for_voice(reply, args[0]) if args else reply.strip()
        if key and key in self.recent_speech and not source.cancelled:
            source.complete = key
            source.caption(key)
            source.put(self.recent_speech[key])
            source.finish()
            source.primed = True
            return key
        cache = bytearray() if key else None
        words = []
        try:
            if self.tts is None:
                self.warm()
            lines = [reply] if isinstance(reply, str) else reply
            cleaned = (self.for_voice(line, args[0]) if args else line for line in lines)
            for text in (word for line in cleaned for word in self.segments(line.strip())):
                if source.cancelled:
                    return ""
                words.append(text)
                source.caption(text)
                start = time.monotonic()
                generated = 0
                level = Leveler()
                for part in self.tts.generate_custom_voice(
                    text=text, speaker="Sohee", language="Korean", stream=True,
                    streaming_interval=0.4, **self.manner, max_tokens=min(480, 80 + len(text) * 7),
                ):
                    if source.cancelled:
                        return ""
                    samples = level.apply(np.asarray(part.audio).flatten().astype(np.float32) * 32767)
                    mono = samples.clip(-32767, 32767).astype("<i2").tobytes()
                    pcm, source.rate = audioop.ratecv(mono, 2, 1, int(part.sample_rate), 48000, source.rate)
                    stereo = audioop.tostereo(pcm, 2, 1, 1)
                    if cache is not None:
                        if len(cache) + len(stereo) <= 3 * 48000 * 4:
                            cache.extend(stereo)
                        else:
                            cache = None
                    source.put(stereo)
                    generated += len(mono) / (2 * part.sample_rate)
                    source.measure(time.monotonic() - start, generated)
            if cache and source.started and not source.cancelled and words == [key]:
                if len(self.recent_speech) >= 8:
                    self.recent_speech.pop(next(iter(self.recent_speech)))
                self.recent_speech[key] = bytes(cache)
            source.complete = " ".join(words)
            return source.complete
        finally:
            source.finish()


class Phrases:
    def __init__(self, first):
        self.first = self.sent = first
        self.rest = queue.SimpleQueue()

    def extend(self, reply):
        if reply.startswith(self.sent):
            tail = reply[len(self.sent):].strip()
            if tail:
                self.rest.put(tail)
            self.sent = reply

    def finish(self, reply):
        self.extend(reply)
        self.rest.put(None)

    def __iter__(self):
        yield self.first
        while (tail := self.rest.get(timeout=24)) is not None:
            yield tail


class Listener:
    def __init__(self):
        self.child = None
        self.lock = asyncio.Lock()

    async def close(self):
        child, self.child = self.child, None
        if child and child.returncode is None:
            try:
                child.terminate()
                await asyncio.wait_for(child.wait(), 1)
            except asyncio.TimeoutError:
                child.kill()
                await child.wait()
            except ProcessLookupError:
                pass

    async def listen(self, pcm):
        async with self.lock:
            try:
                if not self.child or self.child.returncode is not None:
                    self.child = await asyncio.create_subprocess_exec(
                        sys.executable, "-IB", str(Path(__file__).resolve()), "--listen",
                        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
                    )
                child = self.child
                child.stdin.write(struct.pack(">I", len(pcm)) + pcm)
                await child.stdin.drain()
                line = await asyncio.wait_for(child.stdout.readline(), 25 if not pcm else 7)
                if not line:
                    raise ConnectionError("음성 인식 종료")
                return json.loads(line)
            except (Exception, asyncio.CancelledError):
                await self.close()
                raise


def listen_loop():
    output = sys.stdout
    sys.stdout = sys.stderr
    models = Models()
    while header := sys.stdin.buffer.read(4):
        size, = struct.unpack(">I", header)
        if size > 640 * 700:
            break
        pcm = sys.stdin.buffer.read(size)
        if len(pcm) != size:
            break
        text = models.transcribe(pcm or bytes(16000), warm=not pcm)
        print(json.dumps(text), file=output, flush=True)


class Speech(discord.AudioSource):
    def __init__(self):
        self.audio = queue.SimpleQueue()
        self.pending = bytearray()
        self.rate = None
        self.cancelled = False
        self.started = False
        self.primed = False
        self.pause = deque(maxlen=4)
        self.underflows = 0
        self.gain = 1.0
        self.quiet_until = 0
        self.fading = False
        self.gap = 0
        self.spoken = ""
        self.saying = ""
        self.complete = ""
        self.prepared = False

    def caption(self, text):
        self.audio.put(text)

    def soften(self, until):
        self.quiet_until = max(self.quiet_until, until)

    def measure(self, elapsed, generated):
        if self.primed or generated <= 0:
            return
        ratio = elapsed / generated
        reserve = max(0.24, ratio * 1.2)
        self.primed = ratio < 1 and self.audio.qsize() * 0.02 >= reserve

    def put(self, data):
        self.pending.extend(data)
        while len(self.pending) >= 3840:
            frame = bytes(self.pending[:3840])
            del self.pending[:3840]
            if audioop.rms(frame, 2) < 52:
                self.pause.append(frame)
                continue
            if not self.started:
                self.started = True
                self.pause = deque(self.pause, maxlen=12)
            while self.pause:
                self.audio.put(self.pause.popleft())
            self.audio.put(frame)

    def finish(self):
        if self.pending:
            self.put(bytes(3840 - len(self.pending)))
        if self.started:
            for frame in list(self.pause)[:5]:
                self.audio.put(frame)
            for _ in range(8):
                self.audio.put(bytes(3840))
        self.pause.clear()
        self.audio.put(b"")

    def read(self):
        if self.cancelled:
            return b""
        try:
            frame = self.audio.get(timeout=0.015)
            while isinstance(frame, str):
                self.spoken = (self.spoken + " " + self.saying).strip()[-500:]
                self.saying = frame
                frame = self.audio.get(timeout=0.015)
        except queue.Empty:
            self.underflows += 1
            return bytes(3840)
        if not frame or self.cancelled:
            return b""
        self.gap = self.gap + 1 if audioop.rms(frame, 2) < 70 else 0
        target = 0.0 if self.fading else 0.55 if time.monotonic() < self.quiet_until else 1.0
        self.gain += max(-0.18 if self.fading else -0.09, min(0.06, target - self.gain))
        return frame if self.gain >= 1 else audioop.mul(frame, 2, self.gain)

    def cleanup(self):
        self.cancelled = True
        self.audio.put(b"")


def unseal(data, key):
    head = 12 + 4 * (data[0] & 15)
    ext = 0
    if data[0] & 16:
        head += 4
        ext = struct.unpack_from(">H", data, head - 2)[0] * 4
    payload = nacl.secret.Aead(bytes(key)).decrypt(data[head:-4], data[:head], data[-4:] + bytes(20))
    if data[0] & 32 and payload and payload[-1]:
        payload = payload[:-payload[-1]]
    return payload[ext:]


def scene_changed(before, after):
    if before is after:
        return False
    if before is None or after is None or before.size != after.size:
        return True
    old, new = [np.asarray(p.resize((144, 96)), dtype=np.int16) for p in (before, after)]
    delta = np.max(np.abs(old - new), axis=2)
    if np.count_nonzero(delta > 28) > delta.size * 0.12:
        return True
    patches = (delta > 72).reshape(24, 4, 36, 4).sum(axis=(1, 3))
    if np.any(patches >= 10):
        return True
    from PIL import ImageChops
    detail = ImageChops.difference(before.convert("L"), after.convert("L")).point([0] * 96 + [255] * 160)
    blocks = np.asarray(detail.reduce(4))
    return bool(blocks.max() >= 96 and blocks.sum() >= 240)


class View:
    def __init__(self, label, pictures, valid, *, mirror=False, live=False):
        self.label = label
        self.mirror = mirror
        self.live = live
        self.unsupported = False
        self.pictures = tuple(pictures[-3:])
        self.valid = valid

    def images(self):
        result = []
        for picture in self.pictures:
            if picture.width > 960 or picture.height > 720:
                raise ValueError("video dimensions")
            data = io.BytesIO()
            if self.mirror:
                from PIL import ImageOps
                picture = ImageOps.mirror(picture)
            picture.convert("RGB").save(data, format="JPEG", quality=90)
            result.append(dict(type="image", mimeType="image/jpeg", data=base64.b64encode(data.getvalue()).decode("ascii")))
        return result


class WindowShare:
    def __init__(self):
        self.picture = self.task = None
        self.revision = 0
        self.offered = False
        self.ready = asyncio.Event()

    async def wait_frame(self):
        self.ready.clear()
        if self.picture is None:
            try:
                await asyncio.wait_for(self.ready.wait(), 0.12)
            except asyncio.TimeoutError:
                pass

    def stop(self):
        if self.task:
            self.task.cancel()
        self.task = self.picture = None
        self.revision += 1

    def sync(self, active, choose=False):
        if not active:
            if self.offered:
                self.stop()
            self.offered = False
        elif choose or not self.offered:
            self.stop()
            self.offered = True
            self.task = asyncio.create_task(self.run())

    async def read(self, pipe):
        from PIL import Image
        size, = struct.unpack(">I", await pipe.readexactly(4))
        if size > 4_194_304:
            raise ValueError("window frame too large")
        picture = None
        if size:
            with Image.open(io.BytesIO(await pipe.readexactly(size)), formats=["JPEG"]) as image:
                if image.width > 960 or image.height > 720:
                    raise ValueError("window dimensions")
                picture = image.convert("RGB")
        if picture is None or self.picture is None or picture.size != self.picture.size or picture.tobytes() != self.picture.tobytes():
            self.revision += 1
            self.picture = picture
            if picture is not None:
                self.ready.set()

    async def run(self, *args):
        child = None
        try:
            child = await asyncio.create_subprocess_exec(
                str(root / "lab-share"), *args, stdout=asyncio.subprocess.PIPE,
                stdin=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            while self.task is asyncio.current_task():
                await self.read(child.stdout)
        except (asyncio.IncompleteReadError, ValueError, OSError):
            pass
        finally:
            if self.task is asyncio.current_task():
                self.task = self.picture = None
                self.revision += 1
            if child and child.returncode is None:
                try:
                    child.kill()
                except ProcessLookupError:
                    pass
                await child.wait()


class Participant:
    def __init__(self, uid, name):
        self.uid = uid
        self.name = name
        self.opus = discord.opus.Decoder()
        self.detector = webrtcvad.Vad(1)
        self.pre = deque(maxlen=12)
        self.preview = None
        self.preview_at = 0
        self.segment = 0
        self.overlap = None
        self.partial_at = 0
        self.partial_text = ""
        self.attempts = 0
        self.audio = []
        self.voiced = 0
        self.spoke = 0
        self.rate = None
        self.pictures = deque(maxlen=10)
        self.mirror = True
        self.video_epoch = 0
        self.turn = 0
        self.reset_video()

    def reset_video(self):
        self.video_epoch += 1
        self.decoder = self.depacket = self.codec = None
        self.pictures.clear()
        self.last_frame = 0
        self.requested_frame = 0
        self.last_sequence = None
        self.reorder = {}
        self.gap_at = None
        self.extended_sequence = None
        self.reported = 0
        self.report_start = 0
        self.report_count = 0
        self.report_lost = 0
        self.video_stats = dict(markers=0, assembled=0, decrypted=0, decoded_frames=0, gaps=0, backwards=0, reports=0)

    def media(self, state, kind, payload):
        if not state.dave_protocol_version:
            return payload
        if not state.can_encrypt:
            return None
        return state.dave_session.decrypt(self.uid, kind, payload)

    def hear(self, state, payload):
        if payload == b"\xf8\xff\xfe":
            return
        packet = self.media(state, davey.MediaType.audio, payload)
        if not packet:
            return
        audio = audioop.tomono(self.opus.decode(packet, fec=False), 2, 0.5, 0.5)
        data, self.rate = audioop.ratecv(audio, 2, 1, 48000, 16000, self.rate)
        self.listen_pcm(data)

    def listen_pcm(self, data):
        for offset in range(0, len(data) - 639, 640):
            frame = data[offset:offset + 640]
            if self.detector.is_speech(frame, 16000) and audioop.rms(frame, 2) > 52:
                if not self.audio:
                    self.segment += 1
                    self.overlap = None
                    self.attempts = self.partial_at = 0
                    self.partial_text = ""
                    self.audio.extend(self.pre)
                    self.pre.clear()
                self.spoke = time.monotonic()
                self.voiced += 1
            if self.audio or self.voiced:
                self.audio.append(frame)
            else:
                self.pre.append(frame)

    def pause(self):
        if self.preview and self.preview_at == self.spoke and self.preview.done() and not self.preview.cancelled() and not self.preview.exception():
            text = self.preview.result() or ""
            if re.search(r"(?:[?？!]|(?:해|줘|야|자|어|요|돼|봐|다|지|네)[.。]?)$", text) and not text.endswith(("는데요.", "그리고요.")):
                return 0.18
        return 0.24 if self.voiced < 22 else 0.36

    def utterance(self, now):
        if not self.audio or (now - self.spoke < self.pause() and len(self.audio) < 650):
            return None
        data = b"".join(self.audio) if self.voiced >= 6 else None
        self.voiced = 0
        self.audio.clear()
        return data

    def ordered(self, state, codec, payload, sequence, timestamp, marker, nack):
        if self.last_sequence is None or self.codec != codec:
            self.watch(state, codec, payload, sequence, timestamp, marker)
            return
        distance = (sequence - self.last_sequence) & 65535
        if not 0 < distance < 32768:
            return
        self.reorder[sequence] = (payload, timestamp, marker)
        while self.reorder:
            first = (self.last_sequence + 1) & 65535
            if first not in self.reorder:
                now = time.monotonic()
                first = min(self.reorder, key=lambda n: (n - self.last_sequence) & 65535)
                lost = (first - self.last_sequence - 1) & 65535
                if lost <= 17 and len(self.reorder) < 80:
                    if self.gap_at is None:
                        self.gap_at = now
                        nack((self.last_sequence + 1) & 65535, lost)
                    if now - self.gap_at < 0.085:
                        return
            self.gap_at = None
            data, stamp, end = self.reorder.pop(first)
            self.watch(state, codec, data, first, stamp, end)

    def watch(self, state, codec, payload, sequence, timestamp, marker):
        if self.codec != codec:
            self.reset_video()
            self.depacket = getattr(native, codec + "Depacketizer")()
            self.decoder = av.CodecContext.create({"H265": "hevc", "AV1": "libdav1d"}.get(codec, codec.lower()), "r")
            self.decoder.thread_count = 1
            self.codec = codec
        if self.last_sequence is None:
            self.extended_sequence = self.report_start = sequence
        else:
            step = (sequence - self.last_sequence + 32768) % 65536 - 32768
            if step <= 0:
                self.video_stats["backwards"] += 1
                return
            if step > 1:
                self.video_stats["gaps"] += step - 1
            self.extended_sequence += step
        self.last_sequence = sequence
        self.report_count += 1
        self.video_stats["markers"] += int(marker)
        if not payload:
            return
        unit = self.depacket.push_packet(payload, marker, sequence, timestamp)
        if not unit:
            return
        self.video_stats["assembled"] += 1
        frame = self.media(state, davey.MediaType.video, bytes(unit))
        if not frame:
            return
        self.video_stats["decrypted"] += 1
        for decoded in self.decoder.decode(av.Packet(frame)):
            self.video_stats["decoded_frames"] += 1
            now = time.monotonic()
            if now - self.last_frame < 1 / 15:
                continue
            ratio = min(640 / decoded.width, 480 / decoded.height, 1)
            picture = decoded.reformat(int(decoded.width * ratio), int(decoded.height * ratio), format="rgb24").to_image()
            self.remember_frame(now, picture)

    def remember_frame(self, now, picture):
        if len(self.pictures) >= 2 and now - self.pictures[-2][0] < 0.28:
            self.pictures.pop()
        self.pictures.append((now, picture))
        self.last_frame = now

    def latest_frame(self, now):
        if self.pictures and now - self.pictures[-1][0] < 2.6:
            return self.pictures[-1][1]

    def glimpse(self, now):
        frames = [im for t, im in self.pictures if now - t < 2.6]
        if len(frames) >= 2:
            last = np.asarray(frames[-1].resize((32, 24)).convert("L"), dtype=np.int16)
            delta = max(np.abs(np.asarray(im.resize((32, 24)).convert("L")) - last).mean() for im in frames[:-1])
            if delta < 3 and not any(scene_changed(old, frames[-1]) for old in frames[:-1]):
                return [frames[-1]]
        if len(frames) < 3:
            return frames
        return [frames[0], frames[len(frames) // 2], frames[-1]]


if __name__ == "__main__" and sys.argv[1:] == ["--listen"]:
    listen_loop()
