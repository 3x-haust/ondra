import asyncio
import io
import json
import struct
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, sys.argv.pop(1) if len(sys.argv) > 1 else str(Path(__file__).resolve().parents[1]))

import phone_call as call
import telegram_voice as telegram
from PIL import Image
from lab_computer import Computer, VoiceCommand


class TestPhone(call.Phone):
    async def warm(self):
        self.ready_models = True

    async def tick(self):
        await self.ended.wait()


class Routing(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.phone = TestPhone(asyncio.Event(), images=True, camera=True, computer=True)
        await self.phone._async_setup_hook()
        self.phone.dialogue.profiles = lambda: []
        self.transport = Obj(interrupt=Mock(), write=AsyncMock())
        self.link = call.Link(self.transport, self.phone.ended)
        self.phone.attach(self.link)
        await self.phone.warming
        self.who = self.phone.people[self.phone.owner]

    async def asyncTearDown(self):
        await self.phone.close()

    async def test_audio_only_in_session_and_valid_pcm(self):
        self.who.listen_pcm = Mock()
        self.phone.pcm(bytes(1920), 48000)
        self.phone.pcm(bytes(1920), 48000)
        self.assertEqual(self.who.listen_pcm.call_count, 2)
        self.assertTrue(all(len(x.args[0]) == 640 for x in self.who.listen_pcm.call_args_list))
        self.phone.pcm(b"x", 16000)
        self.phone.pcm(bytes(960), 1)
        self.phone.ended.set()
        self.phone.pcm(bytes(1920), 48000)
        self.assertEqual(self.who.listen_pcm.call_count, 2)

    async def test_first_utterance_during_warmup_reaches_detector_only_after_acceptance(self):
        self.phone.ready_models = False
        self.who.listen_pcm = Mock()
        self.phone.voice = None
        self.phone.pcm(bytes(3840), 48000)
        self.who.listen_pcm.assert_not_called()
        self.phone.voice = self.link
        self.phone.pcm(bytes(3840), 48000)
        self.assertEqual(self.who.listen_pcm.call_count, 2)

    async def test_warm_while_ringing_stays_disconnected_and_runs_once(self):
        async with TestPhone(asyncio.Event()) as phone:
            phone.status("dialing")
            phone.start_warming()
            first = phone.warming
            await first
            self.assertFalse(phone.together(phone.owner))
            self.assertEqual(phone.phase, "dialing")
            phone.attach(call.Link(self.transport, phone.ended))
            self.assertIs(phone.warming, first)
            self.assertEqual(phone.phase, "ready")

    async def test_outbound_only_mono_speech(self):
        speech = Obj(read=Mock(side_effect=[struct.pack("<hh", 43, 53) * 960, b""]), cancelled=False)
        after = Mock()
        self.link.play(speech, after)
        await self.link.player
        self.transport.write.assert_awaited_once_with(struct.pack("<h", 48) * 960)
        after.assert_called_once_with(None)
        self.link.stop()
        self.transport.interrupt.assert_called_once()

    async def test_remote_acknowledgement_ducks_only_outgoing_audio(self):
        from lab_media import Speech
        phone, person = self.phone, self.who
        phone.dialogue.profiles = lambda: [True]
        phone.dialogue.ways = lambda: ""
        phone.plan = AsyncMock(return_value=("", ""))
        phone.turn_taking.answer = AsyncMock(return_value=("pass", "test"))
        phone.phase = "speaking"
        phone.current = phone.owner
        phone.following = (person, "통화 중 발언", None, [], 0)
        phone.active = asyncio.create_task(asyncio.sleep(3))
        person.detector = Obj(is_speech=lambda frame, rate: True)
        speech = Speech()
        speech.put(struct.pack("<h", 8000) * 1920 * 28)
        speech.finish()
        done = asyncio.Event()
        self.link.play(speech, lambda error: done.set())
        phone.pcm(struct.pack("<h", 7500) * 960 * 15, 48000)
        phone.listen_during_speech(person, person.spoke)
        audio = person.utterance(person.spoke + 1)
        self.assertTrue(audio)
        preview = asyncio.get_running_loop().create_future()
        preview.set_result("잘 듣고 있어.")
        await phone.recognize(person, audio, person.spoke, [], preview, person.overlap)
        await asyncio.wait_for(done.wait(), 2)
        sent = [struct.unpack("<h", c.args[0][:2])[0] for c in self.transport.write.await_args_list]
        self.assertEqual(len(sent), 36)
        self.assertGreater(min(sent[:28]), 0)
        self.assertLess(min(sent[:28]), 8000)
        self.assertEqual(sent[27], 8000)
        self.transport.interrupt.assert_not_called()
        self.assertFalse(phone.active.cancelling())
        self.assertFalse(phone.pending)

    def test_phone_uses_the_same_read_only_search_when_available(self):
        from lab_dialog import PublicLookup
        with patch.object(PublicLookup, "extension", return_value=Path("web.ts")):
            methods = self.phone.methods(self.who, "오늘 일정", None)["tools"]
            self.assertIn("lookup", methods)
            self.assertNotIn("work", methods)
        with patch.object(PublicLookup, "extension", return_value=None):
            self.assertNotIn("lookup", self.phone.methods(self.who, "오늘 일정", None)["tools"])

    async def test_camera_revoked_without_stale_frames(self):
        image = Image.new("RGB", (320, 240), "red")
        self.phone.frame(image)
        self.assertFalse(self.who.pictures)
        self.phone.video_mode(4)
        self.phone.frame(image)
        self.assertTrue(self.who.pictures)
        epoch = self.who.video_epoch
        self.phone.resolve({"options":dict(camera=False, images=False, computer=False)})
        self.assertGreater(self.who.video_epoch, epoch)
        self.phone.frame(image)
        self.assertFalse(self.who.pictures)
        self.assertFalse(self.phone.allowed_video(self.phone.owner))

    async def test_stop_discards_frames_and_ends(self):
        self.phone.video_mode(4)
        self.phone.frame(Image.new("RGB", (40, 40), "red"))
        self.phone.video_mode(3)
        self.assertFalse(self.who.pictures)
        self.assertFalse(await self.phone.call_action({"kind":"check"}, 1))
        self.assertTrue(await self.phone.call_action({"kind":"leave"}, 1))
        self.assertFalse(self.link.is_connected())

    async def test_voice_command_still_needs_mac(self):
        who = self.who
        self.phone.dialogue.profiles = lambda: [(Path("fixture"), "openai-codex/gpt")]
        self.phone.say = AsyncMock()
        self.phone.confirm_command = AsyncMock(return_value=False)
        with patch.object(Computer, "run", new_callable=AsyncMock) as run:
            await self.phone.run_computer(who, VoiceCommand("계산기 열어 줘"), who.turn)
            self.phone.confirm_command.assert_awaited_once()
            run.assert_not_awaited()

    async def test_native_audio_held_until_confirmation(self):
        phone = Obj(voice=None, ended=asyncio.Event(), status=Mock(), pcm=Mock())
        phone.attach = lambda link: setattr(phone, "voice", link)
        route = call.Desktop(dict(via="imessage", owner="test@example.org"), phone)
        import base64
        sound = dict(sound=base64.b64encode(struct.pack("<ff", 0.3, 0.6)).decode(), rate=48000)
        route.message = AsyncMock(side_effect=[sound, dict(phase="confirming"), sound, dict(phase="connected"), sound, dict(phase="closed")])
        await route.run(self.link)
        phone.status.assert_called_once_with("confirming")
        phone.pcm.assert_called_once()
        self.assertEqual(phone.pcm.call_args.args[1], 48000)
        self.assertGreater(struct.unpack_from("<h", phone.pcm.call_args.args[0])[0], 9700)

    async def test_mac_client_never_receives_session_or_profile(self):
        config = dict(owner="U123", via="slack", team="T12", options={"profile":"private"}, telegram="secret", video=False)
        route = call.Desktop(config, self.phone)
        self.assertNotIn("options", route.config)
        self.assertNotIn("telegram", route.config)
        self.assertEqual(route.config["team"], "T12")

    async def test_missing_model_does_not_open_any_clients(self):
        async def parent(phone):
            await phone.ended.wait()

        with patch.object(call.Phone, "warm", AsyncMock()), patch.object(call, "controls", parent), \
                patch.object(call, "Desktop") as desktop, patch.object(call, "TelegramCall") as tg, patch.object(call, "notify") as note:
            for via in ["imessage", "slack", "telegram"]:
                await call.serve(dict(via=via, owner="42", options={}, video=True))
                note.assert_called_with("dial", error="model")
            tg.assert_not_called()
            desktop.assert_not_called()


@unittest.skipUnless((call.root / "telegram/pytgcalls").is_dir(), "Optional Telegram calls")
class Telegram(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.phone = Obj(ended=asyncio.Event(), video=False, camera=Obj(paused=False), frame=Mock(), pcm=Mock(), attach=Mock())
        self.phone.video_mode = lambda kind: setattr(self.phone, "video", kind == 4)
        self.config = dict(owner="42", video=True, telegram=dict(caller="9", owner="42", peer="12"))
        self.route = telegram.TelegramCall(self.config, self.phone)

    def test_target_must_match_personal_pairing(self):
        for owner in ["-111", "44", "9"]:
            with self.assertRaises(telegram.TelegramFailure):
                telegram.TelegramCall(dict(self.config, owner=owner), self.phone)
        with self.assertRaises(telegram.TelegramFailure):
            telegram.TelegramCall(dict(self.config, telegram=dict(caller="42", owner="42")), self.phone)

    async def test_sdk_accepts_only_one_dial_and_never_redials_for_recording(self):
        from telethon.tl.types import InputPeerUser
        from pytgcalls.types import CallConfig, Device, Direction, Frame, StreamFrames
        from pytgcalls import PyTgCalls
        client = telegram.client_for({"app":"1", "hash":"a"*32})
        client.connect = AsyncMock()
        client.disconnect = AsyncMock()
        client.is_user_authorized = AsyncMock(return_value=True)
        client.is_connected = Mock(return_value=True)
        client.get_me = AsyncMock(return_value=Obj(id=9, bot=False))
        client.get_entity = AsyncMock(return_value=Obj(id=42, bot=False, deleted=False))
        client.get_input_entity = AsyncMock(return_value=InputPeerUser(9,22))
        with patch.object(telegram, "client_for", return_value=client):
            self.assertEqual(await self.route.open(), "dialing")
        sdk = self.route.calls
        outgoing, incoming = telegram.sources(False)
        try:
            with patch.object(PyTgCalls, "play", AsyncMock()) as actual:
                with self.assertRaises(telegram.TelegramFailure):
                    await sdk.play(77, outgoing, CallConfig())
                await sdk.play(42, outgoing, CallConfig())
                with self.assertRaises(telegram.TelegramFailure):
                    await sdk.record(42, incoming)
                with self.assertRaises(telegram.TelegramFailure):
                    await sdk.play(42, outgoing, CallConfig())
                actual.assert_awaited_once()
            self.route.joined = True
            frame = Frame(1, bytes(960), Frame.Info())
            await sdk._propagate(StreamFrames(42, Direction.INCOMING, Device.MICROPHONE, [frame]), sdk)
            self.phone.pcm.assert_called_once_with(bytes(960), 48000)
        finally:
            await self.route.close()
            client.disconnect.assert_awaited_once()

    async def test_telegram_media_has_no_mac_input_or_files(self):
        from pytgcalls.methods.utilities.stream_params import StreamParams
        from ntgcalls import MediaSource
        for video in (True, False):
            source, sink = telegram.sources(video)
            emit = await StreamParams.get_stream_params(source)
            receive = await StreamParams.get_record_params(sink)
            for desc in (emit, receive):
                self.assertEqual(desc.microphone.media_source, MediaSource.EXTERNAL)
                self.assertEqual(desc.microphone.channel_count, 1)
                self.assertEqual(desc.microphone.sample_rate, 48000)
                self.assertIsNone(desc.screen)
                self.assertIsNone(desc.speaker)
                self.assertEqual(bool(desc.camera), video)

    async def test_incoming_only_owner_disconnect_and_direction(self):
        from pytgcalls.types import Device, Direction, StreamFrames, ChatUpdate, Frame
        def audio(who=42, direction=Direction.INCOMING):
            return StreamFrames(who, direction, Device.MICROPHONE, [Frame(1, bytes(960), Frame.Info())])
        await self.route.update(None, audio())
        self.route.joined = True
        await self.route.update(None, audio(43))
        await self.route.update(None, audio(direction=Direction.OUTGOING))
        self.phone.pcm.assert_not_called()
        await self.route.update(None, audio())
        self.phone.pcm.assert_called_once_with(bytes(960), 48000)
        await self.route.update(None, ChatUpdate(42, ChatUpdate.Status.MIGRATE_TO_CONFERENCE_CALL))
        self.assertTrue(self.phone.ended.is_set())

    async def test_native_video_rotation_no_capture_when_disabled(self):
        from ntgcalls import VideoRotation
        from pytgcalls.types import Device, Direction, StreamFrames, Frame
        frame = Frame(1, telegram.avatar(), Frame.Info(width=320, height=240, rotation=VideoRotation.VIDEO_ROTATION_90))
        event = StreamFrames(42, Direction.INCOMING, Device.CAMERA, [frame])
        self.route.joined = True
        self.route.video = False
        await self.route.update(None, event)
        self.phone.frame.assert_not_called()
        self.route.video = True
        await self.route.update(None, event)
        self.assertEqual(self.phone.frame.call_args.args[0].size, (240, 320))
        frame.frame = b"short"
        self.assertIsNone(telegram.picture(frame))
        frame.info.width = 65536
        self.assertIsNone(telegram.picture(frame))

    async def test_native_call_audio_in_chunks_and_video_avatar(self):
        from pytgcalls.types import Device
        sent = []
        async def send(peer, kind, data, *args):
            sent.append((peer, kind, data))
            if len(sent) == 3:
                self.phone.ended.set()
        self.route.calls = Obj(send_frame=send)
        await self.route.write(b"A"*960 + b"B"*960)
        await self.route.pump()
        self.assertEqual(sent[0][:2], (42, Device.CAMERA))
        self.assertEqual(len(sent[0][2]), 115200)
        self.assertEqual(sent[1:], [(42, Device.MICROPHONE, b"A"*960), (42, Device.MICROPHONE, b"B"*960)])

    async def test_telegram_two_way_only_after_call_accepted(self):
        self.route.calls = Obj(play=AsyncMock(), record=AsyncMock(), leave_call=AsyncMock())
        self.route.pump = AsyncMock()
        self.route.calls.play.side_effect = lambda *args: self.phone.attach.assert_not_called()
        self.route.calls.record.side_effect = lambda *args: self.phone.attach.assert_not_called()
        self.phone.attach.side_effect = lambda *args: self.phone.ended.set()
        link = Obj()
        await self.route.run(link)
        self.phone.attach.assert_called_once_with(link)
        self.assertTrue(self.route.joined)
        await self.route.close()
        self.assertFalse(self.route.joined)

    async def test_remote_hang_up_while_preparing_audio_does_not_connect(self):
        self.route.calls = Obj(play=AsyncMock(), record=AsyncMock(), leave_call=AsyncMock())
        self.route.pump = AsyncMock()
        self.route.calls.play.side_effect = lambda *args: self.phone.attach.assert_not_called()
        self.route.calls.record.side_effect = lambda *args: self.phone.ended.set()
        link = Obj()
        await self.route.run(link)
        self.assertEqual(self.route.calls.play.await_args.args[0], 42)
        self.assertEqual(self.route.calls.record.await_args.args[0], 42)
        self.phone.attach.assert_not_called()
        self.assertFalse(self.route.joined)
        self.assertIsNone(self.route.sender)
        calls = self.route.calls
        await self.route.close()
        calls.leave_call.assert_awaited_once_with(42)

    async def test_login_fails_for_same_user_and_revokes(self):
        client = Obj(connect=AsyncMock(), is_connected=lambda: True, disconnect=AsyncMock(), log_out=AsyncMock())
        with patch.object(telegram, "prompt", AsyncMock(return_value=dict(app="18", hash="a"*32))), \
                patch.object(telegram, "client_for", Mock(return_value=client)), \
                patch.object(telegram, "authorize", AsyncMock(return_value=Obj(id=42, bot=False))):
            with self.assertRaises(telegram.TelegramFailure):
                await telegram.setup(dict(pair="42"))
        client.log_out.assert_awaited_once()
        client.disconnect.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
