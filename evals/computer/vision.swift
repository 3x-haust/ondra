import Foundation
import CoreText
import AppKit
import CoreVideo
import CoreMedia
import CoreML
import VideoToolbox
import Vision

typealias Record = [String: Any]

func buffer(_ encoded: String) -> CVPixelBuffer {
    let data = Data(base64Encoded: encoded)!
    let source = CGImageSourceCreateWithData(data as CFData, nil)!
    let img = CGImageSourceCreateImageAtIndex(source, 0, nil)!
    var value: CVPixelBuffer?
    precondition(CVPixelBufferCreate(nil, img.width, img.height, kCVPixelFormatType_32BGRA, nil, &value) == kCVReturnSuccess)
    let frame = value!
    CVPixelBufferLockBaseAddress(frame, [])
    let ctx = CGContext(data: CVPixelBufferGetBaseAddress(frame), width: img.width, height: img.height, bitsPerComponent: 8,
                        bytesPerRow: CVPixelBufferGetBytesPerRow(frame), space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
    CVPixelBufferUnlockBaseAddress(frame, [])
    return frame
}

func mediaSample(_ image: CVPixelBuffer, at ticks: UInt64) -> CMSampleBuffer {
    var format: CMVideoFormatDescription?
    precondition(CMVideoFormatDescriptionCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: image, formatDescriptionOut: &format) == noErr)
    var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: CMClockMakeHostTimeFromSystemUnits(ticks), decodeTimeStamp: .invalid)
    var sample: CMSampleBuffer?
    precondition(CMSampleBufferCreateReadyWithImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: image, formatDescription: format!,
                                                        sampleTiming: &timing, sampleBufferOut: &sample) == noErr)
    return sample!
}

final class MatrixFixture {
    let n: Int
    let edge: Int
    let typeface: String
    let dark: Bool
    let disrupt: Bool
    var cells: [Int]
    var random: UInt64
    var merged = 0
    var valid = 0
    var picture: CVPixelBuffer!

    init(_ input: Record) {
        cells = input["values"] as! [Int]
        n = Int(sqrt(Double(cells.count)))
        edge = input["side"] as! Int
        typeface = input["typeface"] as! String
        random = UInt64(input["seed"] as! Int)
        dark = input["dark"] as! Bool
        disrupt = input["disrupt"] as? Bool == true
        precondition(n * n == cells.count)
        render()
    }

    func render() {
        var value: CVPixelBuffer?
        precondition(CVPixelBufferCreate(nil, edge, edge, kCVPixelFormatType_32BGRA, nil, &value) == kCVReturnSuccess)
        picture = value!
        CVPixelBufferLockBaseAddress(picture, [])
        defer { CVPixelBufferUnlockBaseAddress(picture, []) }
        let ctx = CGContext(data: CVPixelBufferGetBaseAddress(picture), width: edge, height: edge, bitsPerComponent: 8,
                            bytesPerRow: CVPixelBufferGetBytesPerRow(picture), space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        let step = CGFloat(edge) / CGFloat(n)
        ctx.setFillColor(gray: dark ? 0.12 : 0.88, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: edge, height: edge))
        for (i, number) in cells.enumerated() {
            let box = CGRect(x: CGFloat(i % n) * step, y: CGFloat(n - 1 - i / n) * step, width: step, height: step)
            let color = dark ? CGColor(red: 0.08, green: 0.26, blue: 0.38, alpha: 1) : CGColor(gray: 1, alpha: 1)
            ctx.setFillColor(color)
            ctx.fill(box.insetBy(dx: step * 0.05, dy: step * 0.05))
            if number == 0 { continue }
            let text = String(number)
            let font = CTFontCreateWithName(typeface as CFString, step * min(0.5, 1.06 / CGFloat(text.count)), nil)
            let attrs = [NSAttributedString.Key(kCTFontAttributeName as String): font,
                         NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: dark ? 0.96 : 0.12, alpha: 1)] as [NSAttributedString.Key: Any]
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attrs))
            let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
            ctx.textPosition = CGPoint(x: box.midX - bounds.midX, y: box.midY - bounds.midY)
            CTLineDraw(line, ctx)
        }
    }

    func advance(_ arrow: String) {
        let original = cells
        for lane in 0..<n {
            var indices = (0..<n).map { arrow == "left" || arrow == "right" ? lane * n + $0 : $0 * n + lane }
            if arrow == "right" || arrow == "down" { indices.reverse() }
            var next = 0
            var canCombine = false
            for source in indices where original[source] != 0 {
                let number = original[source]
                if canCombine && cells[indices[next - 1]] == number {
                    cells[indices[next - 1]] = number * 2
                    merged += 1
                    canCombine = false
                } else {
                    cells[indices[next]] = number
                    next += 1
                    canCombine = true
                }
            }
            for index in indices.dropFirst(next) { cells[index] = 0 }
        }
        precondition(original != cells && cells.reduce(0, +) == original.reduce(0, +))
        valid += 1
        let free = cells.indices.filter { cells[$0] == 0 }
        random = random &* 6364136223846793005 &+ 1442695040888963407
        let index = free[Int((random >> 32) % UInt64(free.count))]
        cells[index] = disrupt ? 16 : random % 10 == 0 ? 4 : 2
        render()
    }
}

