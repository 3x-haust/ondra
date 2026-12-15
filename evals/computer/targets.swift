import AppKit

final class Targets: NSObject {
    let window = NSWindow(contentRect: NSRect(x: -18000, y: -18000, width: 480, height: 360), styleMask: [.titled], backing: .buffered, defer: false)
    var buttons = [NSButton]()
    var current = -1
    var count = 0
    var random: UInt64 = 743281

    func start() {
        window.title = "Ondra reaction test"
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        for i in 0..<24 {
            let b = NSButton(title: "Skip", target: self, action: #selector(hit(_:)))
            b.frame = NSRect(x: i % 4 * 120, y: i / 4 * 60, width: 120, height: 60)
            window.contentView!.addSubview(b)
            buttons.append(b)
        }
        advance()
        window.orderBack(nil)
        print("ready")
    }

    func advance() {
        repeat {
            random = random &* 6364136223846793005 &+ 1
        } while Int(random >> 32) % buttons.count == current
        current = Int(random >> 32) % buttons.count
        buttons[current].title = "Next \(count)"
        window.displayIfNeeded()
    }

    @objc func hit(_ sender: NSButton) {
        guard sender === buttons[current] else { print("miss"); return }
        sender.title = "Skip"
        count += 1
        advance()
        print(count)
    }
}

setbuf(stdout, nil)
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let targets = Targets()
DispatchQueue.main.async { targets.start() }
DispatchQueue.main.asyncAfter(deadline: .now() + 120) { exit(1) }
app.run()
