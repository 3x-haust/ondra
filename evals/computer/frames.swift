import QuartzCore
import AppKit
import CoreMedia
import ScreenCaptureKit
import VideoToolbox

final class Fixture: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let left = NSScreen.screens.min { $0.frame.minX < $1.frame.minX }!
let window = Fixture(contentRect: NSRect(x: left.frame.minX - 639, y: left.frame.minY + 40, width: 640, height: 360), styleMask: [.borderless], backing: .buffered, defer: false)
window.ignoresMouseEvents = true
window.hasShadow = false
let tile = NSView(frame: NSRect(x: 0, y: 0, width: 400, height: 300))
window.contentView!.addSubview(tile)
tile.wantsLayer = true
window.isOpaque = false; window.backgroundColor = .clear
window.orderBack(nil)
precondition(!NSScreen.screens.contains { $0.frame.intersects(window.convertToScreen(tile.frame)) })
DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
    let pid = ProcessInfo.processInfo.processIdentifier
    let id = CGWindowID(window.windowNumber)
    let bounds = cgWindowBounds(id)!
    let feed = WindowFeed(pid: pid, frame: bounds)
    var tick = 0
    var first = 0.0
    var last = 0.0
    var previous = -1
    let start = CACurrentMediaTime()
    var frames = 0
    var changes = 0
    var lastColor: UInt8?
    var fence = mach_absolute_time()
    var fresh = 0
    var encoded = 0
    Timer.scheduledTimer(withTimeInterval: 1 / 60, repeats: true) { _ in
        tick += 1
        let now = CACurrentMediaTime()
        let colorNow = NSColor(calibratedRed: CGFloat(tick % 50) / 50, green: 0, blue: 0.5, alpha: 1)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        tile.layer?.backgroundColor = colorNow.cgColor
        CATransaction.commit()
        CATransaction.flush()
        if let (target, buffer, count) = feed.current(after: 0), count != previous {
            precondition(target.windowID == id)
            if previous == -1 { first = now }
            last = now
            previous = count
            frames += 1
            if feed.current(after: fence) != nil { fresh += 1 }
            CVPixelBufferLockBaseAddress(buffer, .readOnly)
            let color = CVPixelBufferGetBaseAddress(buffer)!.load(fromByteOffset: 180 * CVPixelBufferGetBytesPerRow(buffer) + 320 * 4 + 2, as: UInt8.self)
            CVPixelBufferUnlockBaseAddress(buffer, .readOnly)
            if lastColor != color { changes += 1 }
            lastColor = color
            if frames % 10 == 2 {
                precondition(feedImage(feed, frame: bounds.offsetBy(dx: 8, dy: 0), after: fence) == nil)
                precondition(feedImage(feed, frame: bounds, after: UInt64.max) == nil)
                if let (data, fields) = feedImage(feed, frame: bounds, after: fence) {
                    precondition(!data.isEmpty && fields["windowID"] as? Int == Int(id))
                    precondition((fields["liveFrames"] as? Int ?? 0) >= count)
                    encoded += 1
                }
            }
            fence = mach_absolute_time()
        }
        if now - start >= 2.5 {
            print("frames", frames, "different", changes, "fresh", fresh, "encoded", encoded, "firstMs", frames > 0 ? Int((first - start) * 1000) : -1, "fps", Double(max(0, frames - 1)) / max(0.001, last - first))
            precondition(feed.current(after: UInt64.max) == nil)
            feed.stop()
            precondition(feed.current(after: 0) == nil)
            exit(changes > 5 && fresh > 5 && encoded > 0 ? 0 : 1)
        }
    }
}
app.run()