final class SimulatedFeed: @unchecked Sendable {
    let lock = NSCondition()
    let pictures: [CVPixelBuffer]
    let matrix: MatrixFixture?
    let tree: Record
    let raw: Bool
    let crop: CGRect
    let burst: Bool
    let sequence: Bool
    let interval: DispatchTimeInterval
    let track: Bool
    let size: CGSize
    var slot: FrameSlot
    var index = 0
    var sent = 0
    var reads = 0
    var bytes = 0
    var events = [Record]()
    var timer: DispatchSourceTimer?
    var started: UInt64 = 0

    init(_ request: Record) {
        let labels = request["buttons"] as! [String]
        tree = ["id": "window", "role": "AXWindow", "children": labels.enumerated().map { i, name -> Record in
            ["id": "button-\(i)", "role": "AXButton", "title": name, "actions": ["AXPress"], "enabled": true]
        }]
        matrix = (request["matrix"] as? Record).map(MatrixFixture.init)
        if let matrix { pictures = [matrix.picture] }
        else { pictures = (request["pictures"] as! [String]).map(buffer) }
        raw = request["raw"] as! Bool
        burst = request["burst"] as! Bool
        sequence = request["sequence"] as! Bool
        track = request["fps"] as? Int != nil
        interval = .nanoseconds(1_000_000_000 / (request["fps"] as? Int ?? 30))
        let frame = CGRect(x: 0, y: 0, width: CVPixelBufferGetWidth(pictures[0]), height: CVPixelBufferGetHeight(pictures[0]))
        size = frame.size
        crop = liveCrop(request["region"], frame: frame)!
        slot = FrameSlot(crop: crop, compareFrames: true)
    }

    func validate() {
        var test = FrameSlot(crop: crop, compareFrames: true)
        let stamp = mach_absolute_time()
        test.accept(pictures[0], at: stamp)
        precondition(test.version == 1)
        test.accept(pictures[1], at: stamp - 1)
        test.accept(pictures[1], at: UInt64.max)
        precondition(test.received == 1 && test.version == 1)
        test.accept(pictures[1], at: mach_absolute_time())
        precondition(test.received == 2 && test.version == 1)
        test.accept(pictures[2], at: mach_absolute_time())
        precondition(test.version == 2 && test.ageForInput(requiring: 1) == nil)
        let tooLate = mach_absolute_time()
        precondition(test.ageForInput(requiring: 2) != nil)
        test.accept(pictures[0], at: tooLate)
        precondition(test.version == 2)
        test.invalidate()
        test.accept(pictures[2], at: stamp)
        precondition(test.version == 0 && test.ageForInput(requiring: nil) == nil)
        usleep(100)
        test.accept(pictures[0], at: mach_absolute_time())
        precondition(test.version == 3)
        let s = mediaSample(pictures[1], at: mach_absolute_time())
        test.receive(s, complete: false, ticks: mach_absolute_time(), size: size)
        precondition(test.version == 0)
        test.receive(s, complete: true, ticks: mach_absolute_time(), size: .zero)
        precondition(test.version == 0)
        test.receive(s, complete: true, ticks: nil, size: size)
        precondition(test.version == 0)
        usleep(100)
        test.receive(s, complete: true, ticks: mach_absolute_time(), size: size)
        precondition(test.version == 4)
        CMSampleBufferInvalidate(s)
        test.receive(s, complete: true, ticks: mach_absolute_time(), size: size)
        precondition(test.version == 0 && test.ageForInput(requiring: 4) == nil)
        let inset = CGRect(x: 44, y: 28, width: 800, height: 400)
        let line = CueReader.imageBox(CGRect(x: 0.25, y: 0.5, width: 0.5, height: 0.25), in: inset)
        precondition(line == CGRect(x: 244, y: 128, width: 400, height: 100))
        let range = LiveReading.meter([30, 71], "%")
        precondition(range.choice([("30%", 1)]) == 1 && range.choice([("71%", 1)]) == 2)
        precondition(range.choice([("29.9 %", 1)]) == 0 && range.choice([("30%", 0.7)]) == -1)
        precondition(range.choice([("60%", 1), ("10%", 1)]) == -1 && range.choice([("60", 1)]) == -1)
        let bounds = LiveReading(labels: nil, meter: ["unit": "%", "cuts": [-3.5, 42.0], "equalBelow": [true, true]])!
        precondition(bounds.choice([("-3.5%", 1)]) == 0 && bounds.choice([("-3.499999%", 1)]) == 1)
        precondition(bounds.choice([("42%", 1)]) == 1 && bounds.choice([("42.000001%", 1)]) == 2)
        precondition(LiveReading(labels: nil, meter: ["cuts": [1.0, 2.0], "equalBelow": [true]]) == nil)
        let buttons = LiveReading.labels(["One", "Two"])
        precondition(buttons.choice([("One", 1), ("Two", 1)]) == -1 && buttons.choice([("One", 0.6)]) == -1)
        precondition(liveCrop(["x": 0.9, "y": 0.0, "width": 0.11, "height": 0.5], frame: crop) == nil)
    }

