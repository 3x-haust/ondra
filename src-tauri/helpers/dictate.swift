import AVFoundation
import Accelerate
import Foundation
import Speech

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj), let line = String(data: data, encoding: .utf8) else { return }
    print(line)
}

func fail(_ code: String, _ error: Error? = nil) -> Never {
    var obj: [String: Any] = ["error": code]
    if let error { obj["detail"] = error.localizedDescription }
    emit(obj)
    exit(1)
}

var lang = "ko-KR"
var maxSeconds = 120.0
var argv = CommandLine.arguments.dropFirst().makeIterator()
while let a = argv.next() {
    switch a {
    case "--lang": lang = argv.next() ?? lang
    case "--max": maxSeconds = Double(argv.next() ?? "") ?? maxSeconds
    case "--version":
        print("ondra-dictate 1.0.0")
        exit(0)
    default: break
    }
}

final class LevelMeter {
    private var last: UInt64 = 0
    private var peak: Float = 0

    func feed(_ buffer: AVAudioPCMBuffer) -> Double? {
        guard let ch = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return nil }
        var rms: Float = 0
        vDSP_rmsqv(ch, 1, &rms, vDSP_Length(buffer.frameLength))
        peak = max(peak, rms)
        let now = DispatchTime.now().uptimeNanoseconds
        guard now - last >= 50_000_000 else { return nil }
        last = now
        let db = 20 * log10(max(peak, 1e-6))
        peak = 0
        return (Double(min(1, max(0, (db + 50) / 50))) * 1000).rounded() / 1000
    }
}

final class Dictation {
    let recognizer: SFSpeechRecognizer
    let engine = AVAudioEngine()
    let request = SFSpeechAudioBufferRecognitionRequest()
    var task: SFSpeechRecognitionTask?
    var text = ""
    var recording = false
    var stopping = false
    var done = false

    init(_ recognizer: SFSpeechRecognizer) { self.recognizer = recognizer }

    func start() {
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = true
        request.taskHint = .dictation
        request.addsPunctuation = true
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount > 0, format.sampleRate > 0 else { fail("no-mic") }
        let meter = LevelMeter()
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [request] buffer, _ in
            request.append(buffer)
            if let level = meter.feed(buffer) {
                DispatchQueue.main.async { emit(["level": level]) }
            }
        }
        engine.prepare()
        do { try engine.start() } catch { fail("no-mic", error) }
        recording = true
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            self?.handle(result, error)
        }
        emit(["ready": true])
        DispatchQueue.main.asyncAfter(deadline: .now() + maxSeconds) { [weak self] in
            guard let self, !self.stopping, !self.done else { return }
            emit(["limit": true])
            self.stop()
        }
    }

    func handle(_ result: SFSpeechRecognitionResult?, _ error: Error?) {
        if done { return }
        if let result {
            let words = result.bestTranscription.formattedString
            if result.isFinal { return finish(words) }
            if words != text {
                text = words
                emit(["partial": words])
            }
        }
        guard let error else { return }
        if stopping { return finish(text) }
        fail("failed", error)
    }

    func stop() {
        if stopping || done { return }
        stopping = true
        guard recording else { return finish("") }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        request.endAudio()
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            guard let self else { return }
            self.finish(self.text)
        }
    }

    func cancel() -> Never {
        task?.cancel()
        if recording { engine.stop() }
        exit(0)
    }

    func finish(_ words: String) {
        if done { return }
        done = true
        emit(["final": words])
        exit(0)
    }
}

guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: lang)) else { fail("unavailable") }
let dictation = Dictation(recognizer)

Thread.detachNewThread {
    while let line = readLine() {
        switch line.trimmingCharacters(in: .whitespaces) {
        case "cancel": DispatchQueue.main.async { dictation.cancel() }
        case "stop": DispatchQueue.main.async { dictation.stop() }
        default: continue
        }
    }
    DispatchQueue.main.async { dictation.stop() }
}

func authorizeMic(_ next: @escaping () -> Void) {
    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized: next()
    case .notDetermined:
        AVCaptureDevice.requestAccess(for: .audio) { ok in
            DispatchQueue.main.async { if ok { next() } else { fail("mic-denied") } }
        }
    default: fail("mic-denied")
    }
}

func authorizeSpeech(_ next: @escaping () -> Void) {
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: next()
    case .notDetermined:
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async { if status == .authorized { next() } else { fail("speech-denied") } }
        }
    default: fail("speech-denied")
    }
}

authorizeMic {
    authorizeSpeech {
        guard !dictation.stopping, !dictation.done else { return }
        guard recognizer.isAvailable else { fail("unavailable") }
        guard recognizer.supportsOnDeviceRecognition else { fail("no-on-device") }
        dictation.start()
    }
}

RunLoop.main.run()
