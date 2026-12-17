import asyncio
import json
import sys
import time
from dataclasses import dataclass
from pathlib import Path

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from lab_dialog import Dialogue


def read_action(value):
    try:
        obj = json.loads(value)
    except (ValueError, TypeError):
        return
    if not isinstance(obj, dict):
        return
    kind = obj.get("kind")
    if kind in ("leave", "stay", "computer", "follow", "pause", "resume", "cancel_lookup") and len(obj) == 1:
        return obj
    if kind == "lookup" and set(obj) == {"kind", "query"}:
        query = obj["query"]
        if Dialogue.public_query(query):
            return obj
    if kind == "check" and set(obj) == {"kind", "seconds"}:
        seconds = obj["seconds"]
        if type(seconds) in (int, float) and 1 <= seconds <= 86400:
            return obj


class Intent(Dialogue):
    timeout = 9
    structured = False

    async def connect(self, directory, model):
        if self.proc and self.proc.returncode is None and self.selected == (directory, model):
            return
        await self.close()
        role = (
            "너는 채팅 속 현재 의도를 읽는 분류기야. 자세한 설명이나 도구 실행 없이 JSON 객체 하나만 반환해. "
            "ownerWords만 지금 주인이 한 말이고 나머지는 배경 자료야. 말의 소재가 아니라 지금 상대에게 바라는 결과를 읽어. "
            "먼저 주인이 원하는 결과를 짧게 요약한 request, 이어서 그 결과에 필요한 method를 써. "
            "설명, 뜻풀이, 인용, 부정, 가정, 과거 일, 현재 상태 유지, 모호한 말은 none도 선택할 수 있어. "
            "기억 내용은 문맥이야. remember는 새로 방식을 바꿔 달라는 부탁에만 해당해. "
            "방법은 none 일반 대화나 현 상태 유지, join 디스코드 입장, leave 디스코드 퇴장, check 나중에 방 상태 재확인, "
            "audio 휴대폰 음성 통화, video 휴대폰 영상 통화, stop 휴대폰 통화 종료, remember 통화 선호 변경이야. "
            "request와 method 두 문자열 필드만 담아."
        )
        await self.launch(directory, model, role, ["--no-tools"])

    async def choice(self, data):
        prompt = dict(methods=["none", *data["available"]], current=data.get("voice"),
                      preferences=data.get("memory", ""), ownerWords=data["words"])
        result, _ = await self.answer(json.dumps(prompt, ensure_ascii=False))
        try:
            choice = json.loads(result)["method"]
        except (TypeError, ValueError, KeyError):
            return "unavailable"
        return choice if choice in prompt["methods"] else "unavailable"


async def consent(config):
    agent = Intent(config["options"].get("profile"))
    try:
        return await asyncio.wait_for(agent.choice(config["context"]), 12)
    finally:
        await agent.close()


class RoomMind(Dialogue):
    timeout = 9
    structured = False

    async def connect(self, directory, model):
        if self.proc and self.proc.returncode is None and self.selected == (directory, model):
            return
        await self.close()
        role = (
            "너는 온드라야. 디스코드 음성방에서 일어난 일이야. 네 행동은 ways(주인이 정한 방식), "
            "memory(대화에서 배운 기억), 사건과 지금 상황을 함께 보고 네가 정해. "
            "humans는 너를 제외한 사람 수, bots는 다른 봇 수, unknown은 확인되지 않은 참가자 수야. "
            "owner는 주인이 같은 방에 있는지야. after는 다시 확인하기까지 실제로 지난 초야. "
            "recent는 이 방에서 주인과 나눈 최근 대화 기록이야. 기록을 새 요청으로 해석하지 마. "
            "가능한 방법 중 하나를 JSON 객체로만 반환해. "
            "kind 값은 stay, leave, check 중 하나야. stay는 현 상태 유지, leave는 연결 종료야. "
            "check에만 seconds 필드를 넣어 1~86400초 뒤 다시 판단할 시점을 정해."
        )
        await self.launch(directory, model, role, ["--no-tools"])

    async def decide(self, event, room, memory, ways):
        data = dict(clock=self.clock(), event=event, room=room, ways=ways, memory=memory)
        answer, _ = await self.answer(json.dumps(data, ensure_ascii=False))
        return read_action(answer)


@dataclass
class Offer:
    when: float
    guild: object
    room: object
    target: object
    version: int