    func start() {
        let source = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "virtual.frames"))
        timer = source
        source.setEventHandler { [weak self] in
            guard let self else { return }
            self.lock.withLock {
                let picture: Int
                if self.track {
                    let cycle = 2 * (self.pictures.count - 1)
                    self.index = (self.index + 1) % cycle
                    picture = min(self.index, cycle - self.index)
                } else {
                    if self.burst && self.index < self.pictures.count - 1 { self.index += 1 }
                    picture = self.pictures.count == 2 && !self.sequence && !self.burst ? self.slot.received % 2 : self.index
                }
                let previous = self.slot.version
                self.present(picture)
                if previous != self.slot.version { self.lock.broadcast() }
            }
        }
        started = mach_absolute_time()
        present(0)
        source.schedule(deadline: .now() + interval, repeating: interval, leeway: .milliseconds(1))
        source.resume()
    }

    func present(_ index: Int) {
        let tick = mach_absolute_time()
        slot.receive(mediaSample(matrix?.picture ?? pictures[index], at: tick), complete: true, ticks: tick, size: size)
    }

    func sample(_ request: Record) -> Record {
        precondition((request["region"] as? [String: Double]) != nil)
        let (version, image) = lock.withLock {
            if timer == nil { start() }
            let until = Date(timeIntervalSinceNow: 0.06)
            while request["wait"] as? Bool == true, request["previous"] as? String == "t-\(slot.version)" {
                if !lock.wait(until: until) { break }
            }
            return (slot.version, slot.latest!.1)
        }
        let token = "t-\(version)"
        if request["previous"] as? String == token { return ["unchanged": true, "received": lock.withLock { slot.received }] }
        reads += 1
        var result: Record = ["tree": tree, "ticket": token, "revision": version, "received": lock.withLock { slot.received }]
        if let rule = LiveReading(labels: request["cues"] as? [String], meter: request["meter"] as? Record, row: request["row"] as? Record) {
            guard let cue = CueReader(image, crop: crop, rule: rule).run(cancelled: { false }) else {
                return ["readingFailed": "Recognition failed or timed out"]
            }
            result["cue"] = cue
        }
        if request["pixels"] as? Bool == true {
            precondition(request["compact"] as? Bool == true)
            var cg: CGImage?
            precondition(VTCreateCGImageFromCVPixelBuffer(image, options: nil, imageOut: &cg) == noErr)
            let encoded = livePixels(cg!, crop: crop, raw: raw, detail: request["detail"] as? String)!
            if let matrix, (request["detail"] as? String)?.hasPrefix("grid:") == true, encoded != Data([255]) {
                let values = encoded.map { $0 == 0 ? 0 : 1 << Int($0) }
                precondition(values == matrix.cells, "Grid misread")
            }
            bytes += encoded.count
            result["data"] = encoded.base64EncodedString()
        }
        return lock.withLock { version == slot.version ? result : ["retry": true] }
    }

    func input(_ request: Record) -> Record? {
        lock.withLock {
            let action = request["action"] as! Record
            let version = slot.version
            guard action["liveTicket"] as? String == "t-\(version)", sent != version else { return nil }
            if request["op"] as? String == "prepare" { return ["required": false] }
            let label: String
            if action["kind"] as? String == "press" {
                label = action["key"] as! String
                precondition(["up", "down", "left", "right"].contains(label))
            } else {
                precondition(action["action"] as? String == "AXPress")
                let nodes = tree["children"] as! [Record]
                let item = nodes.first { $0["id"] as? String == action["ref"] as? String }!
                label = item["title"] as! String
                precondition((action["expect"] as? Record)?["name"] as? String == label)
            }
            let ms = slot.ageForInput(requiring: version)!
            sent = version
            events.append(["choice": label, "ms": ms, "index": index, "revision": version])
            if let matrix {
                matrix.advance(label)
                events[events.count - 1]["peak"] = matrix.cells.max()
                present(0)
            } else if sequence && index < pictures.count - 1 {
                index += 1
                present(index)
            }
            return ["tree": tree, "dispatchMs": ms, "backgroundPreserved": true]
        }
    }

    func end() -> Record {
        timer?.cancel()
        return lock.withLock {
            timer = nil
            var result: Record = ["events": events, "samples": reads, "received": slot.received, "bytes": bytes]
            if let matrix {
                result["valid"] = matrix.valid
                result["merges"] = matrix.merged
                result["largest"] = matrix.cells.max()
            }
            return result
        }
    }
}

