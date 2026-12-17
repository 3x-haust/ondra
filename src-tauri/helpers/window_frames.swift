import CoreMedia
import CoreVideo
import Foundation

struct FrameSlot {
    let crop: CGRect
    let compareFrames: Bool
    private(set) var latest: (UInt64, CVPixelBuffer)?
    private(set) var received = 0
    private var revision = 0
    private var changedAt: UInt64 = 0
    private var lastTick: UInt64 = 0
    private var cutoff: UInt64 = 0

    init(crop: CGRect, compareFrames: Bool) {
        self.crop = crop
        self.compareFrames = compareFrames
    }

    var version: Int { latest == nil ? 0 : revision }

    mutating func invalidate() {
        latest = nil
        cutoff = mach_absolute_time()
    }

    mutating func receive(_ sample: CMSampleBuffer, complete: Bool, ticks: UInt64?, size: CGSize) {
        guard complete, sample.isValid, CMSampleBufferDataIsReady(sample), let ticks, let buffer = sample.imageBuffer,
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
              CVPixelBufferGetWidth(buffer) == Int(size.width), CVPixelBufferGetHeight(buffer) == Int(size.height) else {
            invalidate()
            return
        }
        accept(buffer, at: ticks)
    }

    mutating func accept(_ buffer: CVPixelBuffer, at ticks: UInt64) {
        guard ticks > max(lastTick, cutoff), ticks <= mach_absolute_time() else { return }
        lastTick = ticks
        received += 1
        if !compareFrames || latest.map({ samePixels($0.1, buffer) }) != true {
            revision += 1
            changedAt = ticks
        }
        latest = (ticks, buffer)
    }

    mutating func ageForInput(requiring expected: Int?) -> Double? {
        guard latest != nil, expected == nil || expected == revision else { return nil }
        let now = mach_absolute_time()
        var unit = mach_timebase_info_data_t()
        mach_timebase_info(&unit)
        guard changedAt > 0, changedAt <= now else { return nil }
        cutoff = now
        return (Double(now - changedAt) * Double(unit.numer) / Double(unit.denom) / 100_000).rounded() / 10
    }

    private func samePixels(_ a: CVPixelBuffer, _ b: CVPixelBuffer) -> Bool {
        guard CVPixelBufferLockBaseAddress(a, .readOnly) == kCVReturnSuccess else { return false }
        defer { CVPixelBufferUnlockBaseAddress(a, .readOnly) }
        guard CVPixelBufferLockBaseAddress(b, .readOnly) == kCVReturnSuccess else { return false }
        defer { CVPixelBufferUnlockBaseAddress(b, .readOnly) }
        guard let left = CVPixelBufferGetBaseAddress(a), let right = CVPixelBufferGetBaseAddress(b) else { return false }
        let l = CVPixelBufferGetBytesPerRow(a), r = CVPixelBufferGetBytesPerRow(b)
        let bytes = Int(crop.width) * 4, offset = Int(crop.minX) * 4
        guard min(l, r) >= bytes + offset, offset >= 0, crop.minY >= 0, crop.maxX <= CGFloat(min(CVPixelBufferGetWidth(a), CVPixelBufferGetWidth(b))),
              crop.maxY <= CGFloat(min(CVPixelBufferGetHeight(a), CVPixelBufferGetHeight(b))) else { return false }
        for y in Int(crop.minY)..<Int(crop.maxY) {
            if memcmp(left + l * y + offset, right + r * y + offset, bytes) != 0 { return false }
        }
        return true
    }
}
