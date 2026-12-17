import AppKit
import AVFoundation
import CoreAudio
import Foundation

struct CallFailure: Error {
    let kind: String
    init(_ message: String) { kind = message }
}

enum CallAudioObjects {
    static func ids(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> [UInt32] {
        var a = AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
        var n: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(object, &a, 0, nil, &n) == noErr, n > 0, n % 4 == 0 else { return [] }
        var values = [UInt32](repeating: 0, count: Int(n / 4))
        guard AudioObjectGetPropertyData(object, &a, 0, nil, &n, &values) == noErr else { return [] }
        return Array(values.prefix(Int(n / 4)))
    }

    static var processes: [AudioObjectID] {
        ids(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyProcessObjectList)
    }

    static func pid(_ object: AudioObjectID) -> pid_t {
        pid_t(bitPattern: ids(object, kAudioProcessPropertyPID).first ?? 0)
    }

    static var defaultInput: AudioObjectID? {
        ids(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice).first
    }

    static func matchingReaders(_ device: AudioObjectID, running: Bool, input: [AudioObjectID: [AudioObjectID]]) -> [AudioObjectID] {
        guard running else { return [] }
        let known = input.filter { $0.value.contains(device) }
        let unnamed = input.filter { $0.value.isEmpty }
        if unnamed.isEmpty { return Array(known.keys) }
        if input.count == 1 && known.isEmpty { return Array(unnamed.keys) }
        return []
    }

    static func readers(_ device: AudioObjectID, excludingSelf: Bool = false) -> [AudioObjectID] {
        guard ids(device, kAudioDevicePropertyDeviceIsRunningSomewhere).first == 1 else { return [] }
        var input = [AudioObjectID: [AudioObjectID]]()
        for obj in processes where ids(obj, kAudioProcessPropertyIsRunningInput).first == 1 {
            if excludingSelf && pid(obj) == getpid() { continue }
            input[obj] = ids(obj, kAudioProcessPropertyDevices, kAudioObjectPropertyScopeInput)
        }
        return matchingReaders(device, running: true, input: input)
    }

    static func format(_ device: AudioObjectID) throws -> AudioStreamBasicDescription {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreamFormat, mScope: kAudioDevicePropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
        var desc = AudioStreamBasicDescription()
        var n = UInt32(MemoryLayout.size(ofValue: desc))
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &n, &desc) == noErr, desc.mFormatID == kAudioFormatLinearPCM,
              desc.mFormatFlags & kAudioFormatFlagIsFloat != 0, desc.mBitsPerChannel == 32,
              desc.mChannelsPerFrame == 1, (8000 ... 192000).contains(desc.mSampleRate) else { throw CallFailure("audioFormat") }
        return desc
    }
}

final class VoiceTap {
    private var tap: AudioObjectID = 0
    private(set) var device: AudioObjectID = 0
    private var reader: AudioDeviceIOProcID?
    private let queue = DispatchQueue(label: "dev.3xhaust.ondra.receive", qos: .userInitiated)
    static func deviceUID(_ lease: UUID) -> String { "dev.3xhaust.ondra.voice." + lease.uuidString }
    static let name = "Ondra Voice"

    init(_ objects: [AudioObjectID], mic: Bool, lease: UUID = UUID()) throws {
        guard !objects.isEmpty, !objects.contains(0) else { throw CallFailure("audioProcess") }
        let desc = CATapDescription(monoMixdownOfProcesses: objects)
        desc.uuid = lease
        desc.name = mic ? Self.name : "Ondra · Call"
        desc.isPrivate = !mic
        desc.muteBehavior = mic ? .muted : .unmuted
        if #available(macOS 26.0, *) { desc.isProcessRestoreEnabled = false }
        guard AudioHardwareCreateProcessTap(desc, &tap) == noErr, tap != 0 else { throw CallFailure("audioPermission") }
        let settings: [String: Any] = [
            kAudioAggregateDeviceNameKey: desc.name,
            kAudioAggregateDeviceUIDKey: Self.deviceUID(lease),
            kAudioAggregateDeviceIsPrivateKey: !mic,
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: desc.uuid.uuidString]]
        ]
        if AudioHardwareCreateAggregateDevice(settings as CFDictionary, &device) != noErr || device == 0 {
            close()
            throw CallFailure("audioRoute")
        }
    }

    func receive(_ block: @escaping (Data, Int) -> Void) throws {
        let f = try CallAudioObjects.format(device)
        let rate = Int(f.mSampleRate)
        let err = AudioDeviceCreateIOProcIDWithBlock(&reader, device, queue) { _, input, _, _, _ in
            let buf = input.pointee.mBuffers
            guard buf.mNumberChannels == 1, let samples = buf.mData, buf.mDataByteSize > 0 else { return }
            block(Data(bytes: samples, count: Int(buf.mDataByteSize)), rate)
        }
        guard err == noErr, let reader, AudioDeviceStart(device, reader) == noErr else { throw CallFailure("audioPermission") }
    }

    func close() {
        if let reader {
            AudioDeviceStop(device, reader)
            AudioDeviceDestroyIOProcID(device, reader)
            self.reader = nil
        }
        if device != 0 { AudioHardwareDestroyAggregateDevice(device); device = 0 }
        if tap != 0 { AudioHardwareDestroyProcessTap(tap); tap = 0 }
    }

    deinit { close() }
}

