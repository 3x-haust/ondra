import asyncio
import json
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, sys.argv.pop(1) if len(sys.argv) > 1 else str(Path(__file__).resolve().parents[1]))

import pet_call as pet
from lab_dialog import Dialogue
from lab_presence import read_action
from phone_call import Link


class Quiet(pet.PetCall):
    async def warm(self):
        self.ready_models = True

    async def tick(self):
        await self.ended.wait()

    async def watch(self):
        await self.ended.wait()


class Engine:
    def __init__(self):
        self.events = asyncio.Queue()
        self.sent = []
        self.returncode = None
        self.stdout = Obj(readline=self.events.get)
        self.stdin = Obj(write=lambda data: self.sent.append(json.loads(data)), drain=AsyncMock())

    def say(self, **event):
        self.events.put_nowait((json.dumps(event) + "\n").encode())

    def end(self, text, reason="stop"):
        self.say(type="message_end", message=dict(role="assistant", stopReason=reason, content=[dict(type="text", text=text)]))
        self.say(type="agent_settled")

    def kinds(self):
        return [x["type"] for x in self.sent]


async def until(check):
    async with asyncio.timeout(2):
        while not check():
            await asyncio.sleep(0.005)


class Answers(unittest.TestCase):
    def test_first_words_and_work_start_together(self):
        answer = pet.Talk.output('{"kind":"computer","text":"응, 열어 볼게."}')
        line, raw = Dialogue.split_call(answer)
        self.assertEqual(line, "응, 열어 볼게.")
        self.assertEqual(read_action(raw), {"kind": "computer"})

    def test_quiet_work_and_other_answers(self):
        self.assertEqual(Dialogue.split_call(pet.Talk.output('{"kind":"computer"}'))[0], "")
        self.assertEqual(Dialogue.split_call(pet.Talk.output('{"kind":"computer","text":"(work) 해"}'))[0], "")
        self.assertEqual(pet.Talk.output('{"kind":"say","text":"응"}'), "응")
        self.assertEqual(pet.Talk.output('{"kind":"pass"}'), "[pass]")

    def test_loose_formatting_is_still_understood(self):
        self.assertEqual(pet.Talk.output("계산하고 있어."), "계산하고 있어.")
        self.assertEqual(pet.Talk.output('{"kind":"say","text":"응"} snd x?'), "응")
        self.assertIn('{"kind":"computer"}', pet.Talk.output('{"kind":"computer","text":"응"}</|x|>'))
        self.assertEqual(pet.Talk.output("pass"), "[pass]")
        for broken in ('{"kind":"computer"', '(call) {"kind":"leave"}', "<style>", "", None):
            self.assertEqual(pet.Talk.output(broken), "")


class Called(unittest.TestCase):
    def test_a_call_is_heard_even_when_misheard(self):
        for said, rest in (("메타몽", ""), ("메타몽아, 지금 몇 시야?", "지금 몇 시야?"), ("야 메타 몽아 뭐 해", "뭐 해"), ("메타몽 메타몽", ""),
                           ("계산기 열어 줘 메타몽아.", "계산기 열어 줘"), ("메타뭉아 불 켜", "불 켜"), ("매타몽 안녕", "안녕"), ("메타본아", "")):
            self.assertEqual(pet.Name("메타몽").find(said), rest, said)
        self.assertEqual(pet.Name("온디").find("언디야 안녕"), "안녕")

    def test_other_talk_is_not_a_call(self):
        for said in ("메타몽은 귀여워", "어제 메타몽이 나왔어", "메타버스가 뭐야", "메탄올 메모", "베타 버전 나왔어", "안녕하세요", ""):
            self.assertIsNone(pet.Name("메타몽").find(said), said)
        for said in ("온도 몇 도야", "온디맨드 서비스", "온기가 있네", "어디야"):
            self.assertIsNone(pet.Name("온디").find(said), said)


class Rooms(unittest.TestCase):
    def test_only_sound_well_above_the_room_counts_as_speech(self):
        near = pet.Near(Obj(is_speech=lambda frame, rate: True))
        rng = pet.np.random.default_rng(1)
        room = [rng.normal(0, 150, 320).astype("<i2").tobytes() for _ in range(200)]
        self.assertFalse(any(near.is_speech(x, 16000) for x in room))
        loud = (pet.np.sin(pet.np.arange(320) * 0.3) * 2000).astype("<i2").tobytes()
        self.assertTrue(near.is_speech(loud, 16000))
        self.assertFalse([near.is_speech(x, 16000) for x in room[:5]][-1])