var feed: SimulatedFeed?
var summary: Record = [:]
func handle(_ cmd: Record) -> Record? {
    switch cmd["op"] as! String {
    case "stage":
        feed = SimulatedFeed(cmd)
        if cmd["validate"] as? Bool == true { feed?.validate() }
        return [:]
    case "launch", "launch-live":
        if let staged = ProcessInfo.processInfo.environment["SIMULATED_SCENE"] {
            feed = SimulatedFeed(try! JSONSerialization.jsonObject(with: Data(staged.utf8)) as! Record)
        }
        return ["pid": -42, "liveOnly": cmd["op"] as? String == "launch-live"]
    case "observe": return ["tree": feed!.tree]
    case "warm-reading":
        let korean = cmd["korean"] as! Bool
        guard CueReader.warm(korean: korean, cancelled: { false }) else {
            return ["readingFailed": korean ? "Korean OCR startup failed" : "English OCR startup failed"]
        }
        return ["ready": true]
    case "live-frame":
        if (cmd["cues"] != nil || cmd["meter"] != nil || cmd["row"] != nil) && cmd["previous"] != nil { return ["missed": true] }
        return feed!.sample(cmd)
    case "prepare", "act": return feed!.input(cmd)
    case "end-feed":
        summary = feed!.end()
        return [:]
    case "metrics": return summary
    case "release": return ["released": true]
    default: fatalError("Unexpected simulated operation")
    }
}

func fixedGrid(_ current: Int, _ step: Int) -> String {
    let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 480, pixelsHigh: 360, bitsPerSample: 8,
                                 samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                 bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
    NSColor.lightGray.setFill()
    NSRect(x: 0, y: 0, width: 480, height: 360).fill()
    for i in 0..<24 {
        let box = NSRect(x: i % 4 * 120, y: i / 4 * 60, width: 120, height: 60).insetBy(dx: 4, dy: 4)
        NSColor.white.setFill()
        NSBezierPath(roundedRect: box, xRadius: 6, yRadius: 6).fill()
        let title = i + 1 == current ? "\(i + 1) Next \(step)" : "\(i + 1) Skip"
        (title as NSString).draw(at: CGPoint(x: box.minX + 10, y: box.midY - 8),
                                 withAttributes: [.foregroundColor: NSColor.black, .font: NSFont.systemFont(ofSize: 15)])
    }
    NSGraphicsContext.restoreGraphicsState()
    return image.representation(using: .png, properties: [:])!.base64EncodedString()
}