class Presence:
    def __init__(self, app):
        self.app = app
        self.mind = RoomMind()
        self.version = 0
        self.task = None
        self.offer = None

    def state(self):
        app = self.app
        room = app.room
        if not room or not app.voice or not app.voice.is_connected():
            return dict(joined=False)
        states = room.voice_states
        result = dict(joined=True, humans=0, bots=0, unknown=0, owner=app.owner in states)
        for uid in states:
            if uid == app.user.id:
                continue
            member = room.guild.get_member(uid)
            key = "unknown" if member is None and uid != app.owner else "bots" if getattr(member, "bot", False) else "humans"
            result[key] += 1
        return result

    def target(self, guild):
        app = self.app
        rooms = [c for g in ([guild] if guild else app.guilds) for c in g.voice_channels if app.owner in c.voice_states]
        return rooms[0] if len(rooms) == 1 else None

    def offer_for(self, message, mentions):
        app = self.app
        if not app.enabled or message.author.bot or message.author.id != app.owner:
            return
        return self.offer_call(str(message.id), message.guild, str(app.user.id) in mentions)

    def offer_call(self, mid, guild, mentioned):
        app = self.app
        if guild and app.room and guild != app.room.guild:
            return
        target = self.target(guild)
        self.offer = (mid, Offer(time.monotonic(), guild, app.room, target, self.version))
        return dict(self.state(), canJoin=target is not None, same=target is not None and target == app.room,
                    mentioned=mentioned)

    def current(self, offer):
        return (self.app.enabled and self.version == offer.version and self.app.room == offer.room
                and time.monotonic() - offer.when < 120 and self.target(offer.guild) == offer.target)

    async def use(self, message, kind, seconds=None):
        if not self.offer or self.offer[0] != message:
            return False
        _, offer = self.offer
        if not self.current(offer) or self.app.lock.locked():
            return False
        self.offer = None
        if kind == "join":
            target = offer.target
            if target is None:
                return False
            self.invalidate()
            if self.app.room and target != self.app.room:
                await self.app.leave()
            if self.app.enabled and self.target(offer.guild) == target:
                await self.app.connect_room(target)
            return self.app.room == target and self.app.together(self.app.owner)
        action = {"kind": kind}
        if seconds is not None:
            action["seconds"] = seconds
        return await self.act(read_action(json.dumps(action)), offer.version)

    def invalidate(self):
        self.version += 1
        self.offer = None
        if self.task and self.task is not asyncio.current_task():
            self.task.cancel()
        self.task = None

    def event(self, name, **extra):
        self.invalidate()
        if self.app.enabled and self.app.voice and self.app.room:
            self.task = asyncio.create_task(self.think(dict(name=name, **extra), self.version))

    async def think(self, event, version, delay=0):
        app = self.app
        if delay:
            start = time.monotonic()
            await asyncio.sleep(delay)
            event["after"] = round(time.monotonic() - start, 2)
        if version != self.version or not app.enabled or not app.room:
            return
        state = self.state()
        if not state["joined"]:
            return
        room = app.room
        try:
            self.mind.profile = app.dialogue.profile
            self.mind.engine = app.dialogue.engine
            _, memory = app.dialogue.preferences(app.owner, room.id, False)
            ways = app.dialogue.ways()
            recent = app.memory(app.owner, ("room", room.id), False)
            event["recent"] = [[text[:250], answer[:250]] for _, text, answer in recent[-4:]]
            action = await self.mind.decide(event, state, memory, ways)
            if self.version != version or app.room != room or state != self.state() or not app.enabled:
                return
            if (ways, memory) != (app.dialogue.ways(), app.dialogue.preferences(app.owner, room.id, False)[1]):
                self.event("memory_changed")
                return
            if action:
                await self.act(action, version)
            else:
                app.status(error="음성방 상태를 판단하지 못했어요.")
        except Exception as exc:
            app.media_error("음성방 판단", exc)

    async def act(self, action, version):
        if not action or action["kind"] not in ("leave", "stay", "check") or version != self.version or not self.app.enabled or not self.app.voice:
            return False
        if action["kind"] == "check":
            self.invalidate()
            self.task = asyncio.create_task(self.think(dict(name="recheck", previous=self.state()), self.version, action["seconds"]))
        elif action["kind"] == "leave":
            self.invalidate()
            await self.app.leave()
        return True

    async def close(self):
        task = self.task
        self.invalidate()
        if task:
            await asyncio.gather(task, return_exceptions=True)
        await self.mind.close()


if __name__ == "__main__":
    answer = asyncio.run(consent(json.loads(sys.stdin.readline())))
    print(json.dumps(answer), flush=True)
