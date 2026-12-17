import CoreImage
import Darwin

typealias Fields = [String: Any]

func emit(_ value: Fields) {
    guard var data = try? JSONSerialization.data(withJSONObject: value) else { return }
    data.append(10)
    try? FileHandle.standardOutput.write(contentsOf: data)
}

func readConfiguration() -> Fields? {
    guard let line = readLine(), line.utf8.count <= 4096 else { return nil }
    return try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Fields
}

func appAlert(_ title: String, _ text: String, action: String) -> NSAlert {
    let panel = NSAlert()
    panel.messageText = title
    panel.informativeText = text
    panel.addButton(withTitle: action)
    panel.addButton(withTitle: "취소").keyEquivalent = "\u{1b}"
    return panel
}

func request(_ panel: NSAlert) -> Bool {
    NSApp.activate(ignoringOtherApps: true)
    return panel.runModal() == .alertFirstButtonReturn
}

func accountSetup(_ config: Fields) {
    if let value = config["url"] as? String, config["kind"] as? String == "qr",
       value.hasPrefix("tg://login?token="), let filter = CIFilter(name: "CIQRCodeGenerator") {
        filter.setValue(Data(value.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let code = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let image = CIContext().createCGImage(code, from: code.extent) else { return }
        let panel = NSAlert()
        panel.messageText = "통화에 쓸 텔레그램 계정 연결"
        panel.informativeText = "온드라 전용 계정의 텔레그램에서 설정 → 기기 → 데스크톱 기기 연결을 열고 스캔하세요. 이 QR을 공유하지 마세요."
        let view = NSImageView(frame: NSRect(x: 0, y: 0, width: 282, height: 282))
        view.wantsLayer = true
        view.layer?.backgroundColor = NSColor.white.cgColor
        view.image = NSImage(cgImage: image, size: NSSize(width: 242, height: 242))
        panel.accessoryView = view
        panel.addButton(withTitle: "취소")
        NSApp.activate(ignoringOtherApps: true)
        panel.runModal()
    } else if config["kind"] as? String == "password" {
        let prompt = appAlert("텔레그램 2단계 인증", "비밀번호는 이번 로그인에만 사용해요.", action: "연결")
        let entry = NSSecureTextField(frame: NSRect(x: 0, y: 0, width: 340, height: 26))
        prompt.accessoryView = entry
        prompt.window.initialFirstResponder = entry
        if request(prompt) { emit(["password":entry.stringValue]) }
        entry.stringValue = ""
    } else if config["kind"] as? String == "keys" {
        let prompt = appAlert("텔레그램 통화 연결", "my.telegram.org에서 발급한 API ID와 API hash를 입력하세요. 다음 화면에서 온드라 전용 사용자 계정으로 로그인해요. 로그인 세션은 이 Mac의 키체인에 보관해요. 받을 사람은 등록한 본인만 가능해요. 사용자명을 비우면 전용 계정의 연락처에서 확인해요.", action: "QR로 연결")
        let fields = NSView(frame: NSRect(x: 0, y: 0, width: 360, height: 106))
        let appid = NSTextField(frame: NSRect(x: 0, y: 76, width: 360, height: 26))
        let hash = NSSecureTextField(frame: NSRect(x: 0, y: 40, width: 360, height: 26))
        let user = NSTextField(frame: NSRect(x: 0, y: 4, width: 360, height: 26))
        appid.placeholderString = "API ID"
        hash.placeholderString = "API hash"
        user.placeholderString = "전화를 받을 내 @사용자명 (선택)"
        for entry in [appid, hash, user] { fields.addSubview(entry) }
        prompt.accessoryView = fields
        prompt.window.initialFirstResponder = appid
        if request(prompt) {
            emit(["app":appid.stringValue.trimmingCharacters(in: .whitespaces), "hash":hash.stringValue.trimmingCharacters(in: .whitespaces), "user":user.stringValue])
        }
        hash.stringValue = ""
    }
}

struct Endpoint {
    let video: Bool
    let slack: Bool
    let lease: UUID
    let url: URL
    let client: String
    let target: String

    init(_ data: Fields) throws {
        guard let via = data["via"] as? String, let owner = data["owner"] as? String,
              let lease = UUID(uuidString: data["lease"] as? String ?? ""), owner.utf8.count <= 254 else { throw CallFailure("peer") }
        self.lease = lease
        self.video = data["video"] as? Bool == true
        self.slack = via == "slack"
        self.target = owner
        if slack {
            guard let team = data["team"] as? String, team.range(of: #"^T[A-Z0-9]{2,31}$"#, options: .regularExpression) != nil,
                  owner.range(of: #"^[UW][A-Z0-9]{2,31}$"#, options: .regularExpression) != nil,
                  let url = URL(string: "slack://user?team=\(team)&id=\(owner)") else { throw CallFailure("peer") }
            self.url = url
            self.client = "Slack"
        } else {
            let scheme = video ? "facetime" : "facetime-audio"
            guard via == "imessage",
                  owner.range(of: #"^(?:\+?[0-9]{4,15}|[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+)$"#, options: .regularExpression) != nil,
                  let url = URL(string: "\(scheme):\(owner)") else { throw CallFailure("peer") }
            self.url = url
            self.client = "FaceTime"
        }
    }

    func application() throws -> URL {
        let allowed = slack ? ["com.tinyspeck.slackmacgap"] : ["com.apple.FaceTime", "com.apple.mobilephone"]
        guard let app = NSWorkspace.shared.urlForApplication(toOpen: url),
              let bundle = Bundle(url: app), allowed.contains(bundle.bundleIdentifier ?? "") else { throw CallFailure("client") }
        if !slack && !app.path.hasPrefix("/System/Applications/") { throw CallFailure("client") }
        return app
    }
}

final class CallBridge {
    let endpoint: Endpoint
    let output = VoiceOutput()
    var input: VoiceTap?
    var readers: Set<AudioObjectID> = []
    var joined = false
    var confirming = false
    var finishing = false
    let parent = getppid()
    let writer = DispatchQueue(label: "ondra.native.call.samples")
    let pending = DispatchSemaphore(value: 10)
    var timer: Timer?
    var timeout: Timer?
    var signalSource: DispatchSourceSignal?
    let started = ProcessInfo.processInfo.systemUptime

    init(_ endpoint: Endpoint) {
        self.endpoint = endpoint
    }

    func fail(_ error: Error) {
        emit(["error":(error as? CallFailure)?.kind ?? "client"])
        finish()
    }

    func finish() {
        guard !finishing else { return }
        finishing = true
        joined = false
        timer?.invalidate()
        timeout?.invalidate()
        output.close()
        input?.close()
        emit(["phase":"closed"])
        exit(0)
    }

    func start() throws {
        let path = try endpoint.application()
        if CallAudioObjects.processes.contains(where: {
            CallAudioObjects.ids($0, kAudioProcessPropertyIsRunningInput).first == 1 && CallAudioObjects.belongs($0, slack: endpoint.slack)
        }) { throw CallFailure("busy") }
        signal(SIGPIPE, SIG_IGN)
        signal(SIGTERM, SIG_IGN)
        let handler = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        handler.setEventHandler { [weak self] in self?.finish() }
        handler.resume()
        signalSource = handler
        try output.prepare(lease: endpoint.lease)
        emit(["phase":"microphone"])
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            while let line = readLine() {
                if line == "-" { DispatchQueue.main.async { self.output.interrupt() } }
                if line.hasPrefix("+"), line.utf8.count <= 12801, let chunk = Data(base64Encoded: String(line.dropFirst())) {
                    DispatchQueue.main.async {
                        if self.joined && self.checkRoute() { self.output.append(chunk) }
                    }
                }
            }
            DispatchQueue.main.async { self.finish() }
        }
        let timer = Timer(timeInterval: 0.35, repeats: true) { [self] _ in
            if getppid() != parent || parent <= 1 { finish() }
            if !joined && ProcessInfo.processInfo.systemUptime - started > 180 { fail(CallFailure("cancelled")) }
        }
        self.timeout = timer
        RunLoop.main.add(timer, forMode: .common)
        let name = endpoint.client
        let kind = endpoint.video ? "영상" : "음성"
        let instructions = endpoint.slack ? "Slack에서 열린 사용자를 확인하고 그 사람과 1대1 허들을 시작하세요." : "시스템의 발신 확인창에서 상대와 통화 종류를 확인하세요."
        let videoNote = endpoint.video ? " 영상 통화를 시작하면 Mac 카메라가 켜질 수 있어요. 온드라에 보여 줄 통화 창은 직접 선택해요." : ""
        let setup = appAlert("\(name) \(kind) 통화 · \(endpoint.target)", "먼저 \(name) 앱의 마이크를 ‘Ondra Voice’로 선택하세요. 기본 마이크를 쓰면 주변 소리가 상대에게 전달될 수 있어요. \(instructions)\(videoNote)", action: "\(name) 열기")
        let launch = NSWorkspace.OpenConfiguration()
        launch.activates = false
        NSWorkspace.shared.openApplication(at: path, configuration: launch) { _, _ in }
        guard request(setup) else { throw CallFailure("cancelled") }
        emit(["phase":"confirming"])
        NSWorkspace.shared.open([endpoint.url], withApplicationAt: path, configuration: NSWorkspace.OpenConfiguration()) { [self] _, error in
            if error != nil { fail(CallFailure("client")); return }
            let timer = Timer(timeInterval: 0.2, repeats: true) { [self] _ in check() }
            self.timer = timer
            RunLoop.main.add(timer, forMode: .common)
        }
    }

    func checkRoute() -> Bool {
        guard let device = output.mic?.device, device != CallAudioObjects.defaultInput else { return false }
        let now = CallAudioObjects.readers(device, excludingSelf: true)
        return !now.isEmpty && Set(now) == readers
    }

    func check() {
        guard !finishing, !confirming, let device = output.mic?.device else { return }
        if joined {
            if !checkRoute() { finish() }
            return
        }
        let current = CallAudioObjects.readers(device, excludingSelf: true)
        guard !current.isEmpty else { return }
        guard device != CallAudioObjects.defaultInput, current.allSatisfy({ CallAudioObjects.belongs($0, slack: endpoint.slack) })
            else { fail(CallFailure("access")); return }
        let active = current.filter { CallAudioObjects.ids($0, kAudioProcessPropertyIsRunningOutput).first == 1 }
        guard !active.isEmpty else { return }
        readers = Set(current)
        confirming = true
        let confirm = appAlert("이 1대1 통화에 온드라를 연결할까요?", "\(endpoint.client)에서 통화 중인 상대가 \(endpoint.target)인지 확인하세요. 연결하면 이 앱의 소리를 이 Mac에서 글로 바꿔 대화 모델에 보내요. 다른 사람을 추가하기 전에 연결을 끊으세요.", action: "연결")
        guard request(confirm), checkRoute() else { fail(CallFailure("cancelled")); return }
        do {
            let tap = try VoiceTap(active, mic: false)
            input = tap
            try tap.receive { [weak self] data, rate in
                guard let self, self.pending.wait(timeout: .now()) == .success else { return }
                self.writer.async {
                    defer { self.pending.signal() }
                    guard self.joined else { return }
                    emit(["sound":data.base64EncodedString(),"rate":rate])
                }
            }
            guard checkRoute() else { finish(); return }
            emit(["phase":"connected"])
            joined = true
            confirming = false
        } catch { fail(error) }
    }
}

func checkEndpoints() throws {
    let match = CallAudioObjects.matchingReaders
    guard match(5, false, [1: [5]]).isEmpty, match(5, false, [1: []]).isEmpty,
          match(5, true, [1: []]) == [1], match(5, true, [1: [5], 2: [7]]) == [1],
          match(5, true, [1: [6]]).isEmpty, match(5, true, [1: [], 2: []]).isEmpty,
          match(5, true, [1: [], 2: [5]]).isEmpty,
          match(5, true, [1: [], 2: [6]]).isEmpty else { throw CallFailure("scope") }
    let base: Fields = ["via":"imessage", "owner":"camera+test@example.org", "lease":UUID().uuidString]
    let a = try Endpoint(base)
    let b = try Endpoint(base.merging(["video":true]) { _, new in new })
    let c = try Endpoint(base.merging(["via":"slack", "owner":"U123", "team":"T456"]) { _, new in new })
    guard a.url.scheme == "facetime-audio", b.url.scheme == "facetime", c.url.absoluteString == "slack://user?team=T456&id=U123" else { throw CallFailure("scheme") }
    for bad in ["tel:1234567890", "+1234&x", "a@x.org?to=y@x.org", "someone", "https://example.org"] {
        if (try? Endpoint(base.merging(["owner":bad]) { _, new in new })) != nil { throw CallFailure("invalidAccepted") }
    }
    emit(["schemes": [a.url.scheme!, b.url.scheme!, c.url.scheme!], "facetime": (try? b.application()) != nil, "audio": (try? a.application()) != nil, "slack": (try? c.application()) != nil])
}


func testCallAudio(_ lease: UUID) throws {
    let voice = VoiceOutput()
    let before = CallAudioObjects.defaultInput
    defer { voice.close() }
    try voice.prepare(lease: lease)
    guard let mic = voice.mic, before == CallAudioObjects.defaultInput else { throw CallFailure("audioRoute") }
    Thread.sleep(forTimeInterval: 0.15)
    let input = mic.device
    let ready = DispatchSemaphore(value: 0)
    let receiving = DispatchSemaphore(value: 0)
    try mic.receive { bytes, _ in
        let found = bytes.withUnsafeBytes { raw in
            raw.bindMemory(to: Float.self).contains { abs($0) >= 0.00005 }
        }
        receiving.signal()
        if found { ready.signal() }
    }
    for _ in 0..<25 {
        if CallAudioObjects.readers(input).contains(where: { CallAudioObjects.pid($0) == getpid() }) { break }
        Thread.sleep(forTimeInterval: 0.04)
    }
    let clients = CallAudioObjects.readers(input)
    guard !clients.isEmpty, clients.allSatisfy({ CallAudioObjects.pid($0) == getpid() }) else {
        throw CallFailure("audioBusy")
    }
    guard receiving.wait(timeout: .now() + 0.4) == .success else { throw CallFailure("audioPermission") }
    let tone = (0 ..< 960).map { Int16(16.0 * sin(Double($0) * 2 * .pi / 120.0)) }
    let data = tone.withUnsafeBytes { Data($0) }
    for _ in 0 ..< 20 {
        voice.append(data)
        if ready.wait(timeout: .now() + 0.020) == .success {
            voice.close()
            guard before == CallAudioObjects.defaultInput else { throw CallFailure("defaultMicrophone") }
            return
        }
    }
    throw CallFailure("audioSilent")
}

let action = CommandLine.arguments.dropFirst().first
if action == "test", let key = CommandLine.arguments.last, let uuid = UUID(uuidString: key) {
    do { try testCallAudio(uuid); exit(0) }
    catch {
        switch (error as? CallFailure)?.kind {
        case "audioPermission": exit(2)
        case "audioBusy": exit(3)
        case "audioSilent": exit(4)
        default: exit(1)
        }
    }
}
if action == "check" {
    do { try checkEndpoints(); exit(0) } catch { exit(1) }
}
if action == "clean", let key = CommandLine.arguments.last, let uuid = UUID(uuidString: key) {
    CallAudioObjects.clean(uuid)
    exit(0)
}
guard let data = readConfiguration() else { exit(1) }
let application = NSApplication.shared
application.setActivationPolicy(.accessory)
var bridge: CallBridge?
DispatchQueue.main.async {
    if action == "setup" { accountSetup(data); exit(0) }
    do {
        guard action == "call" else { throw CallFailure("invalid") }
        let call = CallBridge(try Endpoint(data))
        bridge = call
        try call.start()
    } catch {
        emit(["error":(error as? CallFailure)?.kind ?? "client"])
        bridge?.finish()
        exit(1)
    }
}
application.run()
