import AppKit
import AVFoundation
import CoreAudio
import Foundation

setvbuf(stdout, nil, _IOLBF, 0)
let printing = DispatchQueue(label: "pet-ears.out")

func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value), let line = String(data: data, encoding: .utf8) else { return }
    printing.async { print(line) }
}

func leave(_ code: Int32, _ why: String? = nil) -> Never {
    if let why { emit(["error": why]) }
    printing.sync {}
    exit(code)
}

func value(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope) -> [UInt32] {
    var address = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(object, &address, 0, nil, &size) == noErr, size >= 4 else { return [] }
    var values = [UInt32](repeating: 0, count: Int(size / 4))
    return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &values) == noErr ? values : []
}

func onHeadphones() -> Bool {
    guard let device = value(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal).first else { return false }
    if value(device, kAudioDevicePropertyDataSource, kAudioObjectPropertyScopeOutput).contains(0x6864_706E) { return true }
    return value(device, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput).contains {
        value($0, kAudioStreamPropertyTerminalType, kAudioObjectPropertyScopeGlobal).contains(kAudioStreamTerminalTypeHeadphones)
    }
}

final class Line {
    let engine = AVAudioEngine()
    let clean: Bool
    private let player = AVAudioPlayerNode()
    private let voice = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 48_000, channels: 1, interleaved: false)!

    init(clean: Bool) { self.clean = clean }

    func prepare() throws -> AVAudioFormat {
        let input = engine.inputNode
        if clean {
            try input.setVoiceProcessingEnabled(true)
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
        }
        let rate = engine.outputNode.outputFormat(forBus: 0).sampleRate
        guard let out = clean ? voice : AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2) else { throw NSError(domain: "pet-ears", code: 1) }
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: voice)
        engine.connect(engine.mainMixerNode, to: engine.outputNode, format: out)
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, format.commonFormat == .pcmFormatFloat32 else {
            throw NSError(domain: "pet-ears", code: 1)
        }
        engine.prepare()
        return format
    }

    func start(_ hear: @escaping (Data, Int) -> Void) throws {
        let format = try prepare()
        engine.inputNode.installTap(onBus: 0, bufferSize: 960, format: format) { buffer, _ in
            guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
            hear(Data(bytes: samples, count: Int(buffer.frameLength) * 4), Int(buffer.format.sampleRate))
        }
        try engine.start()
        player.play()
    }

    func stop() {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
    }

    func play(_ data: Data) {
        let count = data.count / 2
        guard count > 0, engine.isRunning, let buffer = AVAudioPCMBuffer(pcmFormat: voice, frameCapacity: AVAudioFrameCount(count)) else { return }
        buffer.frameLength = AVAudioFrameCount(count)
        data.withUnsafeBytes { raw in
            for i in 0 ..< count {
                buffer.floatChannelData![0][i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))) / 32768
            }
        }
        player.scheduleBuffer(buffer)
    }

    func hush() {
        player.stop()
        if engine.isRunning { player.play() }
    }
}

final class Ears {
    private var line: Line?
    private var next: Line?
    private var talking = false
    private var waiting: [Data] = []

    func start() throws {
        let fresh = Line(clean: talking && !onHeadphones())
        next = fresh
        do {
            try fresh.start { [weak self, weak fresh] data, rate in
                DispatchQueue.main.async {
                    guard let self, let fresh else { return }
                    if self.next === fresh { self.settle(fresh) }
                    if self.line === fresh { emit(["sound": data.base64EncodedString(), "rate": rate]) }
                }
            }
        } catch {
            fresh.stop()
            next = nil
            throw error
        }
    }

    private func settle(_ fresh: Line) {
        line?.stop()
        line = fresh
        next = nil
        waiting.forEach(fresh.play)
        waiting = []
    }

    func turn(_ on: Bool) {
        guard on != talking else { return }
        talking = on
        if (next ?? line)?.clean != (on && !onHeadphones()) { restart() }
    }

    func changed(_ engine: AVAudioEngine) {
        if engine === line?.engine || engine === next?.engine { restart() }
    }

    func restart(_ tries: Int = 6) {
        next?.stop()
        next = nil
        do { try start() } catch {
            if tries == 0 { leave(3, "microphone") }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { if self.next == nil { self.restart(tries - 1) } }
        }
    }

    func play(_ data: Data) {
        if let line, next == nil { line.play(data) } else if waiting.count < 1500 { waiting.append(data) }
    }

    func hush() {
        waiting = []
        line?.hush()
    }
}

let ears = Ears()
if CommandLine.arguments.dropFirst().first == "check" {
    do {
        let format = try Line(clean: true).prepare()
        emit(["ok": true, "rate": Int(format.sampleRate), "channels": Int(format.channelCount)])
        leave(0)
    } catch { leave(3, "microphone") }
}

let allowed = DispatchSemaphore(value: 0)
var granted = false
AVCaptureDevice.requestAccess(for: .audio) { ok in
    granted = ok
    allowed.signal()
}
allowed.wait()
if !granted { leave(2, "permission") }
do { try ears.start() } catch { leave(3, "microphone") }
emit(["phase": "connected"])

let changes = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { note in
    if let engine = note.object as? AVAudioEngine { ears.changed(engine) }
}

var front = ""
let watch = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
    guard let app = NSWorkspace.shared.frontmostApplication, let name = app.localizedName, app.processIdentifier != getppid(), name != front else { return }
    front = name
    emit(["front": name])
}

Thread.detachNewThread {
    while let line = readLine() {
        if line == "-" {
            DispatchQueue.main.async { ears.hush() }
        } else if line == "=1" || line == "=0" {
            DispatchQueue.main.async { ears.turn(line == "=1") }
        } else if line.first == "+", let data = Data(base64Encoded: String(line.dropFirst())), data.count <= 65_536 {
            DispatchQueue.main.async { ears.play(data) }
        }
    }
    leave(0)
}
withExtendedLifetime((changes, watch)) { RunLoop.main.run() }
