import asyncio
import os
import struct
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace as User
from unittest.mock import AsyncMock, patch

sys.path.insert(0, sys.argv.pop(1) if len(sys.argv) > 1 else str(Path(__file__).resolve().parents[1]))
from discord_live import CallSocket, Draft, Lab, Voice
from lab_dialog import Dialogue
from lab_media import WindowShare, Models, Phrases, Speech, VoiceFilter, echoed_terms, spoken_text, nacl, np, unseal


class Routing(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        app = self.app = Lab(True)
        app.dialogue.profiles = lambda: []
        await app._async_setup_hook()
        app.owner = 1
        app.plain = True
        app._connection.user = User(id=10, name="메타몽 실험")
        app.room = User(id=99, voice_states={1: User(self_video=False)}, name="일반")
        app.room.guild = User(id=88, voice_channels=[app.room], get_member=lambda uid: User(display_name=str(uid)))
        app.voice = User(channel=app.room, is_connected=lambda: True, subscribe=AsyncMock(), video=True, stop=lambda: None)
        app.say = AsyncMock(return_value="응")
        app.agent = AsyncMock(return_value={"reply": "응, 여기 있어."})
        await app.sync_people()

    async def asyncTearDown(self):
        self.app.pool.shutdown()

    def text(self, content, uid=1):
        return User(id=777, created_at=User(isoformat=lambda: "2026-12-15T00:00:00Z"), author=User(id=uid, bot=False, display_name=str(uid)), mentions=[], role_mentions=[],
                    mention_everyone=False, channel=self.app.room, guild=self.app.room.guild, content=content,
                    reply=AsyncMock(), add_reaction=AsyncMock())

    def test_call_vocabulary(self):
        self.assertTrue(echoed_terms("메타몽, 온드라, 디스코드, 깃허브"))
        self.assertTrue(echoed_terms("카메라 화면 공유 " * 3))
        self.assertFalse(echoed_terms("온드라 최근 PR 하나 확인해줘"))
        self.assertEqual(spoken_text({"text": "최근 커밋 세계 확인해서 요약해 줘"}), "최근 커밋 세 개 확인해서 요약해 줘")
        self.assertEqual(spoken_text({"text": "최근 커밋 세계 삭제해줘"}), "최근 커밋 세계 삭제해줘")
        self.assertEqual(spoken_text({"text": "세계 뉴스 알려줘"}), "세계 뉴스 알려줘")

    async def test_mixed(self):
        room = self.app.room
        first = self.text("안녕")
        await self.app.on_message(first)
        await self.app.reply(*self.app.pending.popleft())
        self.app.say.assert_awaited_once()
        first.reply.assert_not_awaited()
        room.voice_states.clear()
        await self.app.sync_people()
        other = self.text("<@10> 아까 뭐라고 했어")
        await self.app.on_message(other)
        await self.app.reply(*self.app.pending.popleft())
        other.reply.assert_awaited_once()
        self.assertEqual(len(self.app.memory(1, ("room", 99), False)), 2)
        self.assertFalse(self.app.memory(2, ("room", 99), False))
        self.assertFalse(self.app.memory(1, ("dm", 1), False))
        await self.app.on_message(self.text("기억 지워"))
        self.assertFalse(self.app.history)

    async def test_participation(self):
        self.app.room.voice_states[2] = User(self_video=True)
        await self.app.sync_people()
        self.assertFalse(self.app.allowed_video(2))
        await self.app.on_message(self.text("참여", 2))
        self.assertTrue(self.app.allowed_video(2))
        await self.app.on_message(self.text("질문", 2))
        self.assertEqual(self.app.pending[0][0].uid, 2)
        await self.app.on_message(self.text("그만", 2))
        self.assertFalse(self.app.allowed_video(2))
        self.assertFalse(self.app.pending)

    async def test_commands(self):
        self.app.connect_room = AsyncMock()
        self.app.leave = AsyncMock()
        await self.app.on_message(self.text("이 음성 방 들어와"))
        self.app.connect_room.assert_awaited_once_with(self.app.room)
        await self.app.on_message(self.text("나가"))
        self.app.leave.assert_awaited_once()

    async def test_sinks(self):
        ws = User(send_as_json=AsyncMock())
        voice = User(audio={1: 7, 2: 8}, camera={2: 9}, video=True, is_connected=lambda: True,
                     client=self.app, subscribed=None)
        await Voice.subscribe(voice, ws)
        ws.send_as_json.assert_awaited_once_with({"op": 15, "d": {"any": 0, "7": 100}})

    async def test_dm_is_private(self):
        dm = self.text("질문")
        dm.guild = None
        await self.app.on_message(dm)
        await self.app.reply(*self.app.pending.popleft())
        dm.reply.assert_awaited_once()
        self.app.say.assert_not_awaited()
        self.assertFalse(self.app.memory(1, ("room", 99), True))

    async def test_outside(self):
        self.app.voice = None
        message = self.text("이제 뭐 하지?")
        await self.app.on_message(message)
        await self.app.reply(*self.app.pending.popleft())
        self.app.say.assert_not_awaited()
        message.reply.assert_awaited_once()
        self.assertNotIn("file", message.reply.await_args.kwargs)

    async def test_stream(self):
        model = Models()
        source = Speech()
        def generate(**kwargs):
            self.assertTrue(kwargs["stream"])
            yield User(sample_rate=24000, audio=np.ones(1200, dtype=np.float32) * 0.25)
            self.assertGreater(source.audio.qsize(), 0)
            yield User(sample_rate=24000, audio=np.ones(1200, dtype=np.float32) * 0.25)
        model.tts = User(generate_custom_voice=generate)
        line = "아, 놀자? 좋아! 내가 먼저 낼게. 바나나."
        self.assertEqual(model.stream(source, (), line), line)
        self.assertEqual(len(source.read()), 3840)
        source.cleanup()
        self.assertFalse(source.read())

    async def test_reply_channels(self):
        done = asyncio.get_running_loop().create_future()
        self.app.turns["first"] = done
        self.app.resolve({"id": "late", "reply": "no"})
        self.assertFalse(done.done())
        self.app.resolve({"id": "first", "reply": "yes"})
        self.assertEqual(done.result()["reply"], "yes")

    async def test_audio_edges(self):
        speech = Speech()
        silence = bytes(3840)
        voice = bytes([1, 8]) * 1920
        speech.put(silence * 50 + voice * 2 + silence * 40 + voice * 3 + silence * 30)
        speech.finish()
        data = list(iter(speech.read, b""))
        self.assertEqual(data.count(voice), 5)
        self.assertEqual(len(data), 4 + 5 + 12 + 5 + 8)
        self.assertEqual(speech.underflows, 0)

    async def test_stream_pacing(self):
        speech = Speech()
        voice = bytes([1, 8]) * 1920
        speech.put(voice * 20)
        speech.measure(0.36, 0.4)
        self.assertFalse(speech.primed)
        speech.put(voice * 40)
        speech.measure(1.3, 1.2)
        self.assertFalse(speech.primed)
        speech.measure(1.3, 1.6)
        self.assertTrue(speech.primed)
        fast = Speech()
        fast.put(voice * 20)
        fast.measure(0.12, 0.4)
        self.assertTrue(fast.primed)

    async def test_single_stream_across_sentences(self):
        model = Models()
        calls = []
        def generate(**kwargs):
            calls.append(kwargs["text"])
            yield User(sample_rate=24000, audio=np.ones(1200, dtype=np.float32) * 0.25)
        model.tts = User(generate_custom_voice=generate)
        speech = Speech()
        model.stream(speech, ("3xhaust",), "네, 3xhaust. 오늘은 뭐 하고 있었어?")
        self.assertEqual(calls, ["네. 오늘은 뭐 하고 있었어?"])
        self.assertTrue(speech.started)
        self.assertTrue(list(iter(speech.read, b"")))
        self.assertEqual(speech.underflows, 0)

    async def test_voice_transition(self):
        steps = []
        session = User(process_welcome=lambda msg: steps.append("welcome"),
                       prepare_transition=lambda tid, version: steps.append((tid, version)), ready=True)
        state = User(voice_client=User(client=self.app), dave_session=session, dave_protocol_version=1,
                     dave_pending_transitions={})
        ws = User(_connection=state, MLS_WELCOME=30, MLS_ANNOUNCE_COMMIT_TRANSITION=29,
                  send_transition_ready=AsyncMock())
        await CallSocket.received_binary_message(ws, bytes([0, 1, 30, 0, 0]))
        self.assertEqual(steps, ["welcome", (0, 1)])
        ws.send_transition_ready.assert_not_awaited()
        await CallSocket.received_binary_message(ws, bytes([0, 2, 30, 0, 7]))
        ws.send_transition_ready.assert_awaited_once_with(7)
        self.assertEqual(state.dave_pending_transitions[7], 1)

    async def test_speech_filter(self):
        scores = np.zeros(521)
        scores[0] = 0.75
        self.assertTrue(VoiceFilter.speech(scores))
        for event in (13, 36, 42, 43, 44, 45):
            scores[event] = 0.83
            self.assertFalse(VoiceFilter.speech(scores))
            scores[event] = 0
        self.assertFalse(VoiceFilter().accepts(np.zeros(12000, dtype=np.float32)))

    async def test_no_noise_interruption(self):
        self.app.current = 1
        task = self.app.active = asyncio.create_task(asyncio.sleep(5))
        person = self.app.people[1]
        try:
            for result in ("", "응", "아까 말한 거 기억나?"):
                self.app.models.transcribe = lambda pcm: result
                await self.app.recognize(person, b"test", time.monotonic(), [])
                await asyncio.sleep(0)
                self.assertFalse(task.done())
            self.assertEqual([job[1] for job in self.app.pending], ["응 아까 말한 거 기억나?"])
            self.app.models.transcribe = lambda pcm: "멈춰."
            await self.app.recognize(person, b"test", time.monotonic(), [])
            await asyncio.sleep(0)
            self.assertTrue(task.cancelled())
        finally:
            task.cancel()

    async def test_short_acknowledgements(self):
        good = [{"avg_logprob": -0.45, "no_speech_prob": 0.04}]
        for word in ("야", "네", "응", "안녕"):
            self.assertEqual(spoken_text({"segments": good, "text": word}), word)
        for word in ("콜록", "(헛기침)", "[coughing]", "..."):
            self.assertEqual(spoken_text({"segments": good, "text": word}), "")
        self.assertFalse(spoken_text({"segments": [{"avg_logprob": -1.8}], "text": "네"}))

    async def test_handle_and_camera(self):
        self.assertEqual(Models.for_voice("네, 3xhaust.", "3xhaust"), "네.")
        self.assertEqual(Models.for_voice("네, 3x...", "3xhaust"), "네")
        await self.app.on_message(self.text("카메라 보여?"))
        await self.app.reply(*self.app.pending.popleft())
        self.assertIn("꺼져", self.app.say.await_args.args[2])
        self.app.agent.assert_not_awaited()

    async def test_complete_reply(self):
        text = "아, 놀자? 좋아! 내가 먼저 낼게. " + "끝말잇기 할까? " * 12 + "내 첫 단어는 바나나."
        self.assertEqual(" ".join(Models.segments(text)), text)
        self.assertNotIn("ㅋㅋ", Models.for_voice("네 ㅋㅋ 좋아", "친구"))

    async def test_provider_fallback(self):
        dialog = Dialogue()
        dialog.profiles = lambda: [("a", "anthropic/model"), ("b", "openai-codex/model")]
        dialog.ask = AsyncMock(side_effect=[asyncio.TimeoutError(), "이어지는 답변"])
        self.assertEqual(await dialog.answer("질문"), ("이어지는 답변", "openai-codex"))
        self.assertEqual(dialog.ask.await_count, 2)

    async def test_speaker_separation(self):
        scope = ("room", 99)
        for uid in (1, 2, 2, 1):
            self.app.history.append((uid, scope, ("이름", "질문", "답")))
        self.assertEqual([name for name, _, _ in self.app.memory(1, scope, True)], ["친구", "친구2", "친구2", "친구"])
        self.assertEqual(len(self.app.memory(1, scope, False)), 2)

    async def test_camera_request(self):
        person = self.app.people[1]
        packets = []
        voice = User(camera={1: 22}, video=True, client=self.app,
                     _connection=User(ssrc=33, send_packet=packets.append),
                     _encrypt_aead_xchacha20_poly1305_rtpsize=lambda h, b: h + b)
        now = time.monotonic()
        Voice.refresh_camera(voice, person, now)
        self.assertFalse(packets)
        self.app.room.voice_states[1].self_video = True
        Voice.refresh_camera(voice, person, now)
        Voice.refresh_camera(voice, person, now + 0.5)
        self.assertEqual(packets, [struct.pack(">BBHII", 0x81, 206, 2, 33, 22)])
        person.last_frame = now + 2
        Voice.refresh_camera(voice, person, now + 2.5)
        self.assertEqual(len(packets), 1)

    async def test_camera_refresh(self):
        app = self.app
        app.room.voice_states[1].self_video = True
        await app.on_message(self.text("나 안 보여?"))
        app.people[1].pictures.append((time.monotonic(), object()))
        await app.reply(*app.pending.popleft())
        self.assertIn("보여", app.say.await_args.args[2])
        app.room.voice_states[1].self_video = False
        await app.sync_people()
        self.assertFalse(app.people[1].pictures)

    async def test_caption_only(self):
        app = self.app
        app.room.voice_states[1].self_video = True
        app.dialogue.profiles = lambda: [("test", "test")]
        app.dialogue.answer = AsyncMock(return_value=("빨간 공이네.", "anthropic"))
        app.models.describe = lambda images, question: "red ball"
        app.agent = Lab.agent.__get__(app)
        await app.on_message(self.text("이거 뭐야?"))
        app.people[1].pictures.append((time.monotonic(), object()))
        work = asyncio.create_task(app.reply(*app.pending.popleft()))
        await asyncio.sleep(0)
        token = next(iter(app.turns))
        app.resolve(dict(id=token, style="", memory=""))
        await work
        prompt = app.dialogue.answer.await_args.args[0]
        self.assertIn("red ball", prompt)
        self.assertNotIn("object at", prompt)
        self.assertEqual(app.say.await_args.args[2], "빨간 공이네.")

    async def test_stream_does_not_repeat_or_drop(self):
        line = "그럼 끝말잇기 하자. 내가 먼저 할게. 사과!"
        prefix = Dialogue.first_clause(line)
        self.assertEqual(prefix, "그럼 끝말잇기 하자.")
        self.assertFalse(Dialogue.first_clause("아, 놀자?"))
        self.assertFalse(Dialogue.first_clause("응,"))
        feed = Phrases(prefix)
        feed.finish(line)
        self.assertEqual(" ".join(feed), line)

    async def test_fresh_audio_supersedes_unsent_reply(self):
        app = self.app
        person = app.people[1]
        app.phase = "thinking"
        now = time.monotonic()
        app.following = (person, "그게", None, [], now - 0.5)
        app.active = asyncio.create_task(asyncio.sleep(3))
        preview = asyncio.get_running_loop().create_future()
        preview.set_result("아니고 이거야")
        await app.recognize(person, b"", now, [], preview)
        await asyncio.sleep(0)
        self.assertTrue(app.active.cancelled())
        self.assertEqual(app.pending[0][1], "그게 아니고 이거야")

    async def test_stream_starts_before_answer_finishes(self):
        app = self.app
        started = asyncio.Event()
        async def say(uid, args, feed, at):
            started.set()
            self.assertEqual(feed.first, "먼저 말할게.")
            return await asyncio.to_thread(" ".join, feed)
        async def answer(person, question, message, pictures, context, begin):
            begin("먼저 말할게.")
            await asyncio.wait_for(started.wait(), 1)
            return {"reply": "먼저 말할게. 끝까지 들려?"}
        app.say = say
        app.agent = answer
        await app.reply(app.people[1], "테스트", None, [], time.monotonic())
        self.assertEqual(app.history[-1][2][2], "먼저 말할게. 끝까지 들려?")

    async def test_imported_memory_scope(self):
        rows = [
            dict(kind="person", who="1", channel="room", text="여기"),
            dict(kind="person", who="2", channel="room", text="다른 사람"),
            dict(kind="person", who="1", channel="other", text="다른 방"),
            dict(kind="person", who="1", channel="original", dm=True, text="비공개"),
            dict(kind="place", channel="room", text="장소"),
            dict(kind="lesson", text="공통"),
        ]
        self.assertEqual(Dialogue.memory(rows, "1", "room", False).splitlines(), ["여기", "장소", "공통"])
        self.assertEqual(Dialogue.memory(rows, "1", "new", True).splitlines(), ["비공개", "공통"])
        self.assertEqual(Dialogue.memory(rows, "2", "new", True), "공통")

    async def test_no_duplicate_after_provider_failure(self):
        d = Dialogue()
        d.profiles = lambda: [("first", "anthropic/a"), ("second", "openai-codex/b")]
        called = []
        async def ask(directory, model, prompt, begin):
            begin("이미 나온 문장.")
            raise asyncio.TimeoutError()
        d.ask = ask
        result, provider = await d.answer("질문", called.append)
        self.assertEqual(called, [result])
        self.assertEqual(provider, "anthropic")

    async def test_does_not_keep_asking(self):
        history = [("친구", "나랑 놀자", "바로 시작하자. 사과!")]
        self.assertTrue(Dialogue.quiet("응.", history))
        self.assertFalse(Dialogue.quiet("응?", history))
        self.assertFalse(Dialogue.quiet("응.", [("친구", "심심해", "내가 문제 낼까?")]))
        self.assertEqual(Dialogue.natural("난 사과 좋아해. 너는?", "사과 좋아해?", history), "난 사과 좋아해.")
        self.assertEqual(Dialogue.natural("[pass]", "그렇구나", history), "")
        self.assertEqual(Dialogue.natural("첫 문제. 수도는?", "퀴즈 해줘", history), "첫 문제. 수도는?")
        self.assertFalse(Dialogue.first_clause("지금 뭐 하고 싶어?"))

    async def test_interrupt_before_stale_audio(self):
        app = self.app
        p = app.people[1]
        app.phase = "speaking"
        app.current = 1
        t = time.monotonic()
        app.active = asyncio.create_task(asyncio.sleep(5))
        app.following = (p, "이거 뭐야?", None, [], t - 1)
        async def recognized(text, stamp):
            done = asyncio.get_running_loop().create_future()
            done.set_result(text)
            await app.recognize(p, b"", stamp, [], done)
        await recognized("응.", t - 0.3)
        self.assertFalse(app.active.cancelling())
        await recognized("아니 그거 말고", t)
        await asyncio.sleep(0)
        self.assertTrue(app.active.cancelled())
        await recognized("느리게 도착한 문장", t - 0.1)
        self.assertEqual([entry[1] for entry in app.pending], ["아니 그거 말고"])
        self.assertIn("끊김", app.history[-1][2][-1])

    async def test_latest_chat(self):
        app = self.app
        first = self.text("아까")
        app.following = (app.people[1], "아까", first, [], time.monotonic())
        app.active = asyncio.create_task(asyncio.sleep(3))
        app.phase = "thinking"
        await app.on_message(self.text("말한 거"))
        await app.on_message(self.text("기억나?"))
        await asyncio.sleep(0)
        self.assertTrue(app.active.cancelled())
        self.assertEqual([job[1] for job in app.pending], ["아까 말한 거 기억나?"])

    async def test_latest_frame_only(self):
        app = self.app
        from PIL import Image
        p = app.people[1]
        app.room.voice_states[1].self_stream = True
        self.assertTrue(app.sharing(1))
        self.assertFalse(app.sharing(2))
        app.screen.picture = Image.new("RGB", (32, 32), "red")
        self.assertFalse(app.want_screen(1, "카메라에 보여?"))
        self.assertTrue(app.want_screen(1, "화면 공유 뭐야?"))
        def describe(images, question, screen):
            if images[-1].getpixel((0, 0))[0] == 255:
                app.screen.picture = Image.new("RGB", (32, 32), "blue")
                app.screen.revision += 1
                return "red"
            return "blue"
        app.models.describe = describe
        self.assertIn("blue", await app.observe(p, "화면 공유 뭐야?", []))
        self.assertTrue(app.valid())
        app.room.voice_states[1].self_stream = False
        self.assertFalse(app.valid())
        app.screen.stop()
        self.assertIsNone(app.screen.picture)

    async def test_picker_does_not_repeat(self):
        share = WindowShare()
        share.run = AsyncMock()
        share.sync(True)
        await asyncio.sleep(0)
        share.sync(True)
        share.stop()
        share.sync(True)
        await asyncio.sleep(0)
        share.run.assert_awaited_once()
        share.sync(False)
        share.sync(True)
        await asyncio.sleep(0)
        self.assertEqual(share.run.await_count, 2)
        share.sync(False)

    async def test_window_pipe(self):
        exe = Path(sys.modules["lab_media"].__file__).parent / "lab-share"
        proc = await asyncio.create_subprocess_exec(str(exe), "--self-test", stdout=asyncio.subprocess.PIPE)
        share = WindowShare()
        await share.read(proc.stdout)
        self.assertEqual(share.picture.size, (160, 90))
        await share.read(proc.stdout)
        self.assertIsNone(share.picture)
        self.assertEqual(await proc.wait(), 0)

    async def test_reordered_camera(self):
        person = self.app.people[1]
        person.last_sequence = 65534
        person.codec = "H264"
        delivered = []
        requests = []
        def watch(state, codec, data, seq, stamp, marker):
            delivered.append(seq)
            person.last_sequence = seq
        person.watch = watch
        for seq in [0, 1, 65535, 1, 2]:
            person.ordered(None, "H264", b"test", seq, 0, False, lambda a, b: requests.append((a, b)))
        self.assertEqual(requests, [(65535, 1)])
        self.assertEqual(delivered, [65535, 0, 1, 2])

    async def test_voice_revision(self):
        person = self.app.people[1]
        person.turn = time.monotonic()
        await self.app.reply(person, "끝난 얘기", None, [], person.turn - 1)
        self.app.agent.assert_not_awaited()
        self.app.say.assert_not_awaited()

    async def test_motion_and_snapshot(self):
        from PIL import Image
        app = self.app
        p = app.people[1]
        app.room.voice_states[1].self_video = True
        seen = []
        for i, color in enumerate(("red", "green", "blue")):
            p.pictures.append((time.monotonic() - (2 - i) / 3, Image.new("RGB", (32, 32), color)))
        app.models.describe = lambda images, text: seen.append(len(images)) or "blue"
        await app.observe(p, "이거 무슨 색이야?", [])
        await app.observe(p, "방금 뭐가 바뀌었어?", [])
        self.assertEqual(seen, [1, 3])

    async def test_warm_checks_replay_whole_line(self):
        model = Models()
        calls = []
        def generate(**kwargs):
            calls.append(kwargs["text"])
            yield User(sample_rate=24000, audio=np.ones(12000, dtype=np.float32) * 0.25)
        model.tts = User(generate_custom_voice=generate)
        model.warm()
        for _ in range(2):
            out = Speech()
            self.assertEqual(model.speak("응, 보여.", out), "응, 보여.")
            self.assertTrue(out.primed)
            self.assertGreater(len(list(iter(out.read, b""))), 24)
            self.assertFalse(out.underflows)
        self.assertEqual(calls.count("응, 보여."), 1)

    async def start_partial(self, text="나랑 놀자.", answer="사과로 시작하자!"):
        app = self.app
        p = app.people[1]
        p.voiced = 24
        p.audio = [bytes(640)] * p.voiced
        p.spoke = time.monotonic()
        app.ready_models = True
        app.listener = User(lock=asyncio.Lock(), listen=AsyncMock(return_value=text))
        app.dialogue.profiles = lambda: [("test", "test")]
        app.dialogue.preferences = lambda *args: ("", "")
        app.ahead.answer = AsyncMock(return_value=(answer, "test"))
        def stream(source, args, words):
            source.put(bytes([1, 8]) * 1920)
            source.finish()
            return words
        app.models.stream = stream
        app.preview(p, p.spoke + 0.01)
        await p.preview
        await asyncio.sleep(0)
        draft = app.draft
        self.assertIsNotNone(draft)
        await draft.task
        if draft.synthesis:
            await draft.synthesis
        return draft

    async def finish_partial(self, draft, text):
        p = draft.person
        p.voiced = 0
        p.audio.clear()
        p.spoke = time.monotonic()
        final = asyncio.get_running_loop().create_future()
        final.set_result(text)
        await self.app.recognize(p, b"", p.spoke, [], final)

    async def test_work_requires_final_owner_request(self):
        app = self.app
        with patch("discord_live.notify") as notify:
            draft = await self.start_partial("최근 커밋 확인해 줘", "(work)")
            self.assertFalse(draft.synthesis)
            self.assertFalse(any(c.args[0] == "turn" for c in notify.call_args_list))
            await self.finish_partial(draft, "최근 커밋 확인해 줘")
            await app.reply(*app.pending.popleft())
            work = [c.kwargs for c in notify.call_args_list if c.args[0] == "turn"]
            self.assertEqual(len(work), 1)
            self.assertEqual(work[0]["message"]["content"], "최근 커밋 확인해 줘")
            self.assertEqual(work[0]["room"], "99")
            self.assertEqual(work[0]["message"]["author"]["id"], "1")
            self.assertTrue(work[0]["message"]["id"].startswith("voice-"))
            app.say.assert_not_awaited()
            self.assertFalse(app.active)

    async def test_work_draft_can_be_retracted(self):
        with patch("discord_live.notify") as notify:
            draft = await self.start_partial("파일 확인해 줘", "(work)")
            await self.finish_partial(draft, "파일 확인해 줘 아니 하지 마")
            await self.app.reply(*self.app.pending.popleft())
            self.assertFalse(any(c.args[0] == "turn" for c in notify.call_args_list))

    async def test_owner_work_and_private_channels(self):
        app = self.app
        app.agent = Lab.agent.__get__(app)
        with patch("discord_live.notify") as notify:
            m = self.text("진행 중인 일 확인해줘")
            await app.on_message(m)
            await app.reply(*app.pending.popleft())
            app.say.assert_not_awaited()
            turns = [c.kwargs for c in notify.call_args_list if c.args[0] == "turn"]
            self.assertEqual(turns[0]["message"]["id"], "777")
            self.assertEqual(turns[0]["room"], "99")
            m.guild = None
            m.channel = User(id=456)
            await app.on_message(m)
            await app.reply(*app.pending.popleft())
            turns = [c.kwargs for c in notify.call_args_list if c.args[0] == "turn"]
            self.assertIsNone(turns[1]["room"])
            self.assertIsNone(turns[1]["message"]["guild"])
            self.assertFalse(turns[1]["recent"])
            self.assertTrue(app.dispatch_request(app.personal(User(id=2, display_name="친구")), "실행", None, []))
            app.room.voice_states.clear()
            self.assertFalse(app.dispatch_request(app.people[1], "실행", None, []))
            self.assertEqual(app.metrics["requests"], 2)

    async def test_result_requires_same_room_and_fresh_delivery(self):
        app = self.app
        data = dict(id="r", uid="1", room="99", reply="확인했어.", expires=time.time() + 10)
        with patch("discord_live.notify") as notify:
            for bad in [dict(room="98"), dict(uid="2"), dict(expires=0)]:
                app.resolve({**data, **bad})
            self.assertFalse(app.results)
            app.resolve(data)
            self.assertEqual(len(app.results), 1)
            app.room.voice_states.clear()
            await app.result(app.people[1], app.results.popleft())
            app.say.assert_not_awaited()
            notify.assert_called_with("spoken", id="r", ok=False)

    async def test_ordinary_work_stream_never_says_the_marker(self):
        app = self.app
        app.agent = Lab.agent.__get__(app)
        app.dialogue.profiles = lambda: [("test", "test")]
        async def work(prompt, start):
            start("(work)")
            return "(work)", "test"
        app.dialogue.answer = work
        with patch("discord_live.notify") as notify:
            await app.on_message(self.text("알림 설정해줘"))
            task = asyncio.create_task(app.reply(*app.pending.popleft()))
            await asyncio.sleep(0)
            app.resolve(dict(id=next(iter(app.turns)), style="", memory=""))
            await task
            self.assertEqual(app.metrics["requests"], 1)
            app.say.assert_not_awaited()

    async def test_prepares_during_speech_without_output(self):
        app = self.app
        draft = await self.start_partial()
        self.assertTrue(draft.source.started)
        self.assertFalse(app.pending)
        self.assertFalse(app.history)
        app.say.assert_not_awaited()
        app.say.return_value = "사과로 시작하자!"
        await self.finish_partial(draft, "나랑 놀자")
        await app.reply(*app.pending.popleft())
        app.say.assert_awaited_once()
        self.assertIs(app.say.await_args.args[2], draft)
        app.agent.assert_not_awaited()
        self.assertEqual(app.metrics["reused"], 1)
        self.assertEqual(app.history[-1][2][1:], ("나랑 놀자", "사과로 시작하자!"))

    async def test_correction_drops_generated_audio(self):
        app = self.app
        draft = await self.start_partial()
        await self.finish_partial(draft, "나랑 놀자 말고 노래 추천해 줘.")
        self.assertTrue(draft.source.cancelled)
        self.assertIsNone(app.draft)
        await app.reply(*app.pending.popleft())
        app.agent.assert_awaited_once()
        app.say.assert_awaited_once()
        self.assertNotIsInstance(app.say.await_args.args[2], Draft)
        self.assertNotIn("사과", str(app.history))

    async def test_final_silence_is_not_a_turn(self):
        draft = await self.start_partial()
        await self.finish_partial(draft, "")
        self.assertIsNone(self.app.draft)
        self.assertFalse(self.app.history)
        self.assertFalse(self.app.pending)
        self.app.say.assert_not_awaited()

    async def test_other_speaker_cannot_take_draft(self):
        app = self.app
        draft = await self.start_partial()
        other = User(uid=2)
        self.assertIsNone(await app.use_draft(other, draft.text, [], time.monotonic()))
        self.assertIs(app.draft, draft)
        app.remove(1)
        self.assertIsNone(app.draft)
        self.assertTrue(draft.source.cancelled)
        app.say.assert_not_awaited()

    async def test_context_rechecked_after_partial(self):
        app = self.app
        draft = await self.start_partial()
        await self.finish_partial(draft, draft.text)
        app.history.append((2, ("room", 99), ("다른 사람", "다른 얘기", "그래")))
        await app.reply(*app.pending.popleft())
        app.agent.assert_awaited_once()
        self.assertTrue(draft.source.cancelled)

    async def test_pause_before_first_packet(self):
        app = self.app
        draft = await self.start_partial()
        p = draft.person
        app.voice._connection = User(dave_protocol_version=0)
        app.voice.source = None
        app.voice.ws = User(speak=AsyncMock())
        played = []
        app.voice.play = lambda source, after, **kw: (played.append(source), after(None))
        job = asyncio.create_task(Lab.say(app, p.uid, (p.name,), draft, time.monotonic()))
        await asyncio.sleep(0.06)
        self.assertFalse(played)
        app.voice.ws.speak.assert_not_awaited()
        p.voiced = 0
        await asyncio.wait_for(job, 1)
        self.assertEqual(played, [draft.source])
        app.discard()

    async def test_stale_frame_not_reused(self):
        from PIL import Image
        app = self.app
        p = app.people[1]
        app.room.voice_states[1].self_video = True
        p.pictures.append((time.monotonic(), Image.new("RGB", (32, 32), "red")))
        app.models.describe = lambda *args: "red"
        draft = await self.start_partial("이거 무슨 색이야?", "빨강.")
        p.pictures.append((time.monotonic(), Image.new("RGB", (32, 32), "blue")))
        await self.finish_partial(draft, draft.text)
        self.assertIsNone(app.draft)
        self.assertTrue(draft.closed)

    async def test_stream_cancel_unblocks_synthesis(self):
        app = self.app
        p = app.people[1]
        started = asyncio.Event()
        app.dialogue.preferences = lambda *args: ("", "")
        async def answer(prompt, begin):
            begin("내가 먼저 할게.")
            started.set()
            await asyncio.sleep(10)
        app.ahead.answer = answer
        app.models.stream = lambda speech, args, phrases: " ".join(phrases)
        draft = app.draft = Draft(p, app.room, "나랑 놀자", [])
        draft.task = asyncio.create_task(draft.run(app))
        await asyncio.wait_for(started.wait(), 1)
        app.discard()
        await asyncio.wait_for(draft.synthesis, 1)
        self.assertTrue(draft.source.cancelled)
        self.assertTrue(draft.task.cancelled())
        app.say.assert_not_awaited()

    async def test_korean_transcript_endings(self):
        self.assertEqual(Draft.key("방금 뭐 하기로 했지?"), Draft.key("방금 뭐 하기로 했지."))
        self.assertEqual(Draft.key("이거 무슨색?"), Draft.key("이거 무슨 색이야?"))
        self.assertEqual(Draft.key("이거 무슨색인지 알려줘."), Draft.key("이거 무슨 색인지 알려 줘."))
        self.assertNotEqual(Draft.key("이거 무슨색?"), Draft.key("이거 무슨 색인지 말하지 마."))
        self.assertNotEqual(Draft.key("그거 해줘."), Draft.key("그거 하지 마."))
        self.assertNotEqual(Draft.key("괜찮아?"), Draft.key("괜찮아."))

    async def test_correction_while_preparing(self):
        app = self.app
        draft = await self.start_partial()
        p = draft.person
        app.consider(p, p.segment, "아니 그건 됐고", False)
        self.assertTrue(draft.closed)
        self.assertTrue(draft.source.cancelled)
        app.say.assert_not_awaited()
        self.assertFalse(app.history)
        app.discard()

    async def test_prediction_requires_confirmed_ending(self):
        app = self.app
        draft = await self.start_partial("주말에 갈 곳 추천.")
        self.assertEqual(draft.text, "주말에 갈 곳 추천해 줘")
        await self.finish_partial(draft, "주말에 갈 곳 추천은 됐어.")
        self.assertTrue(draft.closed)
        self.assertFalse(app.history)
        app.say.assert_not_awaited()

    async def test_prediction_is_never_written_as_heard(self):
        app = self.app
        draft = await self.start_partial("우리 같이 놀.")
        self.assertEqual(draft.text, "우리 같이 놀자")
        await self.finish_partial(draft, "우리 같이 놀자!")
        await app.reply(*app.pending.popleft())
        self.assertIs(app.say.await_args.args[2], draft)
        self.assertEqual(app.history[-1][2][1], "우리 같이 놀자!")
        app.agent.assert_not_awaited()

    async def test_declined_or_crossed_speech_is_not_prefetched(self):
        app = self.app
        p = app.people[1]
        p.voiced = 25
        app.consider(p, p.segment, "이거 무슨 색이야?", False)
        self.assertIsNone(app.draft)
        app.dialogue.profiles = lambda: [("test", "test")]
        app.people[2] = User(voiced=12)
        app.consider(p, p.segment, "이거 무슨 색이야?", False)
        self.assertIsNone(app.draft)

    async def test_reading_mode_follows_the_request(self):
        for text in ("소설 하나 읽어줘", "아무 소설이나 읽어줘봐", "아 그거 말고 다른 책 읽어줘"):
            prompt = Dialogue.prompt(text, [], "", "", "", True)
            self.assertTrue(Dialogue.long_form(prompt))
        self.assertEqual(Dialogue.delivery("아무거나", [("친구", "소설 읽어줘", "어떤 거?")]), "낭독")
        self.assertEqual(Dialogue.delivery("아무거나", [("친구2", "소설 읽어줘", "어떤 거?")]), "대화")
        self.assertEqual(Dialogue.delivery("길게 말해봐", []), "긴 설명")
        self.assertEqual(Dialogue.delivery("이제 읽지 마", []), "대화")
        self.assertEqual(Dialogue.delivery("소설 좋아해?", []), "대화")

    async def test_story_stream_adds_only_new_words(self):
        first = "마당에 낯선 우산이 하나 있었다."
        second = first + " 비는 한 달째 내리지 않았다."
        end = second + " 우산 안에서 빗소리가 났다."
        phrases = Phrases(first)
        phrases.extend(second)
        phrases.extend(second)
        phrases.finish(end)
        self.assertEqual(" ".join(phrases), end)

    async def test_search_follows_interrupted_reading_without_a_second_model_roundtrip(self):
        app = self.app
        app.history.append((1, ("room", 99), ("친구", "마법학교 소설 읽어줘", "[답변 도중 끊김]")))
        with patch("discord_live.notify") as notify:
            await app.on_message(self.text("검색해봐 너가 검색해보고 ㄱㄱ"))
            await app.reply(*app.pending.popleft())
            app.agent.assert_not_awaited()
            self.assertIn("찾아볼게", app.say.await_args.args[2])
            turn = next(c.kwargs for c in notify.call_args_list if c.args[0] == "turn")
            self.assertIn("마법학교", turn["recent"][0][0])
            self.assertTrue(app.waiting(1, "직접 찾아봐"))
            self.assertFalse(app.waiting(1, "검색해봐 아니 하지마"))
            await app.on_message(self.text("직접 찾아봐"))
            await app.reply(*app.pending.popleft())
            self.assertEqual(app.metrics["requests"], 1)

    async def test_one_search_for_typed_and_spoken_repeats(self):
        app = self.app
        p = app.people[1]
        text = "검색해봐 너가 검색해보고 ㄱㄱ"
        with patch("discord_live.notify") as notify:
            first = app.dispatch_request(p, text, self.text(text), [], "(work) 잠깐, 찾아볼게.")
            self.assertEqual(first, "잠깐, 찾아볼게.")
            self.assertEqual(app.dispatch_request(p, text, None, [], "(work)"), "")
            app.requests["777"].created -= 6
            self.assertIn("찾는 중", app.dispatch_request(p, "검색해봐 너가 검색해보고", None, [], "(work)"))
            self.assertEqual(app.metrics["requests"], 1)
            self.assertEqual(sum(c.args[0] == "turn" for c in notify.call_args_list), 1)
            app.resolve(dict(id="r", origin="777", uid="1", room="99", reply="찾았어.", expires=time.time() + 10))
            self.assertFalse(app.waiting(1, text))
            self.assertEqual(len(app.results), 1)

    async def test_stop_while_waiting_dismisses_only_old_results(self):
        app = self.app
        p = app.people[1]
        with patch("discord_live.notify") as notify:
            app.dispatch_request(p, "책 찾아줘", self.text("책 찾아줘"), [], "(work)")
            await app.on_message(self.text("멈춰"))
            self.assertFalse(app.pending)
            data = dict(id="old", origin="777", uid="1", room="99", reply="찾았어", expires=time.time() + 10)
            app.resolve(data)
            notify.assert_called_with("spoken", id="old", ok=None)
            self.assertFalse(app.results)
            app.dispatch_request(p, "다른 책 찾아줘", None, [], "(work)")
            origin = list(app.requests)[-1]
            app.resolve({**data, "origin": origin, "id": "new"})
            self.assertEqual(len(app.results), 1)
            app.models.transcribe = lambda pcm: "그거 말고 끝말잇기 하자"
            await app.recognize(p, b"", time.monotonic(), [])
            await app.result(p, app.results.popleft())
            notify.assert_called_with("spoken", id="new", ok=None)
            app.say.assert_not_awaited()
            self.assertEqual(app.pending[-1][1], "그거 말고 끝말잇기 하자")

    async def test_two_fast_identical_messages_keep_one_question(self):
        app = self.app
        await app.on_message(self.text("검색해봐"))
        await app.on_message(self.text("검색해봐 ㄱㄱ"))
        self.assertEqual([item[1] for item in app.pending], ["검색해봐 ㄱㄱ"])

    async def test_chat_redirects_an_active_reading(self):
        app = self.app
        p = app.people[1]
        origin = self.text("소설 하나 읽어줘")
        app.following = (p, origin.content, origin, [], time.monotonic())
        app.current = 1
        app.phase = "speaking"
        app.active = asyncio.create_task(asyncio.sleep(5))
        stops = []
        app.voice.stop = lambda: stops.append(True)
        await app.on_message(self.text("응"))
        self.assertFalse(stops)
        await app.on_message(self.text("아 그거 말고 다른 이야기 해줘"))
        await asyncio.sleep(0)
        self.assertTrue(app.active.cancelled())
        self.assertEqual(len(stops), 1)
        self.assertEqual([job[1] for job in app.pending], ["아 그거 말고 다른 이야기 해줘"])
        self.assertIn("끊김", app.history[-1][2][-1])

    async def test_chat_stop_does_not_start_another_reply(self):
        app = self.app
        p = app.people[1]
        app.current = 1
        app.phase = "speaking"
        app.following = (p, "길게 말해봐", None, [], time.monotonic())
        app.active = asyncio.create_task(asyncio.sleep(5))
        await app.on_message(self.text("멈춰"))
        await asyncio.sleep(0)
        self.assertTrue(app.active.cancelled())
        self.assertFalse(app.pending)

    async def test_private_chat_cannot_interrupt_room(self):
        app = self.app
        app.current = 1
        app.phase = "speaking"
        app.following = (app.people[1], "길게 말해봐", None, [], time.monotonic())
        app.active = asyncio.create_task(asyncio.sleep(5))
        try:
            message = self.text("아 그거 말고 다른 이야기 해줘")
            message.guild = None
            await app.on_message(message)
            self.assertFalse(app.active.cancelling())
            self.assertEqual(app.metrics["interrupted"], 0)
        finally:
            app.active.cancel()

    async def test_retry_only_when_nothing_was_played(self):
        app = self.app
        app.voice._connection = User(dave_protocol_version=0)
        app.voice.source = None
        app.voice.ws = User(speak=AsyncMock())
        played, calls = [], []
        def stream(source, args, line):
            calls.append(line)
            if len(calls) == 2:
                source.put(bytes([1, 8]) * 1920)
            source.finish()
            return line
        app.models.stream = stream
        app.voice.play = lambda source, after, **kw: (played.append(source), after(None))
        result = await Lab.say(app, 1, ("친구",), "빨간색.", time.monotonic())
        self.assertEqual(result, "빨간색.")
        self.assertEqual(len(played), 1)
        self.assertEqual(calls, ["빨간색."] * 2)

    async def test_packet(self):
        key = os.urandom(32)
        head = struct.pack(">BBHIIHH", 0x90, 120, 3, 9, 7, 0xbede, 1)
        counter = struct.pack(">I", 1)
        payload = nacl.secret.Aead(key).encrypt(bytes(4) + b"audio", head, counter + bytes(20)).ciphertext
        self.assertEqual(unseal(head + payload + counter, key), b"audio")


if __name__ == "__main__":
    unittest.main()
