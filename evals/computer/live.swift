import AppKit

func backdrop() -> NSScreen? {
    NSScreen.screens.first { s in
        guard let n = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? UInt32 else { return false }
        return CGDisplayVendorNumber(n) == 0x1234 && CGDisplayModelNumber(n) == 0x4f44 && CGDisplaySerialNumber(n) == 0x4f4400ff && CGDisplayIsInMirrorSet(n) == 0
    }
}

guard backdrop() != nil else { exit(2) }
if CommandLine.arguments.contains("--check") { exit(0) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)

final class Trial: NSObject {
    let screen = backdrop()!
    lazy var window = NSWindow(contentRect: NSRect(x: 100, y: 140, width: 480, height: 260), styleMask: [.titled], backing: .buffered, defer: false, screen: screen)
    let cue = NSTextField(labelWithString: "Ready")
    let result = NSTextField(labelWithString: "")
    var buttons = [NSButton]()
    var step = 0
    var onset = 0.0
    var times = [String]()
    var reading = false

    func start() {
        window.title = "Ondra live fixture"
        window.ignoresMouseEvents = true
        window.setFrameOrigin(NSPoint(x: screen.frame.minX + 150, y: screen.frame.minY + 150))
        guard screen.frame.contains(window.frame), backdrop() == screen else { exit(3) }
        cue.frame = NSRect(x: 25, y: 144, width: 430, height: 75)
        cue.font = NSFont.systemFont(ofSize: 34, weight: .bold)
        cue.alignment = .center
        result.frame = NSRect(x: 25, y: 12, width: 430, height: 30)
        window.contentView!.addSubview(cue)
        window.contentView!.addSubview(result)
        for i in 0..<3 {
            let b = NSButton(title: ["Begin", "Skip", "Visual"][i], target: self, action: #selector(hit(_:)))
            b.frame = NSRect(x: 15 + i * 150, y: 60, width: 142, height: 50)
            window.contentView!.addSubview(b)
            buttons.append(b)
        }
        window.orderBack(nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + 45) { exit(0) }
    }

    func next() {
        let name = step % 2 == 0 ? "Circle" : "Square"
        buttons[(step + 1) % 3].title = name
        cue.stringValue = name
        onset = ProcessInfo.processInfo.systemUptime
        window.displayIfNeeded()
    }

    func visualNext() {
        cue.stringValue = "Watch"
        DispatchQueue.main.asyncAfter(deadline: .now() + (self.times.isEmpty ? 1.0 : 0.32)) {
            let fruit = ["Pear", "Lime", "Plum", "Pear", "Plum", "Lime"][self.times.count]
            self.cue.stringValue = "Choose " + fruit
            self.onset = ProcessInfo.processInfo.systemUptime
            self.window.displayIfNeeded()
        }
    }

    @objc func hit(_ button: NSButton) {
        if button.title == "Visual" {
            for (i, b) in buttons.enumerated() { b.title = ["Lime", "Plum", "Pear"][i] }
            cue.stringValue = "Choose Lime"
            return
        }
        if reading {
            guard cue.stringValue == "Choose " + button.title else { result.stringValue = "Miss"; return }
            times.append(String(Int((ProcessInfo.processInfo.systemUptime - onset) * 1000)))
            result.stringValue = "Reaction " + times.joined(separator: ",")
            if times.count < 6 { visualNext() }
            return
        }
        if cue.stringValue.hasPrefix("Choose") {
            result.stringValue = "Chose " + button.title + " on " + cue.stringValue
            return
        }
        if button.title == "Begin" {
            button.title = "Skip"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.75) { self.next() }
            return
        }
        guard button.title == cue.stringValue else { result.stringValue = "Miss"; return }
        times.append(String(Int((ProcessInfo.processInfo.systemUptime - onset) * 1000)))
        result.stringValue = "Reaction " + times.joined(separator: ",")
        button.title = "Skip"
        step += 1
        if step < 8 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.26) { self.next() } }
    }
}

let trial = Trial()
let triggers = [SIGUSR1, SIGUSR2].map { number in
    signal(number, SIG_IGN)
    let trigger = DispatchSource.makeSignalSource(signal: number, queue: .main)
    trigger.setEventHandler {
        if trial.cue.stringValue == "Ready" {
            trial.hit(trial.buttons[number == SIGUSR1 ? 0 : 2])
        } else if number == SIGUSR1 && trial.cue.stringValue == "Choose Lime" {
            trial.reading = true
            trial.visualNext()
        } else if number == SIGUSR2 && trial.cue.stringValue == "Choose Lime" {
            trial.cue.stringValue = "Choose Plum"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) { trial.cue.stringValue = "Choose Pear" }
        }
    }
    trigger.resume()
    return trigger
}
DispatchQueue.main.async { trial.start() }
app.run()