class Waiting(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.pet = Quiet(asyncio.Event(), "반말", "기억", "메타몽", computer=True)
        await self.pet._async_setup_hook()
        self.pet.dialogue.profiles = lambda: [(Path("/x"), "a/b")]
        self.pet.attach(Link(Obj(interrupt=Mock(), write=AsyncMock(), turn=Mock()), self.pet.ended))
        await self.pet.warming
        self.who = self.pet.people[self.pet.owner]

    async def asyncTearDown(self):
        await self.pet.close()

    async def hear(self, text, ago=0.0):
        self.pet.listener = Obj(listen=AsyncMock(return_value=text), close=AsyncMock())
        await self.pet.recognize(self.who, b"\0" * 32000, time.monotonic() - ago, [])
        words = [str(job[1]) for job in self.pet.pending]
        self.pet.pending.clear()
        return words

    async def test_nothing_goes_on_before_the_name(self):
        with patch.object(pet.Phone, "consider") as consider:
            self.assertEqual(await self.hear("비밀번호는 천이백이야"), [])
            self.pet.consider(self.who, 1, "비밀번호는 천이백이야", True)
            self.assertEqual(consider.call_args.args[2], "")
            self.pet.consider(self.who, 1, "메타몽아 몇 시야", True)
            self.assertEqual(consider.call_args.args[2], "몇 시야")
        self.assertFalse(self.pet.awake() or self.pet.results or self.pet.heard)

    async def test_the_name_opens_the_talk_and_quiet_closes_it(self):
        self.assertEqual(await self.hear("메타몽아"), [])
        self.assertEqual(self.pet.results[0]["reply"], pet.CALLED)
        self.pet.awake_until = time.monotonic() + pet.AWAKE
        self.assertEqual(await self.hear("계산기 열어 줘"), ["계산기 열어 줘"])
        self.pet.awake_until = time.monotonic() - 2
        self.assertEqual(await self.hear("다른 얘기"), [])
        self.assertEqual(await self.hear("메타몽아 몇 시야"), ["몇 시야"])

    async def test_the_ears_change_only_when_the_talk_opens_or_closes(self):
        turn = self.pet.voice.transport.turn
        watching = asyncio.create_task(pet.PetCall.watch(self.pet))
        self.addAsyncCleanup(asyncio.gather, watching, return_exceptions=True)
        self.addCleanup(watching.cancel)
        await asyncio.sleep(0.3)
        turn.assert_not_called()
        self.pet.rouse()
        await until(lambda: turn.called)
        self.pet.rest()
        await until(lambda: turn.call_count == 2)
        self.assertEqual([call.args[0] for call in turn.call_args_list], [True, False])

    async def test_a_press_wakes_and_quiets_it(self):
        self.pet.resolve(dict(wake=True))
        self.assertTrue(self.pet.awake() and self.pet.results)
        self.pet.resolve(dict(wake=False))
        self.assertFalse(self.pet.awake())
        self.assertNotIn("leave", self.pet.call_tools()["tools"])


class Talking(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.pet = Quiet(asyncio.Event(), "반말", "기억", computer=True, images=True)
        await self.pet._async_setup_hook()
        self.pet.dialogue.profiles = lambda: [(Path("/x"), "a/b")]
        self.pet.attach(Link(Obj(interrupt=Mock(), write=AsyncMock(), turn=Mock()), self.pet.ended))
        await self.pet.warming
        self.who = self.pet.people[self.pet.owner]
        self.engine = Engine()
        self.pet.hands.proc = self.engine
        self.pet.hands.prepare = AsyncMock(return_value=True)
        self.pet.hands.close = AsyncMock()

    async def asyncTearDown(self):
        await self.pet.close()

    async def ask(self, words, answer):
        self.pet.dialogue.answer = AsyncMock(return_value=(pet.Talk.output(json.dumps(answer, ensure_ascii=False)), "a"))
        return await self.pet.agent(self.who, words, None, [], [("친구", "안녕", "응")])

    async def test_work_runs_beside_the_talk_and_its_result_is_spoken(self):
        plan = await self.ask("계산기 열어", dict(kind="computer", text="응, 열게."))
        self.assertEqual(plan, {"reply": "응, 열게."})
        await until(lambda: self.engine.sent)
        said = json.loads(self.engine.sent[0]["message"])
        self.assertEqual((self.engine.kinds(), said["said"], said["recent"]), (["prompt"], "계산기 열어", [["안녕", "응"]]))
        self.assertEqual(await self.ask("지금 뭐 해", dict(kind="say", text="계산기 여는 중이야.")), {"reply": "계산기 여는 중이야."})
        self.assertIn("working", self.pet.methods(self.who, "지금 뭐 해", None))
        self.engine.end("계산기 열었어.")
        await until(lambda: self.pet.results)
        self.assertEqual(self.pet.results[0]["reply"], "계산기 열었어.")
        self.assertTrue(self.pet.in_call(self.pet.results[0]))

    async def test_it_talks_through_the_work_without_falling_behind(self):
        await self.ask("계산기 열어", dict(kind="computer", text="응."))
        await until(lambda: self.engine.sent)
        for line in ("계산기 열게.", "이제 숫자 넣을게.", "이제 숫자 넣을게."):
            self.engine.say(type="message_end", message=dict(role="assistant", stopReason="toolUse", content=[dict(type="text", text=line)]))
        await until(lambda: self.pet.hands.note == "이제 숫자 넣을게.")
        self.assertEqual([x["reply"] for x in self.pet.results], ["이제 숫자 넣을게."])
        self.assertEqual(self.pet.hands.working()["note"], "이제 숫자 넣을게.")
        self.pet.say = AsyncMock(return_value="이제 숫자 넣을게.")
        before = list(self.pet.history)
        await self.pet.result(self.who, self.pet.results[0])
        self.assertEqual(list(self.pet.history), before)
        self.engine.end("칠이야.")
        await until(lambda: self.pet.results and self.pet.results[-1]["reply"] == "칠이야.")
        self.assertEqual(len(self.pet.results), 1)

    async def test_heard_words_show_even_when_the_answer_was_ready_early(self):
        self.pet.use_draft = AsyncMock(return_value="응.")
        self.who.turn = at = time.monotonic()
        await self.pet.reply(self.who, "안녕", None, [], at)
        self.assertEqual(self.pet.last["heard"], "안녕")

    async def test_a_correction_reaches_the_running_work(self):
        await self.ask("메모 열어", dict(kind="computer", text="응."))
        await until(lambda: self.pet.hands.running)
        await self.ask("아니 계산기", dict(kind="computer", text="아, 계산기."))
        await until(lambda: len(self.engine.sent) == 2)
        self.assertEqual(self.engine.kinds(), ["prompt", "steer"])

    async def test_stop_ends_work_but_hush_only_ends_speech(self):
        await self.ask("메모 열어", dict(kind="computer", text="응."))
        await until(lambda: self.pet.hands.running)
        self.pet.redirect(self.pet.owner, "조용히해")
        await asyncio.sleep(0.02)
        self.assertEqual(self.engine.kinds(), ["prompt"])
        self.pet.redirect(self.pet.owner, "멈춰")
        await until(lambda: len(self.engine.sent) == 2)
        self.assertEqual(self.engine.kinds()[1], "abort")
        self.engine.end("", "aborted")
        await until(lambda: self.pet.hands.job.done())
        self.assertEqual([r["reply"] for r in self.pet.results], ["응, 멈췄어."])

    async def test_only_a_press_allows_a_guarded_step(self):
        for approved in (True, False):
            self.engine.sent.clear()
            await self.ask("보내 줘", dict(kind="computer", text="응."))
            await until(lambda: self.engine.sent)
            with patch("discord_live.notify") as told:
                self.engine.say(type="extension_ui_request", id="u1", method="confirm", title="보낼까요?", message="보내기")
                await until(lambda: told.called)
                key = told.call_args.kwargs["id"]
                self.pet.pending.append((self.who, "응 보내", None, [], time.monotonic()))
                await asyncio.sleep(0.02)
                self.assertEqual(self.engine.kinds(), ["prompt"])
                self.pet.resolve(dict(id=key, approved=approved))
                await until(lambda: len(self.engine.sent) == 2)
            self.assertIs(self.engine.sent[1]["confirmed"], approved)
            self.engine.end("됐어.")
            await until(lambda: self.pet.hands.job.done())

    async def test_long_jobs_go_to_the_app_and_come_back_as_speech(self):
        with patch.object(pet, "notify") as told:
            plan = await self.ask("보고서 써 줘", dict(kind="work", text="응, 써 볼게."))
        self.assertEqual(plan, {"reply": "응, 써 볼게."})
        turn = next(c for c in told.call_args_list if c.args[0] == "turn").kwargs
        self.assertEqual(turn["text"], "보고서 써 줘")
        self.pet.resolve(dict(said="다 썼어.", origin=turn["id"], question="보고서"))
        self.assertEqual(self.pet.results[0]["reply"], "다 썼어.")

    async def test_nothing_touches_the_mac_when_control_is_off(self):
        self.pet.computer = False
        self.assertNotIn("computer", self.pet.methods(self.who, "계산기 열어", None)["tools"])
        self.assertEqual(await self.ask("계산기 열어", dict(kind="computer", text="응.")), {})
        self.assertIsNone(self.pet.hands.job)

    async def test_a_broken_engine_is_said_out_loud(self):
        await self.ask("계산기 열어", dict(kind="computer", text="응."))
        await until(lambda: self.engine.sent)
        self.engine.events.put_nowait(b"")
        await until(lambda: self.pet.results)
        self.assertIn("끊겼어", self.pet.results[0]["reply"])


if __name__ == "__main__":
    unittest.main()