if CommandLine.arguments.dropFirst().first == "--native-grid" {
    let labels = (1...24).map(String.init)
    let rule = LiveReading.numbered(labels, ["Next", "Skip"])
    let test = LiveReading.numbered(["1", "11"], ["Open", "Wait"])
    let bounds = CGRect(x: 0, y: 0, width: 480, height: 360)
    let pair = [CGRect(x: 0, y: 0, width: 240, height: 360), CGRect(x: 240, y: 0, width: 240, height: 360)]
    func statuses(_ words: [String]) -> [Int]? {
        let rows = words.enumerated().map { i, name in (name, Float(0.5), CGRect(x: 0.1 + Double(i) * 0.5, y: 0.1, width: 0.2, height: 0.1)) }
        return test.numberedStatuses(rows, boxes: pair, crop: bounds)
    }
    precondition(statuses(["1 Open", "11 Wait"]) == [0, 1])
    for invalid in [["1 Open", "11 Open"], ["1 Wait", "11 Wait"], ["1 Wait"], ["11 Wait", "1 Open"],
                    ["1 Open", "11 Wait", "2 Open"], ["1 Opened", "11 Wait"], ["1Open", "11Unknown"]] {
        precondition(statuses(invalid) == nil)
    }
    let boxes = labels.indices.map { i in
        CGRect(x: (i % 4) * 120, y: (5 - i / 4) * 60, width: 120, height: 60)
    }
    let first = buffer(fixedGrid(1, 1))
    let second = buffer(fixedGrid(2, 2))
    let baseline = RegionMarks(first, crop: bounds, boxes: boxes)!
    let changed = RegionMarks(second, crop: bounds, boxes: boxes)!
    precondition(changed.region(since: baseline) == boxes[0].union(boxes[1]))
    precondition(baseline.region(since: baseline) == nil)
    precondition(RegionMarks(first, crop: bounds, boxes: [boxes[0], boxes[0]]) == nil)
    precondition(RegionMarks(first, crop: bounds, boxes: [bounds.offsetBy(dx: 1, dy: 0)]) == nil)
    precondition(RegionMarks(second, crop: bounds, boxes: boxes.reversed())!.region(since: baseline) == nil)
    let inset = boxes.map { $0.insetBy(dx: 1, dy: 1) }
    let original = RegionMarks(first, crop: bounds, boxes: inset)!
    precondition(CVPixelBufferLockBaseAddress(second, []) == kCVReturnSuccess)
    CVPixelBufferGetBaseAddress(second)!.assumingMemoryBound(to: UInt8.self).pointee ^= 1
    CVPixelBufferUnlockBaseAddress(second, [])
    precondition(RegionMarks(second, crop: bounds, boxes: inset)!.region(since: original) == nil)
    var hits = 0, wrong = 0
    var previous: NumberedReading?
    var times: [Double] = []
    for i in 0..<8 {
        for n in 1...24 {
            autoreleasepool {
                let frame = buffer(fixedGrid(n, i))
                let start = ProcessInfo.processInfo.systemUptime
                let reader = CueReader(frame, crop: bounds, rule: rule, boxes: boxes)
                if i % 2 == 1 { reader.previous = previous }
                let answer = reader.run(cancelled: { false })
                previous = reader.reading
                times.append((ProcessInfo.processInfo.systemUptime - start) * 1000)
                if answer == n - 1 { hits += 1 }
                else {
                    if (answer ?? -1) >= 0 { wrong += 1 }
                    print("expected \(n) counter \(i), got \((answer ?? -1) + 1)")
                }
            }
        }
    }
    print("correct \(hits)/\(times.count), wrong \(wrong), median read \(Int(times.sorted()[times.count/2])) ms")
    exit(hits == times.count ? 0 : 1)
}

if CommandLine.arguments.dropFirst().first == "--fixed-grid" {
    for (step, id) in CommandLine.arguments.dropFirst(2).enumerated() { print(fixedGrid(Int(id)!, step)) }
    exit(0)
}

while let line = readLine() {
    autoreleasepool {
        let request = try! JSONSerialization.jsonObject(with: Data(line.utf8)) as! Record
        if request["op"] as? String == "cancel" { return }
        var output: Record = ["version": 1, "id": request["id"]!]
        if let value = handle(request) {
            if let failure = value["readingFailed"] as? String {
                output["error"] = ["code": "OCR_FAILED", "message": failure]
                output["ok"] = false
            } else if value["missed"] as? Bool == true {
                output["error"] = ["code": "NO_CUE", "message": "end of simulated cue"]
                output["ok"] = false
            } else {
                output["result"] = value
                output["ok"] = true
            }
        } else {
            output["error"] = ["code": "LIVE_CHANGED", "message": "retired picture"]
            output["ok"] = false
        }
        let data = try! JSONSerialization.data(withJSONObject: output)
        FileHandle.standardOutput.write(data + Data([10]))
    }
}