final class VoiceOutput {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private let format = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 1)!
    private(set) var mic: VoiceTap?

    func prepare(lease: UUID = UUID()) throws {
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        engine.prepare()
        try engine.start()
        let objects = CallAudioObjects.processes.filter { CallAudioObjects.pid($0) == getpid() }
        mic = try VoiceTap(objects, mic: true, lease: lease)
        guard mic?.device != CallAudioObjects.defaultInput else {
            close()
            throw CallFailure("defaultMicrophone")
        }
    }

    func append(_ bytes: Data) {
        guard !bytes.isEmpty, bytes.count <= 9600, bytes.count % 2 == 0, mic != nil, engine.isRunning,
              let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: UInt32(bytes.count / 2)),
              let out = buf.floatChannelData?[0] else { return }
        bytes.withUnsafeBytes { data in
            for i in 0 ..< bytes.count / 2 {
                out[i] = Float(data.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768
            }
        }
        buf.frameLength = buf.frameCapacity
        player.scheduleBuffer(buf)
        if !player.isPlaying { player.play() }
    }

    func interrupt() { player.stop() }

    func close() {
        player.stop()
        engine.stop()
        mic?.close()
        mic = nil
    }

    deinit { close() }
}

extension CallAudioObjects {
    static func value(_ id: AudioObjectID, _ property: AudioObjectPropertySelector) -> AnyObject? {
        var address = AudioObjectPropertyAddress(mSelector: property, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var pointer: Unmanaged<AnyObject>?
        var n = UInt32(MemoryLayout.size(ofValue: pointer))
        if AudioObjectGetPropertyData(id, &address, 0, nil, &n, &pointer) != noErr { return nil }
        return pointer?.takeRetainedValue()
    }

    static func clean(_ lease: UUID) {
        let system = AudioObjectID(kAudioObjectSystemObject)
        for id in ids(system, kAudioHardwarePropertyDevices)
        where value(id, kAudioDevicePropertyDeviceUID) as? String == VoiceTap.deviceUID(lease) && value(id, kAudioObjectPropertyName) as? String == VoiceTap.name {
            AudioHardwareDestroyAggregateDevice(id)
        }
        for id in ids(system, kAudioHardwarePropertyTapList) {
            if let desc = value(id, kAudioTapPropertyDescription) as? CATapDescription, desc.name == VoiceTap.name, desc.uuid == lease {
                AudioHardwareDestroyProcessTap(id)
            }
        }
    }

    static func belongs(_ object: AudioObjectID, slack: Bool) -> Bool {
        let bundle = value(object, kAudioProcessPropertyBundleID) as? String ?? ""
        guard let url = NSRunningApplication(processIdentifier: pid(object))?.executableURL ?? executable(pid(object)) else { return false }
        let path = url.resolvingSymlinksInPath().path
        if slack {
            guard bundle == "com.tinyspeck.slackmacgap" || bundle.hasPrefix("com.tinyspeck.slackmacgap.helper") else { return false }
            return ["/Applications/", NSHomeDirectory() + "/Applications/"].contains { path.hasPrefix($0 + "Slack.app/Contents/") }
        }
        guard path.hasPrefix("/System/") || path.hasPrefix("/usr/libexec/") else { return false }
        return ["com.apple.avconferenced", "com.apple.FaceTime", "com.apple.mobilephone"].contains(bundle) ||
            url.lastPathComponent == "avconferenced"
    }

    static func executable(_ pid: pid_t) -> URL? {
        var buf = [CChar](repeating: 0, count: 4096)
        guard pid > 0, proc_pidpath(pid, &buf, UInt32(buf.count)) > 0 else { return nil }
        return URL(fileURLWithPath: String(cString: buf))
    }
}
