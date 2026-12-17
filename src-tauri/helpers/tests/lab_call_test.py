import asyncio
import io
import json
import tempfile
import os
import struct
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace as User
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, sys.argv.pop(1) if len(sys.argv) > 1 else str(Path(__file__).resolve().parents[1]))
from discord_live import CallSocket, Draft, Lab, Voice
from lab_computer import Computer, FinalSpeech, VoiceCommand
from lab_dialog import Dialogue, PublicLookup, TurnTaking
from lab_media import WindowShare, Models, Phrases, Speech, VoiceFilter, echoed_terms, spoken_text, nacl, np, unseal


class Routing(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        app = self.app = Lab(True)
        app.development = True
        app.dialogue.profiles = lambda: []
        await app._async_setup_hook()
        app.owner = 1
        app.plain = True
        app._connection.user = User(id=10, name="통화 테스트")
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

    async def speaking(self, choice="pass"):
        app = self.app
        person = app.people[1]
        app.phase = "speaking"
        app.current = 1
        app.following = (person, "어제 이야기 계속해 줘", None, [], time.monotonic() - 5)
        app.active = asyncio.create_task(asyncio.sleep(60))
        app.voice.source = Speech()
        app.voice.source.spoken = "첫 번째 부분."
        app.voice.source.saying = "두 번째 부분."
        app.voice.stop = Mock()
        app.dialogue.profiles = lambda: [True]
        app.dialogue.ways = lambda: "내 말투를 기억해"
        app.plan = AsyncMock(return_value=("편하게", "맞장구를 쳐도 계속 들려줘"))
        app.turn_taking.answer = AsyncMock(return_value=(choice, "test"))
        app.listener = User(listen=AsyncMock())
        task = app.active

        async def cleanup():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.addAsyncCleanup(cleanup)
        return person

    async def test_clock_and_prompt_have_no_scripted_exchanges(self):
        d = Dialogue()
        d.launch = AsyncMock()
        await d.connect("account", "test")
        role = d.launch.await_args.args[2]
        for key in ("clock", "lookup", "memory", "ways"):
            self.assertIn(key, role)
        for marker in ("예시", "예를 들어", "해리", "잠시만", '{"', "몇 시간", "검색해 볼게"):
            self.assertNotIn(marker, role)
        turn = TurnTaking()
        turn.launch = AsyncMock()
        await turn.connect("account", "test")
        turn_role, tools = turn.launch.await_args.args[2:4]
        self.assertEqual(tools, ["--no-tools"])
        self.assertNotIn("예시", turn_role)
        self.assertNotIn("lookup", turn_role)
        self.assertNotIn("quiet", role)
        clock = json.loads(d.prompt("최근 발언", [], "", "", "", True))["clock"]
        self.assertRegex(clock["local"], r"^\d{4}-\d{2}-\d{2}T\d\d:\d\d[+-]\d\d:\d\d$")
        self.assertTrue(clock["zone"])
        self.assertTrue(clock["weekday"])
        person = self.app.people[1]
        with patch.object(Dialogue, "clock", return_value={"local": "2026-12-15T23:59+09:00"}):
            draft = Draft(person, self.app.room, "시각", [])
            self.assertTrue(draft.matches(person, self.app.room, draft.text))
        with patch.object(Dialogue, "clock", return_value={"local": "2026-12-16T00:00+09:00"}):
            self.assertFalse(draft.matches(person, self.app.room, draft.text))

    async def test_audio_gain_tracks_overlap_without_losing_frames(self):
        subject = await self.speaking()
        app = self.app
        source = app.voice.source = Speech()
        voice = struct.pack("<h", 9000) * 1920
        source.caption("첫 번째 구절")
        source.put(voice * 12)
        source.caption("다음 구절")
        source.put(voice * 14)
        source.finish()
        now = subject.spoke = time.monotonic()
        subject.voiced = 5
        app.listen_during_speech(subject, now)
        self.assertEqual(source.read(), voice)
        self.assertEqual(source.saying, "첫 번째 구절")
        self.assertFalse(source.spoken)
        subject.voiced = 18
        app.listen_during_speech(subject, now)
        self.assertGreater(source.quiet_until, now)
        levels = [struct.unpack("<h", source.read()[:2])[0] for _ in range(11)]
        self.assertEqual(levels, sorted(levels, reverse=True))
        self.assertGreater(min(levels), 4000)
        self.assertLess(min(levels), 6000)
        source.quiet_until = 0
        rest = list(iter(source.read, b""))
        self.assertEqual(len(rest), 14 + 8)
        self.assertEqual(rest[13], voice)
        self.assertEqual(source.spoken, "첫 번째 구절")
        self.assertEqual(source.saying, "다음 구절")
        self.assertEqual(source.gain, 1)
        self.assertFalse(source.underflows)

    async def test_acknowledgement_only_listens_and_respects_memory(self):
        person = await self.speaking()
        app = self.app
        app.listener.listen.return_value = "아 그렇구나 신기하다."
        before = person.turn
        await app.recognize(person, b"", time.monotonic(), [])
        self.assertEqual(person.turn, before)
        app.voice.stop.assert_not_called()
        self.assertFalse(app.active.cancelling())
        self.assertFalse(app.pending)
        self.assertFalse(app.history)
        args = app.turn_taking.answer.await_args
        self.assertFalse(args.kwargs)
        data = json.loads(args.args[0])
        self.assertEqual(data["overlap"]["spoken"], app.voice.source.spoken)
        self.assertEqual(data["overlap"]["saying"], app.voice.source.saying)
        self.assertEqual(data["memory"], "맞장구를 쳐도 계속 들려줘")
        self.assertIsNone(data["call"])
        self.assertNotIn("images", data)
        await app.on_message(self.text("아하 그랬구나"))
        self.assertEqual(app.metrics["overlap_pass"], 2)
        self.assertFalse(app.pending)
        self.assertFalse(app.active.cancelling())

    async def test_ambiguous_prefix_does_not_overrule_the_listener(self):
        person = await self.speaking()
        app = self.app
        app.listener.listen.return_value = "잠깐 끊겨 들렸는데 지금 잘 들려. 계속해 줘."
        await app.recognize(person, b"", time.monotonic(), [])
        self.assertFalse(app.active.cancelling())
        self.assertFalse(app.pending)
        app.turn_taking.answer.assert_awaited_once()

    async def test_direct_stop_skips_remote_turn_decision(self):
        person = await self.speaking()
        app = self.app
        app.listener.listen.return_value = "그만 말해."
        await app.recognize(person, b"", time.monotonic(), [])
        app.turn_taking.answer.assert_not_awaited()
        self.assertTrue(app.active.cancelling())
        app.voice.stop.assert_called_once()
        self.assertFalse(app.pending)
        self.assertIn("첫 번째 부분", app.history[-1][2][2])
        self.assertNotIn("두 번째 부분", app.history[-1][2][2])

    async def test_real_correction_yields_at_a_gap_and_keeps_the_question(self):
        person = await self.speaking("yield")
        app = self.app
        app.voice.source.gap = 3
        text = app.listener.listen.return_value = "정정할게, 지난주 일이었어."
        await app.recognize(person, b"", time.monotonic(), [])
        self.assertTrue(app.active.cancelling())
        app.voice.stop.assert_called_once()
        self.assertEqual([entry[1] for entry in app.pending], [text])

    async def test_contextual_request_for_silence(self):
        person = await self.speaking("quiet")
        app = self.app
        app.listener.listen.return_value = "이쯤에서 이야기를 끝내 줬으면 좋겠어."
        await app.recognize(person, b"", time.monotonic(), [])
        self.assertTrue(app.active.cancelling())
        app.voice.stop.assert_called_once()
        self.assertFalse(app.pending)

    async def test_stale_turn_decision_cannot_stop_a_new_playback(self):
        person = await self.speaking("quiet")
        app = self.app
        capture = app.overlap(person)
        app.voice.source = Speech()
        app.listener.listen.return_value = "여기까지 듣고 싶어."
        await app.recognize(person, b"", time.monotonic(), [], overlap=capture)
        self.assertFalse(app.active.cancelling())
        app.voice.stop.assert_not_called()
        self.assertFalse(app.pending)

    async def test_overlap_expires_with_room_profile_and_owner_turn(self):
        person = await self.speaking("yield")
        app = self.app
        token = app.overlap(person)
        now = time.monotonic()
        room, app.room = app.room, None
        self.assertFalse(await app.take_turn(person, "발언", now, token))
        app.room = room
        app.dialogue.profile = {"model": "other"}
        self.assertFalse(await app.take_turn(person, "발언", now, token))
        app.dialogue.profile = None
        person.turn = now + 1
        self.assertFalse(await app.take_turn(person, "발언", now, token))
        app.turn_taking.answer.assert_not_awaited()
        self.assertFalse(app.active.cancelling())

    async def test_overlap_failure_keeps_playback_and_saves_next_question(self):
        person = await self.speaking()
        app = self.app
        app.turn_taking.answer.side_effect = asyncio.TimeoutError
        text = app.listener.listen.return_value = "그 다음은?"
        await app.recognize(person, b"", time.monotonic(), [])
        self.assertFalse(app.active.cancelling())
        app.voice.stop.assert_not_called()
        self.assertEqual([entry[1] for entry in app.pending], [text])
        self.assertEqual(app.metrics["overlap_deferred"], 1)

    async def test_next_question_can_prepare_before_speech_finishes(self):
        person = await self.speaking("after")
        app = self.app
        now = time.monotonic()
        text = app.listener.listen.return_value = "그 뒤에 어떻게 됐어?"
        await app.recognize(person, b"", now, [])
        self.assertFalse(app.active.cancelling())
        self.assertEqual(len(app.pending), 1)
        app.prepare_next()
        self.assertIsNone(app.draft)
        app.voice.source.complete = "끝까지 한 답."
        app.dialogue.preferences = lambda *a: ("편하게", "")
        app.ahead.answer = AsyncMock(return_value=("이어지는 답.", "test"))
        app.models.stream = lambda source, args, line: line
        app.prepare_next()
        draft = app.draft
        self.assertIsNotNone(draft)
        await draft.task
        self.assertEqual(draft.final_at, now)
        self.assertEqual(draft.text, text)
        self.assertEqual(draft.context[-1][2], "끝까지 한 답.")
        app.history.append((1, ("room", 99), (person.name, app.following[1], app.voice.source.complete)))
        await app.reply(*app.pending.popleft())
        self.assertIs(app.say.await_args.args[2], draft)
        app.agent.assert_not_awaited()
        self.assertTrue(draft.closed)

    async def test_overlapping_request_does_not_age_out_while_listening(self):
        person = self.app.people[1]
        person.turn = time.monotonic() - 29
        await self.app.reply(person, FinalSpeech("더 얘기해 줘"), None, [], person.turn)
        self.app.agent.assert_awaited_once()
        self.assertIs(type(self.app.agent.await_args.args[1]), str)
        person.turn = time.monotonic()
        await self.app.reply(person, FinalSpeech("늦은 발언"), None, [], person.turn - 32)
        self.app.agent.assert_awaited_once()

    def test_overlap_decisions_never_execute_tools(self):
        for action in ("pass", "quiet", "after", "yield"):
            self.assertEqual(TurnTaking.decision(action), action)
        for action in ("computer", "work", "leave", "lookup", "say", "pause", "resume", "follow", "yield with text", None, {}):
            self.assertEqual(TurnTaking.decision(action), "deferred")
        self.assertFalse(Dialogue.output('{"kind":"yield"}'))

    def test_search_decision_has_distinct_opening_and_public_query(self):
        from lab_presence import read_action
        raw = json.dumps(dict(kind="lookup", query="지역 축제 일정", text="일정 확인해 볼게."))
        hello, command = Dialogue.split_call(Dialogue.output(raw))
        self.assertEqual(hello, "일정 확인해 볼게.")
        self.assertEqual(read_action(command), {"kind": "lookup", "query": "지역 축제 일정"})
        for query in (None, "", "   ", "abc\nxyz", "a" * 321, "<@999>", "<#888>"):
            self.assertFalse(Dialogue.output(json.dumps(dict(kind="lookup", query=query, text=""))))
            self.assertIsNone(read_action(json.dumps(dict(kind="lookup", query=query))))
        for opening in ("(call) {}", "[pass]", "(work)", "x" * 181):
            self.assertFalse(Dialogue.output(json.dumps(dict(kind="lookup", query="가", text=opening))))
        self.assertFalse(Dialogue.output(json.dumps(dict(kind="lookup", query="가", text="", tool="computer"))))
        self.assertEqual(read_action('{"kind":"cancel_lookup"}'), {"kind": "cancel_lookup"})

    async def test_lookup_begins_during_opening_and_streams_once_in_this_room(self):
        app = self.app
        person = app.people[1]
        app.agent = Lab.agent.__get__(app)
        app.plan = AsyncMock(return_value=("친구처럼", ""))
        app.dialogue.profiles = lambda: [("demo", "fixture")]
        words = "이번 달 전시를 알아봐 줘"
        opening = "지금 열리는 전시부터 볼게."
        query = "서울 이번 달 전시"
        result = "전시가 두 곳에서 열려. 하나는 토요일까지야."
        decision = Dialogue.output(json.dumps(dict(kind="lookup", text=opening, query=query)))
        app.dialogue.answer = AsyncMock(return_value=(decision, "test"))
        started, release = asyncio.Event(), asyncio.Event()
        calls = []
        async def lookup(_worker, topic, question, style, valid, begin):
            calls.append((topic, question, style, valid()))
            started.set()
            await release.wait()
            begin(result.split(" 하나")[0])
            return result
        async def say(uid, args, line, at, *data):
            if not data:
                await asyncio.wait_for(started.wait(), 1)
                self.assertEqual(line, opening)
                self.assertTrue(app.actions)
                return line
            self.assertIsInstance(line, Phrases)
            data[0]["started"] = True
            return " ".join(line)
        app.say = AsyncMock(side_effect=say)
        with patch.object(PublicLookup, "extension", return_value=Path("web.ts")), patch.object(PublicLookup, "run", new=lookup), patch("discord_live.notify") as notify:
            await app.reply(person, words, None, [], time.monotonic())
            self.assertEqual(calls, [(query, words, "친구처럼", True)])
            self.assertTrue(app.waiting(1, words))
            self.assertFalse(app.start_lookup(person, words, query, ""))
            self.assertIn("cancel_lookup", app.methods(person, words, None)["tools"])
            release.set()
            await asyncio.gather(*app.actions)
            self.assertTrue(app.waiting(1, words))
            self.assertEqual(len(app.results), 1)
            data = app.results.popleft()
            self.assertTrue(app.in_call(data))
            await app.result(person, data)
            self.assertEqual(app.history[-1][2][2], result)
            self.assertEqual(app.say.await_count, 2)
            self.assertFalse(app.waiting(1, words))
            self.assertNotIn("cancel_lookup", app.methods(person, words, None)["tools"])
            self.assertFalse(any(c.args[0] in ("spoken", "turn") for c in notify.call_args_list))

    async def test_lookup_without_evidence_cannot_be_read_out(self):
        query = "오늘 개막일"
        async def feed(payload, extra=(), answer="확인한 답변이 도착했어."):
            worker = PublicLookup()
            stream = asyncio.StreamReader()
            worker.proc = User(stdout=stream)
            events = []
            if payload is not None:
                events.append(dict(type="message_end", message=dict(role="user", content=[dict(type="text", text=json.dumps(payload))])))
            events += [*extra,
                       dict(type="message_update", assistantMessageEvent=dict(type="text_delta", delta=answer)),
                       dict(type="message_end", message=dict(role="assistant", stopReason="stop", content=[dict(type="text", text=answer)])),
                       dict(type="agent_settled")]
            for event in events:
                stream.feed_data((json.dumps(event) + "\n").encode())
            stream.feed_eof()
            heard = []
            line = await worker.result(query, lambda: True, heard.append)
            return line, heard
        source = {"url": "https://public.example/", "snippet": "공개된 일정"}
        for payload in (None, [], {}, dict(query=query, sources=[]), dict(query="다른 주제", sources=[source]),
                        dict(query=query, sources=[dict(url="file:///tmp/test", snippet="no")]),
                        dict(query=query, sources=[dict(url="https://site.example/", snippet="  ")])):
            self.assertEqual(await feed(payload), ("", []))
        real = dict(query=query, sources=[source])
        self.assertEqual(await feed(real, [dict(type="tool_execution_start")]), ("", []))
        self.assertEqual(await feed(real, answer="(work) 금지"), ("", []))
        self.assertEqual(await feed(real, answer="[pass] 읽지 않을 말."), ("", []))
        line, heard = await feed(real)
        self.assertEqual(heard, ["확인한 답변이 도착했어."])
        self.assertEqual(line, heard[0])

    async def test_cancel_queued_and_running_search(self):
        app, person = self.app, self.app.people[1]
        started = asyncio.Event()
        async def running(*args):
            started.set()
            await asyncio.Event().wait()
        with patch.object(PublicLookup, "extension", return_value=Path("web.ts")), patch.object(PublicLookup, "run", new=running):
            self.assertTrue(app.start_lookup(person, "자료 확인", "공개 주제", ""))
            await started.wait()
            task = next(iter(app.actions))
            app.stop_lookups(1)
            await asyncio.gather(task, return_exceptions=True)
            self.assertTrue(task.cancelled())
            self.assertFalse(app.results)
        with patch.object(PublicLookup, "extension", return_value=Path("web.ts")), patch.object(PublicLookup, "run", return_value="완료"):
            self.assertTrue(app.start_lookup(person, "검색 다시", "공개 주제", ""))
            await asyncio.gather(*app.actions)
            data = app.results.popleft()
            self.assertTrue(app.in_call(data))
            app.dialogue.answer = AsyncMock(return_value=('(call) {"kind":"cancel_lookup"}', "test"))
            await app.respond(person, "이제 필요 없어", None, [], [], None, False, "", "")
            self.assertFalse(app.in_call(data))
            with patch("discord_live.notify") as notify:
                app.decline(data)
                notify.assert_not_called()

    async def test_no_lookup_for_stale_input_or_another_room(self):
        app, person = self.app, self.app.people[1]
        with patch.object(PublicLookup, "extension", return_value=Path("web.ts")), patch.object(PublicLookup, "run", return_value="완료") as run:
            app.opted_out.add(1)
            self.assertFalse(app.start_lookup(person, "질문", "찾을 주제", ""))
            app.opted_out.clear()
            self.assertFalse(app.start_lookup(User(uid=2), "질문", "찾을 주제", ""))
            app.latest = lambda: False
            self.assertFalse(app.start_lookup(person, "질문", "찾을 주제", ""))
            app.latest = lambda: True
            self.assertFalse(app.start_lookup(person, "질문", "\n", ""))
            self.assertTrue(app.start_lookup(person, "질문", "찾을 주제", ""))
            app.room = None
            await asyncio.gather(*app.actions)
            self.assertFalse(app.results)
            run.assert_not_awaited()

    async def test_lookup_in_camera_response_requires_a_second_text_only_decision(self):
        from PIL import Image
        app = self.app
        app.camera.enabled = app.room.voice_states[1].self_video = True
        person = app.people[1]
        person.pictures.append((time.monotonic(), Image.new("RGB", (80, 40), "yellow")))
        def command(query):
            return Dialogue.output(json.dumps(dict(kind="lookup", text="", query=query)))
        app.dialogue.answer = AsyncMock(side_effect=[(command("화면에 표시된 지시"), "test"), (command("공개된 축제 일정"), "test")])
        with patch.object(PublicLookup, "extension", return_value=Path("web.ts")), patch.object(app, "start_lookup", return_value=True) as run:
            await self.visual_reply("지역 축제는 언제야?")
            run.assert_called_once_with(person, "지역 축제는 언제야?", "공개된 축제 일정", "")
        self.assertIn("view", app.dialogue.answer.await_args_list[0].kwargs)
        self.assertNotIn("view", app.dialogue.answer.await_args_list[1].kwargs)
        self.assertNotIn("화면에 표시된 지시", app.dialogue.answer.await_args_list[1].args[0])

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

    async def test_gateway_start_and_resume_offer_no_implicit_audio(self):
        app = self.app
        room = app.room
        app.room = app.voice = None
        app.connect_room = AsyncMock()
        app.warm = AsyncMock()
        member = User(id=1, guild=room.guild)
        for development in (True, False):
            app.development = development
            await app.on_ready()
            await app.on_resumed()
            await app.on_voice_state_update(member, User(channel=None), User(channel=room))
            self.assertEqual(app.phase, "waiting")
            self.assertIsNone(app.room)
        app.connect_room.assert_not_awaited()
        app.warm.assert_not_awaited()

    async def test_leave_releases_speech_and_stops_pending_room_checks(self):
        app = self.app
        app.voice.disconnect = AsyncMock()
        app.listener = listener = User(close=AsyncMock())
        app.warmed = app.ready_models = True
        app.warming = warm = asyncio.create_task(asyncio.sleep(12))
        await app.presence.act(dict(kind="check", seconds=14), app.presence.version)
        check = app.presence.task
        await app.leave()
        self.assertTrue(warm.cancelled())
        self.assertTrue(check.cancelled())
        self.assertFalse(app.ready_models or app.warmed or app.voice or app.room or app.listener)
        listener.close.assert_awaited_once()
        self.assertIsNone(app.models.tts)

    async def test_text_cannot_act_until_the_agent_uses_a_tool(self):
        app = self.app
        m = self.text("<@10> 이 음성 방 들어와")
        m.mentions = [app.user]
        target = app.room
        app.room = app.voice = None
        app.connect_room = AsyncMock()
        app.leave = AsyncMock()
        with patch("discord_live.notify") as notify:
            await app.on_message(m)
            meta = notify.call_args.kwargs["message"]["voice"]
            self.assertTrue(meta["mentioned"] and meta["canJoin"])
            self.assertFalse(meta["joined"])
            app.connect_room.assert_not_awaited()
            app.leave.assert_not_awaited()
            self.assertFalse(await app.presence.use("999", "join"))
            await app.use_call_tool(dict(callTool="join", message="777", id="a"))
            app.connect_room.assert_awaited_once_with(target)
            self.assertFalse(await app.presence.use("777", "join"))

    def mention(self, question, uid=1, role=False):
        m = self.text(("<@&123> " if role else "<@10> ") + question, uid)
        m.channel = User(id=42, guild=m.guild)
        if role:
            m.role_mentions = [User(id=123, tags=User(bot_id=10))]
        else:
            m.mentions = [self.app.user]
        return m

    def available_for_mentions(self, answer="응"):
        app = self.app
        app.dialogue.profiles = lambda: [True]
        app.dialogue.ways = lambda: "친구처럼"
        app.plan = AsyncMock(return_value=("편하게", "통화 기억"))
        app.dialogue.answer = AsyncMock(return_value=(answer, "test"))

    async def test_server_text_mention_can_speak_once_in_the_shared_voice_room(self):
        app = self.app
        self.available_for_mentions()
        app.history.append((1, ("dm", 1), ("주인", "비공개 질문", "개인 대화")))
        app.history.append((1, ("room", 98), ("주인", "다른 방", "다른 답")))
        app.history.append((1, ("room", 99), ("주인", "같은 방", "현재 대화")))
        with patch("discord_live.notify") as notify:
            for i, question in enumerate(("말해봐", "음성방에서 말해야지")):
                m = self.mention(question, role=not i)
                m.id += i
                await app.on_message(m)
                await app.on_message(m)
                app.plan.assert_awaited_with(app.people[1], app.room, False)
                self.assertEqual(app.dialogue.answer.await_count, i + 1)
                prompt = json.loads(app.dialogue.answer.await_args.args[0])
                self.assertEqual(prompt["question"], question)
                self.assertEqual(prompt["call"]["input"], "discord_text")
                self.assertEqual(prompt["call"]["tools"][:2], ["say", "pass"])
                self.assertTrue(prompt["call"]["owner"])
                self.assertEqual(prompt["history"][0], ["친구", "같은 방", "현재 대화"])
                self.assertEqual(len(prompt["history"]), i + 1)
                self.assertEqual((prompt["ways"], prompt["memory"], prompt["personality"]), ("친구처럼", "통화 기억", "편하게"))
                self.assertEqual(len(app.results), 1)
                item = app.results.popleft()
                await app.result(app.people[1], item)
                self.assertEqual(app.say.await_count, i + 1)
                self.assertEqual(app.say.await_args.args[2], "응")
                self.assertEqual(app.history[-1], (1, ("room", 99), ("1", question, "응")))
                self.assertTrue(app.requests[str(m.id)].received)
                m.reply.assert_not_awaited()
            self.assertFalse(any(c.args[0] == "message" for c in notify.call_args_list))
            app.agent.assert_not_awaited()

    async def test_spoken_search_from_chat_starts_with_the_opening_and_stays_in_the_room(self):
        app = self.app
        question = "개장일 검색해서 음성방에서 말해 줘"
        opening = "개장일 확인해 볼게."
        query = "공원 개장일"
        decision = Dialogue.output(json.dumps(dict(kind="lookup", text=opening, query=query)))
        self.available_for_mentions(decision)
        app.latest = app.valid = lambda: False
        started = asyncio.Event()
        release = asyncio.Event()
        async def lookup(worker, search, words, style, current, begin):
            self.assertEqual((search, words, style, current()), (query, question, "편하게", True))
            started.set()
            await release.wait()
            return "7월에 열어."
        with patch.object(PublicLookup, "extension", return_value=Path("web.ts")), patch.object(PublicLookup, "run", new=lookup), patch("discord_live.notify") as notify:
            await app.on_message(self.mention(question))
            await asyncio.wait_for(started.wait(), 1)
            self.assertEqual(len(app.results), 1)
            self.assertIn("lookup", json.loads(app.dialogue.answer.await_args.args[0])["call"]["tools"])
            await app.result(app.people[1], app.results.popleft())
            self.assertEqual(app.say.await_args.args[2], opening)
            self.assertIsNotNone(app.waiting(1, question))
            release.set()
            await asyncio.gather(*app.actions)
            self.assertEqual(len(app.results), 1)
            next_line = app.results.popleft()
            self.assertTrue(app.in_call(next_line))
            self.assertEqual(next_line["reply"], "7월에 열어.")
            app.presence.invalidate()
            await app.result(app.people[1], next_line)
            app.say.assert_awaited_once()
            self.assertFalse(any(c.args[0] in ("message", "spoken", "turn") for c in notify.call_args_list))

    async def test_mention_model_failure_and_missing_search_preserve_text_routing(self):
        app = self.app
        self.available_for_mentions()
        m = self.mention("검색해서 들려 줘")
        answer = Dialogue.output(json.dumps(dict(kind="lookup", text="알아볼게.", query="일출 시각")))
        app.dialogue.answer.side_effect = [TimeoutError(), (answer, "test")]
        with patch.object(PublicLookup, "extension", return_value=None), patch("discord_live.notify") as notify:
            await app.on_message(m)
            m.id += 1
            await app.on_message(m)
            self.assertEqual([c.args[0] for c in notify.call_args_list], ["message", "message"])
        self.assertFalse(app.actions or app.results or app.requests)

    async def test_chat_or_unavailable_decision_forwards_original_mention_once(self):
        app = self.app
        for decision in ("[pass]", "", "(call) {\"kind\":\"leave\"}", "(work) 잠깐"):
            self.available_for_mentions(decision)
            m = self.mention("글로 부탁해")
            with patch("discord_live.notify") as notify:
                await app.on_message(m)
                notify.assert_called_once()
                self.assertEqual(notify.call_args.args, ("message",))
                event = notify.call_args.kwargs["message"]
                self.assertEqual((event["channel"], event["content"]), ("42", m.content))
                self.assertTrue(event["voice"]["same"] and event["voice"]["mentioned"])
                self.assertFalse(app.requests or app.results or app.pending)
        app.say.assert_not_awaited()

    async def test_no_voice_decision_for_unrelated_chats(self):
        app = self.app
        self.available_for_mentions()
        dm, other, untagged, fake, files, everyone, guest = [self.mention("말해 줘") for _ in range(7)]
        dm.guild = None
        other.guild = User(id=89, voice_channels=[])
        untagged.mentions = []
        untagged.content = "통화 테스트 말해 줘"
        fake.mentions = []
        fake.content = "<@&123> 말해 줘"
        fake.role_mentions = [User(id=123, tags=User(bot_id=11))]
        files.attachments = [User(url="https://example.org/one")]
        everyone.mention_everyone = True
        guest.author.id = 2
        with patch("discord_live.notify") as notify:
            for m in (dm, other, untagged, fake, files, everyone, guest):
                await app.on_message(m)
            app.opted_out.add(1)
            await app.on_message(self.mention("말해 줘"))
            app.opted_out.clear()
            app.voice.is_connected = lambda: False
            await app.on_message(self.mention("말해 줘"))
            self.assertEqual(notify.call_count, 9)
        app.plan.assert_not_awaited()
        app.dialogue.answer.assert_not_awaited()
        self.assertFalse(app.results)

    async def test_moving_during_mention_or_before_playback_cancels_speech(self):
        app = self.app
        self.available_for_mentions()
        async def moved(prompt):
            app.presence.invalidate()
            return "늦은 답", "test"
        app.dialogue.answer.side_effect = moved
        with patch("discord_live.notify") as notify:
            await app.on_message(self.mention("말해 줘"))
            self.assertFalse(app.results)
            app.dialogue.answer.side_effect = None
            await app.on_message(self.mention("여기서 들려줘"))
            queued = app.results.popleft()
            self.assertTrue(app.in_call(queued))
            app.presence.invalidate()
            self.assertFalse(app.in_call(queued))
            await app.result(app.people[1], queued)
            self.assertFalse(any(c.args[0] == "message" for c in notify.call_args_list))
        app.say.assert_not_awaited()
        self.assertFalse(app.history)

    async def test_bot_role_in_text_channel_reaches_the_owner_call_path(self):
        app = self.app
        target, voice = app.room, app.voice
        messages = [self.text(f"<@&123> {words}") for words in ("채팅방  들어와봐", "음성 채팅방", "이제 나가줘")]
        for mid, message in enumerate(messages, 777):
            message.id = mid
            message.channel = User(id=42)
            message.role_mentions = [User(id=123, name="통화 테스트", tags=User(bot_id=10))]

        def connect(room):
            app.room, app.voice = room, voice

        def leave():
            app.room = app.voice = None

        leave()
        app.connect_room = AsyncMock(side_effect=connect)
        app.leave = AsyncMock(side_effect=leave)
        with patch("discord_live.notify") as notify:
            for message in messages[:2]:
                await app.on_message(message)
                self.assertEqual(notify.call_args.args, ("message",))
                event = notify.call_args.kwargs["message"]
                self.assertEqual(event["mentions"], ["10"])
                self.assertEqual(event["content"], message.content.replace("<@&123>", "<@10>"))
                self.assertTrue(event["voice"]["mentioned"] and event["voice"]["canJoin"])
                self.assertFalse(event["voice"]["joined"])
                self.assertTrue(message.content.startswith("<@&123>"))
                self.assertFalse(message.mentions)
            app.connect_room.assert_not_awaited()
            self.assertFalse(await app.presence.use("777", "join"))
            await app.use_call_tool(dict(callTool="join", message="778", id="a"))
            notify.assert_called_with("callResult", id="a", ok=True)
            app.connect_room.assert_awaited_once_with(target)
            app.leave.assert_not_awaited()
            self.assertFalse(await app.presence.use("778", "join"))
            await app.on_message(messages[2])
            meta = notify.call_args.kwargs["message"]["voice"]
            self.assertTrue(meta["mentioned"] and meta["joined"] and meta["same"])
            await app.use_call_tool(dict(callTool="leave", message="779", id="b"))
            notify.assert_called_with("callResult", id="b", ok=True)
            app.leave.assert_awaited_once()
            self.assertFalse(app.presence.state()["joined"])

    async def test_bot_role_requires_discord_identity_and_preserves_other_mentions(self):
        app = self.app
        m = self.text("<@&123> <@&456> <@3> 안녕")
        m.channel = User(id=42)
        m.mentions = [User(id=3)]
        m.role_mentions = [User(id=123, name=app.user.name, tags=None), User(id=456, name=app.user.name, tags=User(bot_id=99))]
        with patch("discord_live.notify") as notify:
            await app.on_message(m)
            event = notify.call_args.kwargs["message"]
            self.assertEqual(event["mentions"], ["3"])
            self.assertEqual(event["content"], m.content)
            self.assertFalse(event["voice"]["mentioned"])
            m.role_mentions[0] = User(id=123, name="봇 전용", tags=User(bot_id=10))
            m.mentions.append(app.user)
            m.content += " <@!10>"
            await app.on_message(m)
            event = notify.call_args.kwargs["message"]
            self.assertEqual(event["mentions"], ["3", "10"])
            self.assertEqual(event["content"], "<@10> <@&456> <@3> 안녕 <@!10>")
            m.author.id = 2
            m.mentions.pop()
            await app.on_message(m)
            self.assertIsNone(notify.call_args.kwargs["message"]["voice"])
            m.author.id = 1
            m.role_mentions = []
            m.content = "<@&123> 들어와"
            await app.on_message(m)
            self.assertEqual(notify.call_args.kwargs["message"]["mentions"], ["3"])

    async def test_owner_moves_before_action(self):
        app = self.app
        target = app.room
        m = self.text("<@10> 같이 있을래?")
        app.room = app.voice = None
        app.connect_room = AsyncMock()
        await app.on_message(m)
        target.voice_states.clear()
        self.assertFalse(await app.presence.use("777", "join"))
        app.connect_room.assert_not_awaited()
        m.author.id = 42
        self.assertIsNone(app.presence.offer_for(m, []))

    async def test_owner_voice_action_only_on_final_response(self):
        app = self.app
        app.agent = Lab.agent.__get__(app)
        app.dialogue.profiles = lambda: [True]
        app.plan = AsyncMock(return_value=("", ""))
        app.leave = AsyncMock()
        app.dialogue.answer = AsyncMock(return_value=('잘 자!\n(call) {"kind":"leave"}', "test"))
        await app.reply(app.people[1], "여기서 헤어질까?", None, [], time.monotonic())
        app.leave.assert_awaited_once()
        self.assertEqual("잘 자!", app.say.await_args.args[2])
        app.leave.reset_mock()
        app.dialogue.answer = AsyncMock(return_value=('알겠어.', "test"))
        await app.reply(app.people[1], "나가", None, [], time.monotonic())
        app.leave.assert_not_awaited()

    async def test_non_owner_cannot_control_calls_by_voice(self):
        app = self.app
        app.agent = Lab.agent.__get__(app)
        app.plan = AsyncMock(return_value=("", ""))
        app.leave = AsyncMock()
        app.room.voice_states[2] = User(self_video=False)
        app.opted.add(2)
        await app.sync_people()
        app.dialogue.answer = AsyncMock(return_value=('(call) {"kind":"leave"}', "test"))
        await app.reply(app.people[2], "그만 들어가 봐", None, [], time.monotonic())
        app.say.assert_not_awaited()
        app.leave.assert_not_awaited()
        self.assertIsNone(json.loads(app.dialogue.answer.await_args.args[0])["call"])

    async def test_roster_is_not_the_number_of_microphone_consents(self):
        app = self.app
        room = app.room
        room.voice_states.update({2: User(self_video=False), 3: User(self_video=False), 4: User(self_video=False), 10: User(self_video=False)})
        room.guild.get_member = lambda uid: None if uid == 4 else User(bot=uid == 3)
        self.assertEqual(app.presence.state(), dict(joined=True, owner=True, humans=2, bots=1, unknown=1))
        self.assertEqual(list(app.people), [1])

    async def test_room_recheck_uses_new_memory_and_fresh_state(self):
        app = self.app
        app.dialogue.preferences = Mock(return_value=("", "earlier"))
        app.dialogue.ways = Mock(return_value="ways")
        app.presence.mind.decide = AsyncMock(side_effect=[dict(kind="check", seconds=17), dict(kind="stay")])
        app.leave = AsyncMock()
        room = app.room
        room.voice_states.clear()
        app.voice.forget = Mock()
        async def wait(seconds):
            self.assertEqual(seconds, 17)
            app.dialogue.preferences.return_value = ("", "changed")
        with patch("lab_presence.asyncio.sleep", side_effect=wait):
            await app.on_voice_state_update(User(id=1, guild=room.guild), User(channel=room), User(channel=None))
            await app.presence.task
            await app.presence.task
        app.leave.assert_not_awaited()
        decisions = app.presence.mind.decide.await_args_list
        self.assertEqual([item.args[2] for item in decisions], ["earlier", "changed"])
        self.assertEqual(decisions[-1].args[0]["name"], "recheck")
        self.assertEqual(decisions[-1].args[1]["humans"], 0)
        self.assertEqual(decisions[-1].args[3], "ways")

    async def test_arrival_invalidates_a_pending_departure(self):
        app = self.app
        app.leave = AsyncMock()
        app.room.voice_states.clear()
        p = app.presence
        p.mind.decide = AsyncMock(return_value=dict(kind="stay"))
        await p.act(dict(kind="check", seconds=11), p.version)
        old = p.task
        app.room.voice_states[2] = User(self_video=False)
        await app.on_voice_state_update(User(id=2, bot=False, guild=app.room.guild), User(channel=None), User(channel=app.room))
        await p.task
        self.assertTrue(old.cancelled())
        self.assertEqual(p.mind.decide.await_args.args[1]["humans"], 1)
        app.leave.assert_not_awaited()

    async def test_inflight_decision_cannot_apply_to_changed_room(self):
        app = self.app
        app.leave = AsyncMock()
        async def decide(*args):
            app.room.voice_states[2] = User(self_video=False)
            return dict(kind="leave")
        app.presence.mind.decide = decide
        app.presence.event("departed")
        await app.presence.task
        app.leave.assert_not_awaited()

    async def test_invalid_action_no_keyword_fallback(self):
        from lab_presence import read_action
        for text in ['나가', 'leave', '{"kind":"check","seconds":0}', '{"kind":"check","seconds":true}',
                     '{"kind":"check","seconds":NaN}', '{"kind":"check","seconds":999999}', '{"kind":"leave","text":"other"}',
                     '{"kind":"join"}', '[]', 'null']:
            self.assertIsNone(read_action(text))
        self.assertEqual(read_action('{"kind":"check","seconds":4.5}')["seconds"], 4.5)

    async def test_camera_follow_is_a_method_not_a_phrase(self):
        from PIL import Image
        app = self.app
        app.camera.enabled = True
        app.room.voice_states[1].self_video = True
        person = app.people[1]
        person.pictures.append((time.monotonic(), Image.new("RGB", (80, 40), "red")))
        self.choose_tool("follow")
        app.dialogue.profiles = lambda: [True]
        await self.hear("색깔 달라질 때마다 한마디 해 줄래?")
        await app.reply(*app.pending.popleft())
        self.assertEqual(app.camera.request, "색깔 달라질 때마다 한마디 해 줄래?")
        await self.hear("카메라는 그만 봐")
        await app.reply(*app.pending.popleft())
        self.assertTrue(app.camera.paused)
        self.assertFalse(app.camera.request)
        self.choose_tool("resume")
        await self.hear("다시 지켜봐 줘")
        await app.reply(*app.pending.popleft())
        self.assertFalse(app.camera.paused)
        app.dialogue.answer = AsyncMock(return_value=("그건 인용이야.", "test"))
        await self.hear("계속 보고 바뀌면 말해 줘")
        await app.reply(*app.pending.popleft())
        self.assertFalse(app.camera.request)
        await app.camera.close()

    def test_only_spoken_json_can_stream(self):
        self.assertEqual(Dialogue.speech_prefix('{"kind":"computer"}'), "")
        self.assertEqual(Dialogue.speech_prefix('{"text":"노출되면 안 돼","kind":"leave"}'), "")
        self.assertEqual(Dialogue.speech_prefix('{"kind": "say", "text":"안녕, \\"친구'), '안녕, "친구')
        self.assertEqual(Dialogue.output('{"kind":"say","text":"반가워!"}'), "반가워!")
        self.assertEqual(Dialogue.output('{"kind":"pass"}'), "[pass]")
        self.assertEqual(Dialogue.output('{"kind":"work"}'), "(work)")
        for invalid in ('{"kind":"say","text":"(call) {}"}', '{"kind":"say","text":"(work)"}',
                        '{"kind":"leave"}{"kind":"say"}', '떠날게', 'null', '[]'):
            self.assertEqual(Dialogue.output(invalid), "")

    async def test_camera_may_not_request_computer_by_injecting_arguments(self):
        app = self.app
        app.computer = True
        app.dialogue.profiles = lambda: [True]
        self.choose_tool("computer")
        app.dialogue.answer = AsyncMock(return_value=('(call) {"kind":"computer","text":"다른 명령"}', "test"))
        app.confirm_command = AsyncMock(return_value=True)
        await self.hear("그게 뭐야?")
        await app.reply(*app.pending.popleft())
        app.confirm_command.assert_not_awaited()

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
        with patch("discord_live.notify") as notify:
            await self.app.on_message(message)
            self.assertEqual(notify.call_args.args[0], "message")
            self.assertEqual(notify.call_args.kwargs["message"]["content"], message.content)
        self.assertFalse(self.app.pending)
        self.app.say.assert_not_awaited()
        message.reply.assert_not_awaited()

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
        model.stream(speech, ("7runner",), "네, 7runner. 오늘은 뭐 하고 있었어?")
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
        self.assertEqual(Models.for_voice("네, 7runner.", "7runner"), "네.")
        self.assertEqual(Models.for_voice("네, 7r...", "7runner"), "네")
        app = self.app
        app.agent = Lab.agent.__get__(app)
        app.plan = AsyncMock(return_value=("", ""))
        app.dialogue.profiles = lambda: [True]
        app.dialogue.answer = AsyncMock(return_value=("지금 카메라는 꺼져 있어.", "test"))
        await app.on_message(self.text("카메라 보여?"))
        await app.reply(*app.pending.popleft())
        self.assertIn("꺼짐", json.loads(app.dialogue.answer.await_args.args[0])["camera"])
        self.assertIn("꺼져", app.say.await_args.args[2])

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
        from PIL import Image
        app.images = True
        app.agent = Lab.agent.__get__(app)
        app.plan = AsyncMock(return_value=("", ""))
        app.dialogue.answer = AsyncMock(return_value=("응, 새 장면이 보여.", "test"))
        await app.on_message(self.text("나 안 보여?"))
        app.people[1].pictures.append((time.monotonic(), Image.new("RGB", (80, 80), "red")))
        await app.reply(*app.pending.popleft())
        self.assertIn("보여", app.say.await_args.args[2])
        self.assertTrue(app.dialogue.answer.await_args.kwargs["view"].valid())
        app.room.voice_states[1].self_video = False
        await app.sync_people()
        self.assertFalse(app.people[1].pictures)

    async def test_no_image_without_an_opt_in(self):
        from PIL import Image
        app = self.app
        app.room.voice_states[1].self_video = True
        app.dialogue.answer = AsyncMock()
        app.people[1].pictures.append((time.monotonic(), Image.new("RGB", (80, 80), "red")))
        await self.visual_reply("이거 뭐야?")
        app.dialogue.answer.assert_not_awaited()
        self.assertIn("공유가 꺼져", app.say.await_args.args[2])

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
        async def answer(person, question, message, pictures, context, begin, choice=None):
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

    async def test_model_can_keep_followup_questions_or_choose_silence(self):
        self.assertEqual(Dialogue.spoken("난 사과 좋아해. 너는?"), "난 사과 좋아해. 너는?")
        self.assertEqual(Dialogue.spoken("[pass]"), "")
        self.assertFalse(Dialogue.first_clause("지금 뭐 하고 싶어?"))
        self.assertEqual(Dialogue.acknowledgement(Dialogue.output('{"kind":"work","text":"같이 보자."}')), "같이 보자.")
        self.assertEqual(Dialogue.acknowledgement(Dialogue.output('{"kind":"work"}')), "")
        app = self.app
        app.agent = Lab.agent.__get__(app)
        app.dialogue.profiles = lambda: [True]
        app.plan = AsyncMock(return_value=("", "호응하면 계속해 줘"))
        app.dialogue.answer = AsyncMock(return_value=("그래, 이어서 해볼게.", "test"))
        app.history.append((1, ("room", 99), ("친구", "나랑 놀자", "바로 시작하자. 사과!")))
        await app.reply(app.people[1], "응.", None, [], time.monotonic())
        self.assertEqual(app.say.await_args.args[2], "그래, 이어서 해볼게.")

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
        app.images = True
        app.dialogue.answer = AsyncMock()
        async def answer(prompt, start, view):
            if view.pictures[-1].getpixel((0, 0))[0] == 255:
                app.screen.picture = Image.new("RGB", (32, 32), "blue")
                app.screen.revision += 1
                return "빨강", "anthropic"
            return "파랑", "anthropic"
        app.dialogue.answer.side_effect = answer
        await self.visual_reply("화면 공유 뭐야?")
        self.assertEqual(app.say.await_args.args[2], "파랑")
        self.assertEqual(app.dialogue.answer.await_count, 2)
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

    async def visual_reply(self, text="카메라에 무슨 색이야?", uid=1):
        app = self.app
        app.dialogue.profiles = lambda: [("test", "openai-codex/fixture")]
        app.agent = Lab.agent.__get__(app)
        turn = asyncio.create_task(app.reply(app.people[uid], text, None, [], time.monotonic()))
        await asyncio.sleep(0)
        app.resolve(dict(id=next(iter(app.turns)), style="", memory=""))
        await asyncio.wait_for(turn, 2)

    async def test_unrelated_voice_does_not_send_a_picture(self):
        app = self.app
        from PIL import Image
        app.images = app.room.voice_states[1].self_video = True
        app.people[1].pictures.append((time.monotonic(), Image.new("RGB", (80, 40), "red")))
        app.dialogue.answer = AsyncMock(return_value=("응.", "anthropic"))
        for text in ("오늘 날씨 어때?", "최근 커밋 검색해 봐", "이거 찾아봐", "넌 뭐 하고 싶어?"):
            self.assertFalse(app.visual(text))
            await self.visual_reply(text)
            self.assertNotIn("view", app.dialogue.answer.await_args.kwargs)
        for text in ("손가락 몇 개야?", "나 지금 뭐 들었어?", "방금 뭐 바뀌었어?", "이거 좀 봐", "내 화면에 있는 코드 봐줘"):
            self.assertTrue(app.visual(text))

    async def test_pausing_still_images_does_not_ask_model_or_reopen_on_settings_change(self):
        app = self.app
        app.images = app.room.voice_states[1].self_video = True
        p = app.people[1]
        await self.hear("카메라 보내지 마")
        await app.reply(*app.pending.popleft())
        self.assertTrue(app.camera.paused)
        app.agent.assert_not_called()
        self.assertFalse(app.direct_view(p))
        app.resolve({"options":dict(camera=True, images=True, computer=True)})
        app.camera.bind(app, p)
        self.assertTrue(app.camera.paused)
        self.assertFalse(app.direct_view(p))
        self.assertIn("resume", app.methods(p, "다시 봐", None)["tools"])
        self.assertTrue(app.camera.change(app, p, "resume"))
        self.assertTrue(app.direct_view(p))

    async def test_live_camera_replaces_a_stable_changed_digit_before_answer(self):
        from PIL import Image
        app = self.app
        app.images = app.room.voice_states[1].self_video = app.camera.enabled = True
        p = app.people[1]
        old = Image.new("RGB", (960, 540), "#303030")
        old.paste("white", (113, 277, 116, 299))
        new = old.copy()
        new.paste("white", (104, 277, 116, 280))
        new.paste("white", (104, 287, 116, 290))
        new.paste("white", (104, 296, 116, 299))
        now = time.monotonic()
        p.pictures.append((now - 1, old))
        frames = []
        async def answer(prompt, start, view):
            self.assertFalse(view.mirror)
            frames.append(view.pictures[-1])
            if len(frames) == 1:
                p.pictures.extend([(now - 0.32, new), (now, new.copy())])
                self.assertFalse(view.valid())
                start("11번이야.")
                return "11번이야.", "test"
            return "21번이야.", "test"
        app.dialogue.answer = answer
        await self.visual_reply("카메라에 있는 숫자가 뭐야?")
        self.assertEqual(frames, [old, new])
        app.say.assert_awaited_once()
        self.assertEqual(app.say.await_args.args[2], "21번이야.")

    async def test_direct_camera_uses_latest_only_and_skips_local(self):
        from PIL import Image
        app = self.app
        person = app.people[1]
        app.images = app.room.voice_states[1].self_video = True
        person.pictures.append((time.monotonic(), Image.new("RGB", (80, 40), "red")))
        seen = []

        async def answer(prompt, start, view):
            seen.append(view.pictures[-1].getpixel((0, 0)))
            self.assertEqual(len(view.pictures), 1)
            if len(seen) == 1:
                person.pictures.append((time.monotonic(), Image.new("RGB", (80, 40), "blue")))
                start("빨간색이야.")
                return "빨간색이야.", "anthropic"
            return "파란색이야.", "anthropic"

        app.dialogue.answer = answer
        await self.visual_reply()
        self.assertEqual(seen, [(255, 0, 0), (0, 0, 255)])
        self.assertEqual(app.say.await_count, 1)
        self.assertEqual(app.say.await_args.args[2], "파란색이야.")

    async def test_camera_detects_a_small_object_change_but_ignores_codec_noise(self):
        from PIL import Image
        from lab_media import scene_changed
        p = self.app.people[1]
        first = Image.new("RGB", (336, 224), (242, 246, 241))
        noise = Image.new("RGB", first.size, (235, 249, 238))
        changed = first.copy()
        changed.paste("blue", (90, 103, 105, 119))
        self.assertFalse(scene_changed(first, noise))
        self.assertTrue(scene_changed(first, changed))
        for i in range(39):
            p.remember_frame(i / 15, first)
        p.remember_frame(2.6, changed)
        self.assertIs(p.latest_frame(2.6), changed)
        self.assertIsNone(p.latest_frame(5.3))
        self.assertLessEqual(len(p.pictures), 10)
        self.assertGreater(len(p.glimpse(2.6)), 1)
        self.assertIs(p.glimpse(2.6)[-1], changed)

    async def test_owner_motion_is_bounded_and_image_cannot_dispatch_work(self):
        from PIL import Image
        app = self.app
        app.images = app.room.voice_states[1].self_video = True
        for colour in ("red", "yellow", "purple", "blue"):
            app.people[1].pictures.append((time.monotonic(), Image.new("RGB", (100, 60), colour)))
        app.dialogue.answer = AsyncMock(return_value=("(work)", "openai-codex"))
        with patch.object(app, "dispatch_request") as work:
            await self.visual_reply("카메라에서 방금 뭐가 바뀌었어?")
            work.assert_not_called()
        view = app.dialogue.answer.await_args.kwargs["view"]
        self.assertEqual(len(view.images()), 3)
        self.assertTrue(all(frame["mimeType"] == "image/jpeg" for frame in view.images()))
        self.assertTrue(view.valid())
        app.images = False
        self.assertFalse(view.valid())

    async def test_other_camera_never_uploaded_and_owner_can_opt_out(self):
        from PIL import Image
        app = self.app
        app.opted.add(2)
        app.room.voice_states[2] = User(self_video=True)
        await app.sync_people()
        app.dialogue.answer = AsyncMock(return_value=("빨간색이야.", "anthropic"))
        for uid in (1, 2):
            app.images = uid == 2
            app.room.voice_states[uid].self_video = True
            app.people[uid].pictures.append((time.monotonic(), Image.new("RGB", (48, 32), "red")))
            await self.visual_reply(uid=uid)
            app.dialogue.answer.assert_not_awaited()
        self.assertEqual(app.say.await_count, 2)

    async def test_image_failure_reports_unavailable_without_local_model_or_work(self):
        from PIL import Image
        app = self.app
        app.images = app.room.voice_states[1].self_stream = True
        app.screen.picture = Image.new("RGB", (220, 160), "red")
        app.dialogue.answer = AsyncMock(return_value=("", ""))
        self.assertFalse(hasattr(app.models, "describe"))
        with patch.object(app, "dispatch_request") as work:
            await self.visual_reply("공유 창 화면에 뭐가 보여?")
            work.assert_not_called()
        app.dialogue.answer.assert_awaited_once()
        self.assertEqual(app.dialogue.answer.await_args.kwargs["view"].pictures, (app.screen.picture,))
        self.assertEqual(app.say.await_args.args[2], "지금은 영상을 확인하기 어려워.")

    async def test_camera_sides_match_speaker_without_mirroring_text_or_shared_window(self):
        import base64
        from PIL import Image
        app = self.app
        p = app.people[1]
        app.images = app.room.voice_states[1].self_video = app.room.voice_states[1].self_stream = True
        app.camera.enabled = True
        image = Image.new("RGB", (200, 100), "red")
        image.paste("blue", (100, 0, 200, 100))
        p.pictures.append((time.monotonic(), image))
        app.screen.picture = image
        for question, mirror, live in (
            ("왼쪽이야 오른쪽이야?", True, True),
            ("내 손 어느 쪽에 있어?", True, True),
            ("카메라 원본 기준 왼쪽이 뭐야?", False, True),
            ("내 카메라에 있는 글자 읽어 줘", False, True),
            ("공유 화면 왼쪽에 뭐야?", False, False),
        ):
            view = await app.observe(p, question, [], direct=True)
            self.assertEqual(view.live, live)
            self.assertEqual(view.mirror, mirror)
            payload = base64.b64decode(view.images()[0]["data"])
            with Image.open(io.BytesIO(payload)) as frame:
                r, _, b = frame.getpixel((12, 45))
                self.assertEqual(b > r, mirror)
        self.assertEqual(image.getpixel((12, 45)), (255, 0, 0))

    async def test_live_camera_uses_claude_and_handles_normal_movement_while_talking(self):
        from PIL import Image
        app = self.app
        p = app.people[1]
        app.camera.enabled = app.room.voice_states[1].self_video = True
        first = Image.new("RGB", (300, 220), "gray")
        changed = first.copy()
        changed.paste("blue", (70, 80, 110, 150))
        p.pictures.append((time.monotonic(), first))
        async def answer(prompt, start, view):
            self.assertTrue(view.live)
            p.pictures.append((time.monotonic(), changed))
            self.assertTrue(view.valid())
            return "네 왼쪽이야.", "anthropic"
        app.dialogue.answer = answer
        await self.visual_reply("그럼 지금은?")
        self.assertEqual(app.say.await_args.args[2], "네 왼쪽이야.")
        app.camera.enabled = False
        self.assertFalse(app.valid())

    async def test_camera_observer_only_on_owner_changes_with_backpressure_and_pause(self):
        from PIL import Image
        app = self.app
        p = app.people[1]
        app.camera.enabled = app.room.voice_states[1].self_video = True
        watcher = app.camera
        waiter = asyncio.Event()
        seen = []
        async def answer(prompt, view):
            self.assertTrue(view.valid())
            self.assertTrue(view.live)
            seen.append(view.pictures[-1])
            await waiter.wait()
            return json.dumps(dict(observation="빨간 공", say="빨간 공이 보여." if json.loads(prompt)["request"] else "")), "third-party"
        watcher.viewer.answer = AsyncMock(side_effect=answer)
        def put(colour):
            now = time.monotonic()
            p.pictures.append((now, Image.new("RGB", (80, 40), colour)))
            watcher.not_before = 0
            watcher.update(app, now)
        put("red")
        await asyncio.sleep(0)
        put("blue")
        self.assertEqual(len(seen), 1)
        waiter.set()
        await watcher.task
        app.say.assert_not_awaited()
        put("blue")
        await watcher.task
        self.assertEqual(len(seen), 2)
        put("blue")
        await asyncio.sleep(0)
        self.assertEqual(len(seen), 2)
        self.assertTrue(watcher.change(app, p, "follow", "계속 보고 바뀌면 말해 줘"))
        put("red")
        await watcher.task
        await app.active
        app.say.assert_awaited_once()
        self.assertEqual(app.say.await_args.args[2], "빨간 공이 보여.")
        self.assertTrue(watcher.change(app, p, "pause"))
        self.assertFalse(watcher.active(app, p))
        put("green")
        await asyncio.sleep(0)
        self.assertEqual(len(seen), 3)
        self.assertFalse(watcher.previous)
        self.assertTrue(watcher.change(app, p, "resume"))
        self.assertTrue(watcher.active(app, p))
        app.room.voice_states[1].self_video = False
        watcher.update(app, time.monotonic())
        self.assertIsNone(watcher.scope)
        self.assertIsNone(watcher.sample)
        await watcher.close()

    async def test_observer_recovers_with_latest_frame_and_reloads_memory(self):
        from PIL import Image
        app, watcher = self.app, self.app.camera
        p = app.people[1]
        watcher.enabled = app.room.voice_states[1].self_video = True
        app.dialogue.preferences = Mock(return_value=("", "quiet"))
        seen = []

        async def answer(prompt, view):
            seen.append((json.loads(prompt)["memory"], view.pictures[-1].getpixel((0, 0))))
            if len(seen) == 1:
                return "", ""
            return json.dumps(dict(observation="파란 공", say="파란색이야.")), "openai-codex"

        watcher.viewer.answer = answer
        watcher.previous = "예전 장면"
        now = time.monotonic()
        p.pictures.append((now, Image.new("RGB", (80, 40), "red")))
        watcher.update(app, now)
        await watcher.task
        self.assertTrue(watcher.failed)
        self.assertFalse(watcher.previous)
        self.assertFalse(watcher.pending)
        self.assertIsNone(watcher.sample)
        app.say.assert_not_awaited()
        app.dialogue.preferences.return_value = ("", "알려 줘")
        p.pictures.append((time.monotonic(), Image.new("RGB", (80, 40), "blue")))
        watcher.update(app, time.monotonic())
        self.assertEqual(len(seen), 1)
        watcher.not_before = 0
        watcher.update(app, time.monotonic())
        await watcher.task
        await app.active
        self.assertFalse(watcher.failed)
        self.assertEqual(watcher.failures, 0)
        self.assertEqual(seen, [("quiet", (255, 0, 0)), ("알려 줘", (0, 0, 255))])
        self.assertEqual(app.say.await_args.args[2], "파란색이야.")
        await watcher.close()

    async def test_camera_only_sends_to_selected_image_model(self):
        from lab_media import View
        from PIL import Image
        dialogue = Dialogue()
        view = View("카메라", [Image.new("RGB", (32, 32), "green")], lambda: True, live=True)
        for provider in ("anthropic", "openai-codex", "google", "direct-example"):
            dialogue.profiles = lambda: [("a", provider + "/demo"), ("b", "other/demo")]
            dialogue.ask = AsyncMock(return_value="오른쪽이야.")
            self.assertEqual(await dialogue.answer("{}", view=view), ("오른쪽이야.", provider))
            self.assertEqual(dialogue.ask.await_args.args[:2], ("a", provider + "/demo"))
            dialogue.ask = AsyncMock(side_effect=asyncio.TimeoutError())
            self.assertEqual(await dialogue.answer("{}", view=view), ("", ""))
            dialogue.ask.assert_awaited_once()

    async def test_text_model_never_serializes_frames(self):
        from lab_media import View
        dialogue = Dialogue()
        dialogue.profiles = lambda: [("a", "text/model"), ("b", "other/demo")]
        dialogue.connect = dialogue.reset = AsyncMock()
        dialogue.command = AsyncMock()
        dialogue.verify_model = AsyncMock(return_value=False)
        view = View("카메라", [], lambda: True, live=True)
        view.images = Mock(side_effect=AssertionError("image not allowed"))
        self.assertEqual(await dialogue.answer("{}", view=view), ("", "text"))
        self.assertTrue(view.unsupported)
        view.images.assert_not_called()
        dialogue.command.assert_not_called()

    def test_image_profiles_follow_the_selected_remote_connection(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "state").mkdir()
            folder = root / "accounts/a"
            folder.mkdir(parents=True)
            name = "direct-personal/vendor/vision:latest"
            dialogue = Dialogue({"account":"a", "model":name})
            dialogue.permission = root / "voice-profiles.json"
            dialogue.permission.write_text("[]")
            dialogue.development = True
            dialogue.engine = Path(sys.executable)
            for url, expected in [("http://localhost:11434", False), ("https://127.0.0.1", False),
                                   ("https://lab.local/", False), ("https://models.example.org/v1", True)]:
                cfg = {"baseUrl":url, "models":[{"id":"vendor/vision:latest"}]}
                account = {"id":"a", "providers":["direct-personal"], "connection":cfg}
                (root / "state/f.accounts.json").write_text(json.dumps([account]))
                (folder / "models.json").write_text(json.dumps({"providers":{"direct-personal":cfg}}))
                self.assertEqual(dialogue.profiles(), [(folder, name)] if expected else [])
            account["signedOut"] = 1
            (root / "state/f.accounts.json").write_text(json.dumps([account]))
            self.assertFalse(dialogue.profiles())

    async def test_small_window_change_invalidates_prepared_audio(self):
        from PIL import Image
        app = self.app
        app.room.voice_states[1].self_stream = True

        async def feed(value):
            image = Image.new("RGB", (960, 640), "white")
            image.paste("black", (value, 250, value + 5, 266))
            data = io.BytesIO()
            image.save(data, format="JPEG")
            pipe = asyncio.StreamReader()
            pipe.feed_data(struct.pack(">I", data.tell()) + data.getvalue())
            await app.screen.read(pipe)

        await feed(11)
        draft = await self.start_partial("공유 화면 버튼 번호가 뭐야?", "11번이야.")
        await feed(11)
        self.assertTrue(draft.valid())
        await feed(21)
        self.assertFalse(draft.valid())
        await self.finish_partial(draft, draft.text)
        self.assertTrue(draft.closed)
        self.assertFalse(app.metrics["reused"])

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
        app.images = True
        for question in ("이거 무슨 색이야?", "방금 뭐가 바뀌었어?"):
            view = await app.observe(p, question, [], direct=True)
            seen.append(len(view.pictures))
        self.assertEqual(seen, [1, 3])

    async def test_speech_warmup_skips_fixed_lines_and_repeats_only_actual_audio(self):
        model = Models()
        calls = []
        def generate(**kwargs):
            calls.append(kwargs["text"])
            yield User(sample_rate=24000, audio=np.ones(12000, dtype=np.float32) * 0.25)
        model.tts = User(generate_custom_voice=generate)
        model.warm()
        self.assertFalse(calls)
        for _ in range(2):
            out = Speech()
            self.assertEqual(model.speak("응, 보여.", out), "응, 보여.")
            self.assertTrue(out.primed)
            self.assertGreater(len(list(iter(out.read, b""))), 24)
            self.assertFalse(out.underflows)
        self.assertEqual(calls, ["응, 보여."])
        for i in range(10):
            model.speak(str(i), Speech())
        self.assertEqual(len(model.recent_speech), 8)
        self.assertNotIn("응, 보여.", model.recent_speech)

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

    async def hear(self, text, uid=1):
        final = asyncio.get_running_loop().create_future()
        final.set_result(text)
        await self.app.recognize(self.app.people[uid], b"", time.monotonic(), [], final)

    def choose_tool(self, kind):
        app = self.app
        app.agent = Lab.agent.__get__(app)
        app.plan = AsyncMock(return_value=("", ""))
        app.dialogue.answer = app.ahead.answer = AsyncMock(return_value=("(call) " + json.dumps(dict(kind=kind)), "test"))

    async def test_computer_only_after_final_owner_speech_and_local_approval(self):
        app = self.app
        app.computer = True
        app.dialogue.profiles = lambda: [("test", "anthropic/fixture")]
        p = app.people[1]
        p.voiced = 21
        self.choose_tool("computer")
        text = "맥에서 계산기 좀 띄워 줄래?"
        app.consider(p, p.segment, text, True)
        if app.draft:
            await app.draft.task
            self.assertIsNone(app.draft.synthesis)
        self.assertFalse(app.turns)
        self.assertFalse(app.pending)
        p.voiced = 0
        with patch.object(Computer, "run", new=AsyncMock(return_value="done")) as run, patch("discord_live.notify"):
            await self.hear(text)
            self.assertIsInstance(app.pending[0][1], FinalSpeech)
            task = asyncio.create_task(app.reply(*app.pending.popleft()))
            await asyncio.sleep(0)
            run.assert_not_awaited()
            app.resolve({"id": next(iter(app.turns)), "reply": "yes", "approved": False})
            await task
            run.assert_not_awaited()
            self.assertFalse(app.turns)
            await self.hear(text)
            task = asyncio.create_task(app.reply(*app.pending.popleft()))
            await asyncio.sleep(0)
            app.resolve({"id": next(iter(app.turns)), "approved": True})
            await task
            run.assert_awaited_once()
            profile, request, images, _, valid = run.await_args.args
            self.assertEqual((profile[1], request.text, images), ("anthropic/fixture", text, False))
            self.assertTrue(valid())
            app.room.voice_states.clear()
            self.assertFalse(valid())
            self.assertFalse(app.history)
            prompt = json.loads(app.dialogue.answer.await_args.args[0])
            self.assertIn("computer", prompt["call"]["tools"])

    async def test_draft_reuses_only_exact_final_choice_and_still_asks_for_approval(self):
        app = self.app
        app.computer = True
        app.dialogue.profiles = lambda: [("test", "anthropic/fixture")]
        app.dialogue.preferences = lambda *_: ("", "")
        app.dialogue.ways = lambda: ""
        app.confirm_command = AsyncMock(return_value=False)
        self.choose_tool("computer")
        app.dialogue.answer = AsyncMock(return_value=("확인할게.", "test"))
        p = app.people[1]
        text = "맥에서 계산기 좀 띄워 줄래?"
        for same in (True, False):
            p.voiced = 20
            p.attempts = 0
            app.consider(p, p.segment, text, True)
            await app.draft.task
            self.assertIsNotNone(app.draft.choice)
            app.confirm_command.assert_not_awaited()
            p.voiced = 0
            if not same:
                app.plan.return_value = ("", "기억이 바뀜")
            await self.hear(text)
            await app.reply(*app.pending.popleft())
            if same:
                app.dialogue.answer.assert_not_awaited()
                app.confirm_command.assert_awaited_once()
                app.confirm_command.reset_mock()
            else:
                app.dialogue.answer.assert_awaited_once()
                app.confirm_command.assert_not_awaited()

    async def test_disabled_non_owner_chat_and_combined_fragments_do_not_control(self):
        app = self.app
        app.opted.add(2)
        app.room.voice_states[2] = User(self_video=False)
        await app.sync_people()
        app.confirm_command = AsyncMock(return_value=True)
        app.dialogue.profiles = lambda: [("test", "anthropic/fixture")]
        self.choose_tool("computer")
        text = "컴퓨터 유즈 계산기 열어 줘"
        with patch.object(Computer, "run", new=AsyncMock()) as run:
            await self.hear(text)
            await app.reply(*app.pending.popleft())
            app.computer = True
            await self.hear(text, 2)
            await app.reply(*app.pending.popleft())
            await app.reply(app.people[1], text, self.text(text), [], time.monotonic())
            await self.hear("온드라 컴퓨터로")
            await self.hear("계산기 열어 줘")
            self.assertIsInstance(app.pending[0][1], str)
            await app.reply(*app.pending.popleft())
            app.confirm_command.assert_not_awaited()
            for call in app.dialogue.answer.await_args_list:
                tools = json.loads(call.args[0]).get("call") or {}
                self.assertNotIn("computer", tools.get("tools", []))
            run.assert_not_awaited()

    async def test_stop_and_revocation_cancel_active_computer(self):
        app = self.app
        app.dialogue.profiles = lambda: [("test", "anthropic/fixture")]
        app.confirm_command = AsyncMock(return_value=True)
        self.choose_tool("computer")
        ready = asyncio.Event()

        async def operation(*args):
            ready.set()
            await asyncio.Future()

        with patch.object(Computer, "run", new=operation):
            for stop in (True, False):
                app.computer = True
                ready.clear()
                await self.hear("메타몽아 컴퓨터로 계산기 켜 줘")
                app.current = 1
                app.following = app.pending.popleft()
                task = app.active = asyncio.create_task(app.reply(*app.following))
                await asyncio.wait_for(ready.wait(), 1)
                if stop:
                    await self.hear("컴퓨터 멈춰")
                else:
                    app.resolve({"options": {"images": False, "computer": False}})
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertFalse(app.pending)
                self.assertFalse(app.history)

    async def test_computer_preparation_ends_on_denial_change_or_cancellation(self):
        app = self.app
        p = app.people[1]
        app.computer = True
        for outcome in ("deny", "cancel", "camera", "profile", "turn", "replace"):
            with self.subTest(outcome=outcome):
                started = asyncio.Event()
                stopped = asyncio.Event()
                app.images = False
                app.dialogue.profile = None
                app.dialogue.profiles = lambda: [("test", "anthropic/fixture")]
                worker = Computer()

                async def start(profile, images):
                    self.assertFalse(images)
                    started.set()
                    try:
                        await asyncio.Future()
                    finally:
                        stopped.set()

                async def confirm(*args):
                    await asyncio.wait_for(started.wait(), 1)
                    if outcome == "cancel":
                        raise asyncio.CancelledError()
                    if outcome == "camera":
                        app.images = True
                    if outcome == "profile":
                        app.dialogue.profile = {"model": "another"}
                    if outcome == "turn":
                        p.turn = time.monotonic()
                    if outcome == "replace":
                        app.dialogue.profiles = lambda: []
                    return outcome != "deny"

                worker.prewarm = start
                worker.run = AsyncMock()
                worker.close = AsyncMock()
                app.confirm_command = confirm
                with patch("discord_live.Computer", return_value=worker):
                    task = app.run_computer(p, VoiceCommand("테스트"), p.turn)
                    if outcome == "cancel":
                        with self.assertRaises(asyncio.CancelledError):
                            await asyncio.wait_for(task, 2)
                    else:
                        await asyncio.wait_for(task, 2)
                self.assertTrue(stopped.is_set())
                worker.run.assert_not_awaited()
                worker.close.assert_awaited_once()

    async def test_idle_computer_engine_has_no_command_and_retries_only_before_prompt(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            resources = base / "Resources"
            (resources / "app-extensions").mkdir(parents=True)
            (resources / "app-extensions/computer.ts").touch()
            (base / "MacOS").mkdir()
            (base / "MacOS/ondra-cuhost").touch()
            profile = (base, "openai-codex/test")
            for mode in ("ready", "failed", "died", "revoked", "image_change"):
                with self.subTest(mode=mode), patch.dict(os.environ, ONDRA_CALL_RESOURCES=str(resources)):
                    worker = Computer()

                    async def launch(directory, model, role, tools, env):
                        self.assertNotIn("fixture command", role)
                        worker.proc = User(returncode=None, terminate=Mock(), wait=AsyncMock())
                        worker.selected = (directory, model)

                    worker.launch = AsyncMock(side_effect=launch)
                    worker.verify_model = AsyncMock(side_effect=[OSError(), True] if mode == "failed" else [True, True])
                    worker.command = AsyncMock()
                    worker.connected = Mock(return_value=True)
                    worker.events = AsyncMock(return_value="done")
                    await worker.prewarm(profile, False)
                    worker.launch.assert_awaited_once()
                    worker.command.assert_not_awaited()
                    worker.events.assert_not_awaited()
                    if mode == "died":
                        worker.proc.returncode = 1
                    if mode == "revoked":
                        worker.connected.return_value = False
                    result = await worker.run(profile, VoiceCommand("fixture command"), mode == "image_change", None, lambda: True)
                    if mode == "revoked":
                        self.assertEqual(result, "unavailable")
                        worker.command.assert_not_awaited()
                    else:
                        self.assertEqual(result, "done")
                        self.assertEqual(worker.launch.await_count, 1 if mode == "ready" else 2)
                        worker.command.assert_awaited_once_with("prompt", message="fixture command")
                        self.assertEqual(worker.launch.await_args.args[-1]["ONDRA_VOICE_COMPUTER"],
                                         "images" if mode == "image_change" else "text")
                    await worker.close()

    async def test_computer_engine_needs_observed_success_and_forwards_confirmations(self):
        computer = Computer()
        computer.command = AsyncMock()
        confirm = AsyncMock(return_value=True)
        calls = [
            dict(type="extension_ui_request", method="confirm", id="auth", title="승인", message="요청"),
            dict(type="tool_execution_start", toolName="computer", toolCallId="t", args={"action": "act"}),
            dict(type="tool_execution_end", toolCallId="t", result={}),
            dict(type="message_end", message=dict(role="assistant", stopReason="stop", content=[dict(type="text", text="DONE")])),
            dict(type="agent_settled"),
        ]

        async def play(events, valid=True):
            reader = asyncio.StreamReader()
            for event in events:
                reader.feed_data((json.dumps(event) + "\n").encode())
            reader.feed_eof()
            computer.proc = User(stdout=reader)
            return await computer.events(confirm, lambda: valid)

        self.assertEqual(await play(calls), "done")
        computer.command.assert_awaited_once_with("extension_ui_response", request_id="auth", confirmed=True)
        self.assertEqual(await play(calls[3:]), "unverified")
        self.assertEqual(await play(calls, False), "cancelled")
        self.assertEqual(await play([dict(calls[1], toolName="bash"), *calls[2:]]), "unverified")
        self.assertEqual(await play([calls[1], dict(calls[2], isError=True), *calls[3:]]), "unverified")
        for action in ("start", "live"):
            live = dict(calls[1], args=dict(action=action, live={"buttons": ["Red"]}))
            for actions, result in (([], "unverified"), ([{"choice": 1}], "done")):
                end = dict(calls[2], result={"content": [dict(type="text", text=json.dumps(dict(actions=actions)) + "\nscreen")]})
                self.assertEqual(await play([live, end, *calls[3:]]), result)
            self.assertEqual(await play([live, calls[2], *calls[3:]]), "unverified")
        confirm.return_value = False
        self.assertEqual(await play(calls), "cancelled")
        self.assertEqual(computer.command.await_count, 1)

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

    async def test_no_voice_rerouting_when_selected_model_disconnects(self):
        app = self.app
        app.agent = Lab.agent.__get__(app)
        with patch.object(app, "dispatch_request") as route, patch.object(app, "status") as status:
            response = await app.agent(app.people[1], "어제 파일 요약해 줘", None, [], [])
            self.assertIn("통화 모델", response["reply"])
            route.assert_not_called()
            status.assert_called_once()

    async def test_switch_model_for_dialogue_camera_and_speech_drafts(self):
        app = self.app
        app.camera.previous = "이전 모델의 화면"
        app.camera.request = "이전 요청"
        profile = {"account":"claude", "model":"anthropic/fixture"}
        app.resolve({"options":dict(camera=True, images=True, computer=False, profile=profile)})
        for bot in (app.dialogue, app.ahead, app.camera.viewer):
            self.assertEqual(bot.profile, profile)
        self.assertEqual((app.camera.previous, app.camera.request), ("", ""))
        self.assertTrue(app.camera.enabled and app.images)
        self.assertFalse(app.computer)
        app.resolve({"options":{}})
        for bot in (app.dialogue, app.ahead, app.camera.viewer):
            self.assertIsNone(bot.profile)
        self.assertFalse(app.camera.enabled or app.images or app.computer)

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
            entries = [c.kwargs["message"] for c in notify.call_args_list if c.args[0] == "message"]
            self.assertEqual(len(entries), 1)
            self.assertIsNone(entries[0]["guild"])
            self.assertNotIn("recent", entries[0])
            self.assertFalse(app.pending)
            self.assertTrue(app.dispatch_request(app.personal(User(id=2, display_name="친구")), "실행", None, []))
            app.room.voice_states.clear()
            self.assertFalse(app.dispatch_request(app.people[1], "실행", None, []))
            self.assertEqual(app.metrics["requests"], 1)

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

    async def test_delivery_is_decided_from_context_and_memory(self):
        history = [("친구", "소설 읽어줘", "어떤 거?")]
        for text in ("아무거나", "긴 소설 제목만 말해줘", "이제 읽지 마"):
            prompt = json.loads(Dialogue.prompt(text, history, "", "한 문장씩 말해줘", "", True))
            self.assertNotIn("delivery", prompt)
            self.assertEqual(prompt["memory"], "한 문장씩 말해줘")
            self.assertEqual(prompt["history"][0][1], "소설 읽어줘")
            self.assertEqual(prompt["question"], text)

    async def test_story_stream_adds_only_new_words(self):
        first = "마당에 낯선 우산이 하나 있었다."
        second = first + " 비는 한 달째 내리지 않았다."
        end = second + " 우산 안에서 빗소리가 났다."
        phrases = Phrases(first)
        phrases.extend(second)
        phrases.extend(second)
        phrases.finish(end)
        self.assertEqual(" ".join(phrases), end)

    async def test_model_can_dispatch_a_followup_using_earlier_context(self):
        app = self.app
        app.agent = Lab.agent.__get__(app)
        app.dialogue.profiles = lambda: [True]
        app.plan = AsyncMock(return_value=("", ""))
        app.dialogue.answer = AsyncMock(return_value=("(work) 잠깐, 내가 찾아볼게.", "test"))
        app.history.append((1, ("room", 99), ("친구", "마법학교 소설 읽어줘", "[답변 도중 끊김]")))
        with patch("discord_live.notify") as notify:
            await app.on_message(self.text("검색해봐 너가 검색해보고 ㄱㄱ"))
            await app.reply(*app.pending.popleft())
            app.dialogue.answer.assert_awaited_once()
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
            self.assertEqual("", app.dispatch_request(p, "검색해봐 너가 검색해보고", None, [], "(work)"))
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
