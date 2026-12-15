import AppKit
import CoreImage
import ScreenCaptureKit

final class SharedWindow: NSObject, SCContentSharingPickerObserver, SCStreamOutput, SCStreamDelegate {
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var stream: SCStream?
    private let parent = getppid()
    private var choosing = true

    func choose() {
        let picker = SCContentSharingPicker.shared
        var config = SCContentSharingPickerConfiguration()
        config.allowedPickerModes = [.singleWindow]
        config.allowsChangingSelectedContent = false
        picker.defaultConfiguration = config
        picker.add(self)
        picker.isActive = true
        picker.present(using: .window)
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [self] _ in
            if getppid() != parent || parent <= 1 { exit(0) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [self] in
            if choosing { exit(0) }
        }
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) { exit(0) }
    func contentSharingPickerStartDidFailWithError(_ error: Error) { exit(1) }
    func stream(_ stream: SCStream, didStopWithError error: Error) { exit(0) }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        DispatchQueue.main.async { [self] in
            guard choosing else { return }
            choosing = false
            let cfg = SCStreamConfiguration()
            let size = filter.contentRect.size
            guard size.width > 0, size.height > 0 else { exit(1) }
            let scale = min(960 / size.width, 720 / size.height, CGFloat(filter.pointPixelScale))
            cfg.width = max(2, Int(size.width * scale))
            cfg.height = max(2, Int(size.height * scale))
            cfg.queueDepth = 3
            cfg.capturesAudio = false
            if #available(macOS 15.0, *) { cfg.captureMicrophone = false }
            cfg.showsCursor = false
            cfg.ignoreShadowsSingleWindow = true
            cfg.pixelFormat = kCVPixelFormatType_32BGRA
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 4)
            let input = SCStream(filter: filter, configuration: cfg, delegate: self)
            self.stream = input
            do {
                try input.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "ondra.lab.window"))
                input.startCapture { error in if error != nil { exit(1) } }
            } catch { exit(1) }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first
        let status = info?[.status] as? Int
        if status == SCFrameStatus.idle.rawValue { return }
        guard status == SCFrameStatus.complete.rawValue, sample.isValid, let frame = sample.imageBuffer else {
            send(nil)
            return
        }
        send(CIImage(cvPixelBuffer: frame))
    }

    func send(_ image: CIImage?) {
        let data = image.flatMap { context.jpegRepresentation(of: $0, colorSpace: CGColorSpaceCreateDeviceRGB()) } ?? Data()
        var count = UInt32(data.count).bigEndian
        do {
            try withUnsafeBytes(of: &count) { try FileHandle.standardOutput.write(contentsOf: $0) }
            if !data.isEmpty { try FileHandle.standardOutput.write(contentsOf: data) }
        } catch { exit(0) }
    }
}

let window = SharedWindow()
if CommandLine.arguments.contains("--self-test") {
    window.send(CIImage(color: .red).cropped(to: CGRect(x: 0, y: 0, width: 160, height: 90)))
    window.send(nil)
    exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
DispatchQueue.main.async { window.choose() }
app.run()
