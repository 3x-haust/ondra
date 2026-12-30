import AppKit
import ApplicationServices
import Carbon
import CoreAudio
import CoreGraphics
import Foundation
import ScreenCaptureKit
import CoreMedia
import CoreML
import CoreText
import VideoToolbox
import Vision

func jsonLine(_ obj: [String: Any]) -> String {
    let data = try! JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
    return String(data: data, encoding: .utf8)!
}
let hostAppPID = ProcessInfo.processInfo.environment["ONDRA_COMPUTER_HOST_APP_PID"].flatMap(Int32.init)
var secrets: [String: String] = {
    let env = ProcessInfo.processInfo.environment
    var out: [String: String] = [:]
    for name in (env["ONDRA_SECRET_NAMES"] ?? "").split(separator: ",").map(String.init) {
        if let value = env[name], !value.isEmpty { out[name] = value }
    }
    return out
}()
func secretRegex(_ values: [String]) -> NSRegularExpression?? {
    let sorted = values.sorted { $0.count > $1.count }
    guard !sorted.isEmpty else { return .some(nil) }
    return try? NSRegularExpression(pattern: sorted.map(NSRegularExpression.escapedPattern).joined(separator: "|"))
}
var secretPattern: NSRegularExpression? = { guard let p = secretRegex(Array(secrets.values)) else { exit(1) }; return p }()
let secretMissing = "no saved secret by that name: ask the user with an ask block that has a secret field of that name (they can answer it from Discord or another device); once answered it reaches this session, so fill again"
func redacted(_ text: String) -> String {
    secretPattern?.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "[redacted]") ?? text
}
func privateOutput(_ value: Any, key: String = "") -> Any {
    if let text = value as? String {
        return ["id", "ref", "approval", "role", "subrole", "kind", "via", "code", "mimeType", "data"].contains(key) ? text : redacted(text)
    }
    if let dict = value as? [String: Any] {
        return Dictionary(uniqueKeysWithValues: dict.map { ($0.key, privateOutput($0.value, key: $0.key)) })
    }
    if let list = value as? [Any] { return list.map { privateOutput($0, key: key) } }
    return value
}
let outputLock = NSLock()

func writeLine(_ obj: [String: Any]) {
    let line = Data((jsonLine(obj) + "\n").utf8)
    outputLock.withLock { FileHandle.standardOutput.write(line) }
}

func emit(_ obj: [String: Any]) {
    writeLine(privateOutput(obj) as! [String: Any])
}
func ok(_ id: Any?, _ result: [String: Any]) -> [String: Any] {
    ["version": 1, "id": id ?? NSNull(), "ok": true, "result": result]
}
func fail(_ id: Any?, _ code: String, _ message: String) -> [String: Any] {
    ["version": 1, "id": id ?? NSNull(), "ok": false, "error": ["code": code, "message": message]]
}

func nowMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0 }

let callerLock = NSLock()
var callerClosed = false
var handlingId = ""
var cancelledId = ""
func callerGone() -> Bool {
    callerLock.lock(); defer { callerLock.unlock() }
    return callerClosed || (!handlingId.isEmpty && cancelledId == handlingId)
}

var axDeadline: Double?
var shortened: [AXUIElement] = []
func bounded(_ el: AXUIElement) {
    guard let d = axDeadline else { return }
    let left = (d - nowMs()) / 1000
    guard left < 1.5 else { return }
    AXUIElementSetMessagingTimeout(el, Float(max(0.05, left)))
    shortened.append(el)
}
func pastDeadline() -> Bool { axDeadline.map { nowMs() >= $0 } ?? false }

func mouseLocationGlobal() -> [String: Double] {
    let p = CGEvent(source: nil)?.location ?? .zero
    return ["x": Double(p.x), "y": Double(p.y)]
}

func keyWindowTitle(forPid pid: pid_t) -> String? {
    let app = AXUIElementCreateApplication(pid)
    var win: CFTypeRef?
    for attr in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
        if AXUIElementCopyAttributeValue(app, attr as CFString, &win) == .success, let w = win {
            var title: CFTypeRef?
            if AXUIElementCopyAttributeValue(w as! AXUIElement, kAXTitleAttribute as CFString, &title) == .success {
                return title as? String
            }
            return ""
        }
    }
    return nil
}

func frontWindowId(pid: pid_t) -> Int? {
    guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    return info.first { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }?[kCGWindowNumber as String] as? Int
}

func environment(fast: Bool = false) -> [String: Any] {
    let front = NSWorkspace.shared.frontmostApplication
    let frontPid = front?.processIdentifier ?? -1
    var env: [String: Any] = [
        "frontmostApp": front?.bundleIdentifier ?? front?.localizedName ?? NSNull(),
        "frontmostPid": Int(frontPid),
        "mouse": mouseLocationGlobal(),
    ]
    if frontPid > 0, let wid = frontWindowId(pid: frontPid) { env["frontmostWindowId"] = wid }
    if frontPid > 0, !fast || env["frontmostWindowId"] == nil, let title = keyWindowTitle(forPid: frontPid) {
        env["frontmostKeyWindow"] = title
    }
    return env
}

final class AXMap {
    var buttonFrames: [String: CGRect] = [:]
    private var current: [String: AXUIElement] = [:]
    private var owners: [String: (el: AXUIElement, look: String)] = [:]
    private var byElement: [CFHashCode: [(el: AXUIElement, id: String)]] = [:]
    private(set) var placeMatched = false
    private var kept = 0, lookalikes = 0, made = 0
    func begin() { buttonFrames.removeAll(keepingCapacity: true); current.removeAll(); kept = 0; lookalikes = 0; made = 0 }
    func clear() { begin(); owners.removeAll(); byElement.removeAll(); placeMatched = false }
    func learnPlaceMatching() -> Bool {
        guard !placeMatched, kept == 0, made >= 8, lookalikes * 2 >= made else { return false }
        placeMatched = true
        return true
    }
    static func hashId(_ key: String) -> String {
        var h: UInt32 = 2166136261
        for b in key.utf8 { h = (h ^ UInt32(b)) &* 16777619 }
        return "e" + String(h, radix: 36)
    }
    func id(for el: AXUIElement, key: String, look: String) -> String {
        if owners.count > 40_000 { clear() }
        let h = CFHash(el)
        if let hit = byElement[h]?.first(where: { CFEqual($0.el, el) }), current[hit.id] == nil {
            owners[hit.id] = (el, look)
            current[hit.id] = el
            kept += 1
            return hit.id
        }
        made += 1
        let base = AXMap.hashId(key)
        var id = base, n = 1
        while let owner = owners[id] {
            if current[id] == nil, owner.look == look {
                if placeMatched || !axAlive(owner.el) { break }
                if n == 1 { lookalikes += 1 }
            }
            n += 1; id = "\(base)_\(n)"
        }
        if let old = owners[id] { byElement[CFHash(old.el)]?.removeAll { $0.id == id } }
        owners[id] = (el, look)
        byElement[h, default: []].append((el, id))
        current[id] = el
        return id
    }
    func element(_ id: String) -> AXUIElement? { current[id] }
    func known(_ id: String) -> AXUIElement? { owners[id]?.el }
}

func axAlive(_ el: AXUIElement) -> Bool {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(el, kAXRoleAttribute as CFString, &v) != .invalidUIElement
}

func plain(_ s: String) -> String {
    s.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ").precomposedStringWithCanonicalMapping
}

func lookOf(_ a: Attrs) -> String {
    let name = [a.title, a.desc, a.placeholder, a.role == kAXStaticTextRole ? a.value as? String : nil]
        .compactMap { $0 }.first { !$0.isEmpty } ?? ""
    return a.role + "|" + plain(String(redacted(name).prefix(200)))
}

func liveTexts(_ el: AXUIElement, limit: Int = 24) -> [String] {
    var out: [String] = []
    func add(_ e: AXUIElement, depth: Int) {
        guard out.count < limit else { return }
        let v = axMany(e, [kAXRoleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute, kAXValueAttribute, kAXChildrenAttribute])
        let role = v?[0].value as? String ?? axString(e, kAXRoleAttribute) ?? ""
        for i in [1, 2, 3] { if let t = v?[i].value as? String, !t.isEmpty { out.append(plain(redacted(t))) } }
        if role == kAXStaticTextRole, let t = v?[4].value as? String, !t.isEmpty { out.append(plain(redacted(t))) }
        guard depth < 5 else { return }
        for c in (v?[5].value as? [AXUIElement]) ?? [] { add(c, depth: depth + 1) }
    }
    add(el, depth: 0)
    return out
}

func checkExpected(_ spec: [String: Any], map: AXMap) throws {
    guard let ref = spec["ref"] as? String, let expect = spec["expect"] as? [String: Any], let el = map.element(ref) else { return }
    let role = axString(el, kAXRoleAttribute) ?? ""
    let want = plain(expect["name"] as? String ?? "")
    if let r = expect["role"] as? String, !r.isEmpty, r != role {
        throw ActError.message("REF_CHANGED", "that element is now a \(role.replacingOccurrences(of: "AX", with: "").lowercased()), not what you saw there; observe and use a ref from the screen now")
    }
    guard !want.isEmpty else { return }
    let w = Array(want.unicodeScalars)
    let texts = liveTexts(el)
    guard texts.contains(where: { Array($0.unicodeScalars).starts(with: w) }) else {
        let now = texts.first.map { "“\(String($0.prefix(60)))”" } ?? "no text"
        throw ActError.message("REF_CHANGED", "that element now shows \(now), not “\(String(want.prefix(60)))” as when you saw it (the list moved); observe and use a ref from the screen now")
    }
}

func axString(_ el: AXUIElement, _ attr: String) -> String? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success else { return nil }
    return v as? String
}
func axBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success else { return nil }
    return (v as? NSNumber)?.boolValue
}
func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &v) == .success else { return [] }
    return (v as? [AXUIElement]) ?? []
}
func axElements(_ el: AXUIElement, _ attr: String) -> [AXUIElement]? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success else { return nil }
    return v as? [AXUIElement]
}

func axMany(_ el: AXUIElement, _ attrs: [String]) -> [(value: CFTypeRef?, error: AXError)]? {
    bounded(el)
    var raw: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(el, attrs as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &raw) == .success,
          let vals = raw as? [AnyObject], vals.count == attrs.count else { return nil }
    return vals.map { obj in
        let v = obj as CFTypeRef
        if v is NSNull { return (nil, .noValue) }
        if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError {
            var e = AXError.failure
            _ = AXValueGetValue(v as! AXValue, .axError, &e)
            return (nil, e)
        }
        return (v, .success)
    }
}

func visibleChildren(_ el: AXUIElement, role: String, children: [AXUIElement]) -> (kids: [(Int, AXUIElement)], hidden: Int) {
    let all = Array(children.enumerated())
    guard role == "AXTable" || role == "AXOutline", children.count > 20,
          let rows = axElements(el, kAXRowsAttribute), !rows.isEmpty,
          let visible = axElements(el, kAXVisibleRowsAttribute), !visible.isEmpty else { return (all, 0) }
    func among(_ list: [AXUIElement]) -> [CFHashCode: [AXUIElement]] { Dictionary(grouping: list, by: { CFHash($0) }) }
    let rowsBy = among(rows), visibleBy = among(visible)
    func has(_ by: [CFHashCode: [AXUIElement]], _ x: AXUIElement) -> Bool { by[CFHash(x)]?.contains { CFEqual($0, x) } ?? false }
    var kids: [(Int, AXUIElement)] = [], hidden = 0
    for (i, c) in all {
        if has(rowsBy, c), !has(visibleBy, c) { hidden += 1; continue }
        kids.append((i, c))
    }
    return (kids, hidden)
}

func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success else { return [] }
    return (names as? [String]) ?? []
}
func axSettable(_ el: AXUIElement, _ attr: String) -> Bool {
    var settable: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(el, attr as CFString, &settable) == .success && settable.boolValue
}
func axFrame(_ el: AXUIElement) -> CGRect? {
    if let attrs = axMany(el, [kAXPositionAttribute, kAXSizeAttribute]), let frame = frameFrom(attrs[0].value, attrs[1].value) {
        return frame
    }
    var p: CFTypeRef?, z: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &p) == .success,
          AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &z) == .success else { return nil }
    return frameFrom(p, z)
}
func frameFrom(_ p: CFTypeRef?, _ z: CFTypeRef?) -> CGRect? {
    guard let p = p, let z = z, CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(z) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero, size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(z as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: point, size: size)
}
func isSecure(role: String, subrole: String?) -> Bool {
    role == "AXSecureTextField" || subrole == "AXSecureTextField"
}

let kBatch: [String] = [
    kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
    kAXPlaceholderValueAttribute, kAXValueAttribute, kAXEnabledAttribute, kAXFocusedAttribute,
    kAXIdentifierAttribute, kAXChildrenAttribute, kAXPositionAttribute, kAXSizeAttribute,
    kAXSelectedTextAttribute, kAXHelpAttribute,
]
let kTextRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSlider", "AXIncrementor"]
let kClipRoles: Set<String> = ["AXScrollArea", "AXTable", "AXOutline", "AXList", "AXBrowser"]

struct Attrs {
    var role = "AXUnknown", subrole: String?, title: String?, desc: String?, placeholder: String?
    var value: CFTypeRef?, enabled: Bool?, focused: Bool?, ident: String?
    var children: [AXUIElement] = [], frame: CGRect?, selection: String?
    var help: String?
}

func readAttrs(_ el: AXUIElement) -> Attrs {
    bounded(el)
    var out = Attrs()
    let secure = elementIsSecure(el) || wasSecureField(el)
    let batch = secure ? kBatch.map { [kAXValueAttribute, kAXSelectedTextAttribute].contains($0) ? kAXRoleAttribute : $0 } : kBatch
    var raw: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(el, batch as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &raw) == .success,
          let vals = raw as? [AnyObject], vals.count == kBatch.count else {
        out.role = axString(el, kAXRoleAttribute) ?? "AXUnknown"
        out.subrole = axString(el, kAXSubroleAttribute); out.title = axString(el, kAXTitleAttribute)
        out.desc = axString(el, kAXDescriptionAttribute); out.placeholder = axString(el, kAXPlaceholderValueAttribute)
        var v: CFTypeRef?
        if !secure, AXUIElementCopyAttributeValue(el, kAXValueAttribute as CFString, &v) == .success { out.value = v }
        out.enabled = axBool(el, kAXEnabledAttribute); out.focused = axBool(el, kAXFocusedAttribute)
        out.ident = axString(el, kAXIdentifierAttribute); out.children = axChildren(el); out.frame = axFrame(el)
        out.help = axString(el, kAXHelpAttribute)
        return out
    }
    func get(_ i: Int) -> CFTypeRef? {
        let v = vals[i] as CFTypeRef
        if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { return nil }
        if v is NSNull { return nil }
        return v
    }
    out.role = (get(0) as? String) ?? "AXUnknown"
    out.subrole = get(1) as? String; out.title = get(2) as? String; out.desc = get(3) as? String
    out.placeholder = get(4) as? String; out.value = secure ? nil : get(5)
    out.enabled = (get(6) as? NSNumber)?.boolValue; out.focused = (get(7) as? NSNumber)?.boolValue
    out.ident = get(8) as? String; out.children = (get(9) as? [AXUIElement]) ?? []
    out.frame = frameFrom(get(10), get(11))
    out.selection = secure ? nil : get(12) as? String
    out.help = get(13) as? String
    return out
}

func elementNode(_ el: AXUIElement, key parentKey: String, map: AXMap, depth: Int, maxDepth: Int,
                 clip: CGRect, count: inout Int, limit: Int, pre: Attrs? = nil) -> [String: Any]? {
    if count >= limit { return nil }
    count += 1
    let a = pre ?? readAttrs(el)
    let late = pastDeadline()
    let id = map.id(for: el, key: "\(parentKey)/\(a.role)#\(a.ident ?? "")", look: lookOf(a))
    if a.role == kAXButtonRole || a.role == kAXRadioButtonRole { map.buttonFrames[id] = a.frame }
    var node: [String: Any] = ["id": id, "role": a.role]
    let secure = isSecure(role: a.role, subrole: a.subrole) || wasSecureField(el)
    if [a.title, a.desc, a.placeholder].compactMap({ $0 }).contains(where: { redacted($0) != $0 }) { capturesRestricted = true }
    if a.role == "AXWindow", axBool(el, kAXModalAttribute) == true { node["modal"] = true }
    if let sub = a.subrole, !sub.isEmpty { node["subrole"] = sub }
    if let t = a.title, !t.isEmpty { node["title"] = redacted(t) }
    if let d = a.desc, !d.isEmpty { node["desc"] = redacted(d) }
    if let ph = a.placeholder, !ph.isEmpty { node["placeholder"] = redacted(ph) }
    if secure {
        node["secure"] = true
    } else if let v = a.value {
        if let raw = v as? String {
            if redacted(raw) != raw { capturesRestricted = true }
            let s = redacted(raw)
            if !s.isEmpty { node["value"] = s.count > 6000 ? String(s.prefix(6000)) : s }
        }
        else if let n = v as? NSNumber { node["value"] = n.stringValue }
    }
    if !secure, let raw = a.selection, !raw.isEmpty {
        let sel = redacted(raw)
        node["selection"] = sel.count > 200 ? String(sel.prefix(200)) + "…" : sel
    }
    if let h = a.help.map({ plain(redacted($0)) }), !h.isEmpty, ![a.title, a.desc].contains(where: { $0.map(plain) == h }) {
        node["help"] = h.count > 200 ? String(h.prefix(200)) + "…" : h
    }
    if a.enabled == false { node["enabled"] = false }
    if a.focused == true { node["focused"] = true }
    let actions = axActions(el).filter { $0 != kAXShowMenuAction }
    if !actions.isEmpty { node["actions"] = actions }
    if !secure, a.value != nil || kTextRoles.contains(a.role), axSettable(el, kAXValueAttribute) { node["settable"] = true }
    var childClip = clip
    if kClipRoles.contains(a.role), let f = a.frame, f.width > 0, f.height > 0 { childClip = clip.intersection(f) }
    if depth < maxDepth && !secure && !late {
        var kids: [[String: Any]] = []
        let (pick, hidden) = visibleChildren(el, role: a.role, children: a.children)
        var offscreen = hidden
        for (i, child) in pick {
            if count >= limit || pastDeadline() { node["truncated"] = true; break }
            let ca = readAttrs(child)
            if let f = ca.frame, f.width > 0, f.height > 0, !f.intersects(childClip) { offscreen += 1; continue }
            if let c = elementNode(child, key: "\(id)[\(i)]", map: map, depth: depth + 1, maxDepth: maxDepth,
                                   clip: childClip, count: &count, limit: limit, pre: ca) {
                kids.append(c)
            }
        }
        if !kids.isEmpty { node["children"] = kids }
        if offscreen > 0 { node["offscreen"] = offscreen }
    } else if !a.children.isEmpty {
        node["truncated"] = true
    }
    return node
}

func keyWindowElement(forPid pid: pid_t) -> AXUIElement? {
    if let target = selectedTarget, target.pid == pid {
        return targetIsLive(target) ? target.window : nil
    }
    return appKeyWindow(pid)
}

func appKeyWindow(_ pid: pid_t) -> AXUIElement? {
    let app = AXUIElementCreateApplication(pid)
    var win: CFTypeRef?
    for attr in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
        if AXUIElementCopyAttributeValue(app, attr as CFString, &win) == .success, let w = win {
            return (w as! AXUIElement)
        }
    }
    var wins: CFTypeRef?
    if AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &wins) == .success,
       let list = wins as? [AXUIElement], let first = list.first {
        return first
    }
    return nil
}

var webAXAsked = Set<pid_t>()
func askForWebAccessibility(_ pid: pid_t) {
    guard !webAXAsked.contains(pid) else { return }
    webAXAsked.insert(pid)
    guard let url = NSRunningApplication(processIdentifier: pid)?.bundleURL, hasRendererHelper(url) else { return }
    let app = AXUIElementCreateApplication(pid)
    let electron = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success
    if !electron { _ = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue) }
    usleep(200_000)
}

let readBudgetMs = 6000.0

func observeTree(pid: pid_t, map: AXMap, inspecting: AXUIElement? = nil) -> [String: Any]? {
    let outer = axDeadline
    axDeadline = nowMs() + readBudgetMs
    defer {
        axDeadline = outer
        for el in shortened { AXUIElementSetMessagingTimeout(el, 0) }
        shortened.removeAll()
    }
    askForWebAccessibility(pid)
    guard let window = keyWindowElement(forPid: pid) else { return nil }
    if let inspecting, !CFEqual(inspecting, window) { return nil }
    func build() -> [String: Any]? {
        map.begin()
        var count = 0
        let a = readAttrs(window)
        let clip = a.frame ?? CGRect(x: -1e6, y: -1e6, width: 2e6, height: 2e6)
        let root = selectedTarget?.pid == pid ? selectedTarget!.root : window
        let tree = elementNode(root, key: "w", map: map, depth: 0, maxDepth: 60, clip: clip, count: &count, limit: 4000, pre: CFEqual(root, window) ? a : nil)
        if securityProcess(pid) { capturesRestricted = true }
        else {
            let sensitivity = windowSensitivity(pid: pid, window: window)
            if sensitivity == .secure { capturesRestricted = true }
            if inspecting != nil && (sensitivity == .unknown || pastDeadline() || callerGone()) { return nil }
        }
        return tree
    }
    var tree = build()
    if map.learnPlaceMatching() { tree = build() }
    while emptyPaneWaits[pid, default: 0] < 8, !callerGone(), !pastDeadline(), tree.map({ hasEmptyPane($0, map) }) == true {
        emptyPaneWaits[pid, default: 0] += 1
        if emptyPaneWaits[pid] == 2 {
            _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        }
        usleep(150_000)
        tree = build()
    }
    return tree
}

var emptyPaneWaits: [pid_t: Int] = [:]

func hasEmptyPane(_ node: [String: Any], _ map: AXMap) -> Bool {
    let role = node["role"] as? String ?? ""
    let kids = node["children"] as? [[String: Any]] ?? []
    if kids.isEmpty, ["AXGroup", "AXScrollArea", "AXWebArea"].contains(role), node["offscreen"] == nil,
       let id = node["id"] as? String, let el = map.element(id), let f = axFrame(el), f.width >= 200, f.height >= 150 { return true }
    return kids.contains { hasEmptyPane($0, map) }
}

struct PixelTiles {
    private static let side = 24
    let width: Int
    let height: Int
    let marks: [Int]

    init?(_ image: CGImage) {
        let w = image.width, h = image.height
        guard w > 0, h > 0, w <= 12_000_000 / h,
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                      space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let base = context.data else { return nil }
        context.setBlendMode(.copy)
        context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        width = w
        height = h
        var hashes = [Int]()
        let side = Self.side
        for y in stride(from: 0, to: h, by: side) {
            for x in stride(from: 0, to: w, by: side) {
                var hash = Hasher()
                let span = min(w - x, side) * 4
                for row in y..<min(h, y + side) {
                    hash.combine(bytes: UnsafeRawBufferPointer(start: base + (row * w + x) * 4, count: span))
                }
                hashes.append(hash.finalize())
            }
        }
        withExtendedLifetime(context) {}
        marks = hashes
    }

    func unchanged(_ image: CGImage, at point: CGPoint) -> Bool {
        guard image.width == width, image.height == height,
              point.x >= 0, point.y >= 0, point.x < CGFloat(width), point.y < CGFloat(height) else { return false }
        let side = Self.side
        let columns = (width + side - 1) / side
        let x = Int(point.x) / side, y = Int(point.y) / side
        let left = max(0, x - 1), top = max(0, y - 1)
        let rect = CGRect(x: left * side, y: top * side,
                          width: min(width, (x + 2) * side) - left * side,
                          height: min(height, (y + 2) * side) - top * side)
        guard let area = image.cropping(to: rect), let local = PixelTiles(area) else { return false }
        let count = (local.width + side - 1) / side
        for i in local.marks.indices {
            if marks[(top + i / count) * columns + left + i % count] != local.marks[i] { return false }
        }
        return true
    }
}

struct WindowImage {
    let data: Data
    var fields: [String: Any]
    let target: SCWindow
    let tiles: PixelTiles?
}

struct LookFrame {
    let window: AXUIElement
    let frame: CGRect
    let target: SCWindow
    let tiles: PixelTiles
    var windowID: CGWindowID { target.windowID }
    var width: Int { tiles.width }
    var height: Int { tiles.height }
}
var lastLook: [pid_t: LookFrame] = [:]

func nearlySame(_ a: CGRect, _ b: CGRect, _ tol: CGFloat = 1.5) -> Bool {
    abs(a.minX - b.minX) <= tol && abs(a.minY - b.minY) <= tol && abs(a.width - b.width) <= tol && abs(a.height - b.height) <= tol
}

func windowPNG(_ cg: CGImage, _ target: SCWindow, _ f: CGRect, verify: Bool = true) -> WindowImage? {
    let rep = NSBitmapImageRep(cgImage: cg)
    guard let png = rep.representation(using: .png, properties: [:]) else { return nil }
    return WindowImage(data: png, fields: ["width": cg.width, "height": cg.height, "windowTitle": target.title ?? "",
                  "windowID": Int(target.windowID), "matchedTree": true, "staged": !nearlySame(target.frame, f, 4),
                  "frame": ["x": Double(f.minX), "y": Double(f.minY), "width": Double(f.width), "height": Double(f.height)]],
                       target: target, tiles: verify ? PixelTiles(cg) : nil)
}

func liveCrop(_ raw: Any?, frame: CGRect) -> CGRect? {
    let w = CGFloat(Int(frame.width)), h = CGFloat(Int(frame.height))
    let bounds = CGRect(x: 0, y: 0, width: w, height: h)
    guard let raw else { return bounds }
    guard let values = raw as? [String: Double], values.count == 4,
          let x = values["x"], let y = values["y"], let width = values["width"], let height = values["height"],
          x >= 0, y >= 0, width > 0, height > 0, x + width <= 1, y + height <= 1 else { return nil }
    let region = CGRect(x: x * w, y: y * h, width: width * w, height: height * h).integral.intersection(bounds)
    return region.isEmpty ? nil : region
}

struct GridDigits {
    let aspect: Double
    let rows: [UInt32]

    static func glyph(_ data: UnsafePointer<UInt8>, width: Int, area: CGRect) -> GridDigits? {
        let x = Int(area.minX), y = Int(area.minY), w = Int(area.width), h = Int(area.height)
        guard w > 8, h > 8 else { return nil }
        let baseline = Int(data[y * width + x])
        var peak = 0
        for j in y..<(y + h) {
            for i in x..<(x + w) { peak = max(peak, abs(Int(data[j * width + i]) - baseline)) }
        }
        if peak < 15 { return GridDigits(aspect: 0, rows: []) }
        guard peak >= 55 else { return nil }
        let threshold = peak * 2 / 5
        var left = x + w, top = y + h, right = x, bottom = y
        for j in y..<(y + h) {
            for i in x..<(x + w) where abs(Int(data[j * width + i]) - baseline) > threshold {
                left = min(i, left); right = max(i + 1, right)
                top = min(j, top); bottom = max(j + 1, bottom)
            }
        }
        let gw = right - left, gh = bottom - top
        guard left > x, top > y, right < x + w, bottom < y + h, gw >= 3, gh >= max(6, h / 6),
              abs(left + right - 2 * x - w) * 4 <= w, abs(top + bottom - 2 * y - h) * 3 <= h else { return nil }
        var rows = [UInt32](repeating: 0, count: 24)
        for j in rows.indices {
            let offset = (top + (2 * j + 1) * gh / 48) * width + left
            for i in 0..<32 where abs(Int(data[offset + (2 * i + 1) * gw / 64]) - baseline) > threshold {
                rows[j] |= 1 << i
            }
        }
        return GridDigits(aspect: Double(gw) / Double(gh), rows: rows)
    }

    static let fonts = ["Helvetica", "HelveticaNeue-Bold", "Arial-BoldMT", "Verdana-Bold", "Menlo", "AvenirNext-DemiBold", "Helvetica-Bold"]
    static let templates: [[GridDigits]] = (1...16).map { rank in
        fonts.compactMap { face in
            let w = 208, h = 72
            guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue),
                  let pixels = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
            ctx.setFillColor(gray: 1, alpha: 1)
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
            let font = CTFontCreateWithName(face as CFString, 44, nil)
            let text = NSAttributedString(string: String(1 << rank), attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1)])
            let line = CTLineCreateWithAttributedString(text)
            let box = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
            ctx.textPosition = CGPoint(x: CGFloat(w) / 2 - box.midX, y: CGFloat(h) / 2 - box.midY)
            CTLineDraw(line, ctx)
            return withExtendedLifetime(ctx) { glyph(pixels, width: w, area: CGRect(x: 0, y: 0, width: w, height: h)) }
        }
    }

    func rank() -> UInt8? {
        if rows.isEmpty { return 0 }
        var best = 768, next = 768, index = 0
        for (i, options) in Self.templates.enumerated() {
            var closest = 768
            for option in options where option.rows.count == rows.count {
                let ratio = abs(log(aspect / option.aspect))
                if ratio > 0.32 { continue }
                var distance = Int(ratio * 210)
                for row in rows.indices { distance += (rows[row] ^ option.rows[row]).nonzeroBitCount }
                closest = min(closest, distance)
            }
            if closest < best { next = best; best = closest; index = i + 1 }
            else { next = min(next, closest) }
        }
        return best <= 162 && next - best >= 26 ? UInt8(index) : nil
    }

    static func read(_ image: CGImage, side: Int) -> Data? {
        let width = image.width, height = image.height
        guard (3...6).contains(side), min(width, height) >= side * 32, abs(width - height) * 100 <= max(width, height) * 3,
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue),
              let base = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        defer { withExtendedLifetime(ctx) {} }
        let w = CGFloat(width) / CGFloat(side), h = CGFloat(height) / CGFloat(side)
        var cells = Data()
        for j in 0..<side {
            for i in 0..<side {
                let box = CGRect(x: CGFloat(i) * w, y: CGFloat(j) * h, width: w, height: h).insetBy(dx: 0.1 * w, dy: 0.1 * h).integral
                guard let digit = glyph(base, width: width, area: box)?.rank() else { return nil }
                cells.append(digit)
            }
        }
        return cells
    }
}

func livePixels(_ source: CGImage, crop: CGRect, raw: Bool = false, detail: String? = nil) -> Data? {
    guard let image = source.cropping(to: crop) else { return nil }
    if let detail, detail.hasPrefix("grid:"), let side = Int(detail.dropFirst(5)) {
        return GridDigits.read(image, side: side) ?? Data([255])
    }
    let aspect = max(0.5, min(2.5, Double(image.width) / Double(image.height)))
    let w: Int, h: Int
    let text = detail == "labels" || detail == "tiles"
    if text {
        let scale = min(1, 960.0 / Double(max(image.width, image.height)))
        w = max(1, Int((Double(image.width) * scale).rounded()))
        h = max(1, Int((Double(image.height) * scale).rounded()))
    } else {
        let cells = detail == "dense" ? 70.0 : 40.0
        w = 32 * Int(sqrt(cells * aspect).rounded(.toNearestOrEven))
        h = 32 * Int(sqrt(cells / aspect).rounded(.toNearestOrEven))
    }
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 4 * w, space: space,
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    let bounds = CGRect(x: 0, y: 0, width: w, height: h)
    ctx.setFillColor(gray: 1, alpha: 1)
    ctx.fill(bounds)
    ctx.interpolationQuality = .high
    ctx.draw(image, in: bounds)
    if (raw || detail == "motion") && !text {
        guard let bytes = ctx.data else { return nil }
        var data = Data("RGBX".utf8)
        data.append(contentsOf: [UInt8(w / 32), UInt8(h / 32)])
        data.append(bytes.assumingMemoryBound(to: UInt8.self), count: 4 * w * h)
        return data
    }
    guard let small = ctx.makeImage() else { return nil }
    return NSBitmapImageRep(cgImage: small).representation(using: .png, properties: [:])
}

final class WindowFeed: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let pid: pid_t
    let frame: CGRect
    private let lock = NSCondition()
    private var stream: SCStream?
    private var target: SCWindow?
    private var slot: FrameSlot
    private var watching: (@Sendable () -> Void)?
    private var stopped = false
    let crop: CGRect

    @available(macOS 14.0, *)
    init(pid: pid_t, frame: CGRect, duration: Double = 3, compareFrames: Bool = false, crop: CGRect? = nil) {
        self.crop = crop ?? CGRect(x: 0, y: 0, width: Int(frame.width), height: Int(frame.height))
        self.slot = FrameSlot(crop: self.crop, compareFrames: compareFrames)
        self.pid = pid
        self.frame = frame
        super.init()
        DispatchQueue.global().asyncAfter(deadline: .now() + duration) { [weak self] in self?.stop() }
        Task {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                let matches = content.windows.filter {
                    $0.owningApplication?.processID == pid && $0.windowLayer == 0 && nearlySame($0.frame, frame)
                }
                guard matches.count == 1, let window = matches.first else { stop(); return }
                let cfg = SCStreamConfiguration()
                cfg.width = Int(frame.width)
                cfg.height = Int(frame.height)
                cfg.showsCursor = false
                cfg.capturesAudio = false
                if #available(macOS 15.0, *) { cfg.captureMicrophone = false }
                cfg.ignoreShadowsSingleWindow = true
                cfg.pixelFormat = kCVPixelFormatType_32BGRA
                cfg.minimumFrameInterval = CMTime(value: 1, timescale: compareFrames && frame.width * frame.height <= 2_100_000 ? 60 : 30)
                cfg.queueDepth = 3
                let source = SCStream(filter: SCContentFilter(desktopIndependentWindow: window), configuration: cfg, delegate: self)
                try source.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "ondra.window.frames", autoreleaseFrequency: .workItem))
                guard !lock.withLock({ stopped }) else { return }
                try await source.startCapture()
                let discard = lock.withLock {
                    if stopped { return true }
                    stream = source
                    target = window
                    lock.broadcast()
                    return false
                }
                if discard { try? await source.stopCapture() }
            } catch { stop() }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { stop() }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first
        let status = info?[.status] as? Int
        if status == SCFrameStatus.idle.rawValue { return }
        let changed = lock.withLock { () -> (@Sendable () -> Void)? in
            guard !stopped else { return nil }
            let previous = slot.version
            slot.receive(sample, complete: status == SCFrameStatus.complete.rawValue, ticks: info?[.displayTime] as? UInt64, size: frame.size)
            guard previous != slot.version else { return nil }
            lock.broadcast()
            defer { watching = nil }
            return watching
        }
        changed?()
    }

    func watch(version: Int, _ notify: @escaping @Sendable () -> Void) -> Bool {
        lock.withLock {
            guard !stopped, slot.version == version, version > 0 else { return false }
            watching = notify
            return true
        }
    }

    var version: Int {
        lock.withLock { stopped ? -1 : target == nil ? 0 : slot.version }
    }

    func ageForInput(requiring expected: Int?) -> Double? {
        lock.withLock {
            guard !stopped, target != nil else { return nil }
            return slot.ageForInput(requiring: expected)
        }
    }

    var received: Int { lock.withLock { slot.received } }

    func waitForChange(from version: Int, milliseconds: Int) {
        let until = Date(timeIntervalSinceNow: Double(milliseconds) / 1000)
        lock.withLock {
            while !stopped && (target == nil || slot.version == version) {
                if !lock.wait(until: until) { break }
            }
        }
    }

    func current(after fence: UInt64, allowIdle: Bool = false) -> (SCWindow, CVPixelBuffer, Int)? {
        lock.withLock {
            guard !stopped, let target, let (ticks, buffer) = slot.latest, ticks > fence else { return nil }
            let now = mach_absolute_time()
            var unit = mach_timebase_info_data_t()
            mach_timebase_info(&unit)
            guard ticks <= now, allowIdle || Double(now - ticks) * Double(unit.numer) / Double(unit.denom) <= 80_000_000 else { return nil }
            return (target, buffer, slot.received)
        }
    }

    func stop() {
        let (old, changed) = lock.withLock {
            stopped = true
            slot.invalidate()
            lock.broadcast()
            target = nil
            defer { stream = nil; watching = nil }
            return (stream, watching)
        }
        changed?()
        old?.stopCapture { _ in }
    }
}

var liveWindow: (window: AXUIElement, feed: WindowFeed, fence: UInt64)?

func endFeed() {
    liveWindow?.feed.stop()
    liveWindow = nil
}

func livePNG(pid: pid_t, window: AXUIElement) -> WindowImage? {
    guard let (origin, feed, fence) = liveWindow, feed.pid == pid, CFEqual(origin, window),
          let f = axFrame(window) else { return nil }
    return feedImage(feed, frame: f, after: fence)
}

func feedImage(_ feed: WindowFeed, frame f: CGRect, after fence: UInt64, allowIdle: Bool = false, compact: Bool = false, detail: String? = nil) -> WindowImage? {
    guard nearlySame(f, feed.frame),
          let (target, buffer, count) = feed.current(after: fence, allowIdle: allowIdle),
          let bounds = cgWindowBounds(target.windowID), nearlySame(bounds, f),
          cgWindowID(pid: feed.pid, frame: f, title: nil, unique: true) == target.windowID else { return nil }
    var image: CGImage?
    guard VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &image) == noErr,
          let image else { return nil }
    if compact {
        guard nearlySame(target.frame, f, 4), let data = livePixels(image, crop: feed.crop, detail: detail) else { return nil }
        return WindowImage(data: data, fields: ["staged": false, "liveFrames": count], target: target, tiles: nil)
    }
    guard let output = image.cropping(to: feed.crop), var capture = windowPNG(output, target, f, verify: !allowIdle) else { return nil }
    capture.fields["liveFrames"] = count
    return capture
}

@available(macOS 14.0, *)
func inspectImage(_ target: SCWindow, frame: CGRect) async throws -> CGImage {
    let filter = SCContentFilter(desktopIndependentWindow: target)
    let cfg = SCStreamConfiguration()
    cfg.width = Int(frame.width)
    cfg.height = Int(frame.height)
    cfg.showsCursor = false
    cfg.capturesAudio = false
    cfg.ignoreShadowsSingleWindow = true
    return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
}

@available(macOS 14.0, *)
func freshWindowImage(_ target: SCWindow, frame: CGRect) -> CGImage? {
    let fence = DispatchSemaphore(value: 0)
    var result: CGImage?
    let task = Task {
        defer { fence.signal() }
        result = try? await inspectImage(target, frame: frame)
    }
    guard fence.wait(timeout: .now() + 1.5) == .success else { task.cancel(); return nil }
    guard !callerGone(), let result, result.width == Int(frame.width), result.height == Int(frame.height) else { return nil }
    return result
}

@available(macOS 14.0, *)
func captureKeyWindowPNG(pid: pid_t, window: AXUIElement, completion: @escaping (WindowImage?) -> Void) {
    guard let axFrameNow = axFrame(window) else { completion(nil); return }
    let title = axString(window, kAXTitleAttribute)
    Task {
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            let windows = content.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 }
            let framed = windows.filter { nearlySame($0.frame, axFrameNow) }
            let candidates = framed.isEmpty ? windows.filter { title?.isEmpty == false && $0.title == title } : framed
            guard candidates.count == 1, let target = candidates.first else { completion(nil); return }
            let cg = try await inspectImage(target, frame: axFrameNow)
            completion(windowPNG(cg, target, axFrameNow))
        } catch {
            FileHandle.standardError.write(redacted("capture error: \(error)\n").data(using: .utf8)!)
            completion(nil)
        }
    }
}

func cgWindowID(pid: pid_t, frame: CGRect, title: String?, unique: Bool = false) -> CGWindowID? {
    guard let info = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    let mine = info.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
    func number(_ w: [String: Any]) -> CGWindowID? { (w[kCGWindowNumber as String] as? Int).map { CGWindowID($0) } }
    let matching = mine.filter { w in
        guard let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { return false }
        return nearlySame(r, frame)
    }
    if unique && matching.count != 1 { return nil }
    if let w = matching.first { return number(w) }
    if let t = title, !t.isEmpty, let w = mine.first(where: { ($0[kCGWindowName as String] as? String) == t }) { return number(w) }
    return nil
}

func cgWindowBounds(_ wid: CGWindowID) -> CGRect? {
    guard let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], wid) as? [[String: Any]],
          let b = info.first?[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: b)
}

func pressModifiersFlags(_ mods: [String]) -> CGEventFlags {
    var flags: CGEventFlags = []
    for m in mods {
        switch m {
        case "cmd": flags.insert(.maskCommand)
        case "ctrl": flags.insert(.maskControl)
        case "alt": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        default: break
        }
    }
    return flags
}

func modifierName(_ m: String) -> String? {
    switch m.lowercased().trimmingCharacters(in: .whitespaces) {
    case "cmd", "command", "meta", "super", "⌘": return "cmd"
    case "ctrl", "control", "⌃": return "ctrl"
    case "alt", "option", "opt", "⌥": return "alt"
    case "shift", "⇧": return "shift"
    default: return nil
    }
}

let keyAliases: [String: String] = [
    "pgup": "pageup", "pgdn": "pagedown", "page_up": "pageup", "page_down": "pagedown", "prior": "pageup", "next": "pagedown",
    "del": "forwarddelete", "back_space": "backspace", "kp_enter": "enter", "spacebar": "space", " ": "space",
    "arrow_left": "left", "arrow_right": "right", "arrow_up": "up", "arrow_down": "down", "return_key": "return",
]

var layoutKeys: (id: String, map: [String: (CGKeyCode, shift: Bool, option: Bool)])?
func layoutKey(_ ch: String) -> (CGKeyCode, shift: Bool, option: Bool)? {
    let build = { () -> (String, [String: (CGKeyCode, shift: Bool, option: Bool)])? in
        guard let src = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
              let raw = TISGetInputSourceProperty(src, kTISPropertyUnicodeKeyLayoutData) else { return nil }
        let id = TISGetInputSourceProperty(src, kTISPropertyInputSourceID).map { Unmanaged<CFString>.fromOpaque($0).takeUnretainedValue() as String } ?? "?"
        if let cached = layoutKeys, cached.id == id { return (id, cached.map) }
        let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue()
        guard let bytes = CFDataGetBytePtr(data) else { return nil }
        var map: [String: (CGKeyCode, shift: Bool, option: Bool)] = [:]
        bytes.withMemoryRebound(to: UCKeyboardLayout.self, capacity: 1) { layout in
            for (state, shift, option) in [(UInt32(0), false, false), (UInt32(shiftKey >> 8), true, false),
                                           (UInt32(optionKey >> 8), false, true), (UInt32((shiftKey | optionKey) >> 8), true, true)] {
                for code in 0..<128 {
                    var dead: UInt32 = 0, length = 0
                    var chars = [UniChar](repeating: 0, count: 4)
                    guard UCKeyTranslate(layout, UInt16(code), UInt16(kUCKeyActionDisplay), state, UInt32(LMGetKbdType()),
                                         OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, 4, &length, &chars) == noErr, length > 0 else { continue }
                    let s = String(utf16CodeUnits: chars, count: length)
                    if map[s] == nil, s.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7f }) {
                        map[s] = (CGKeyCode(code), shift, option)
                    }
                }
            }
        }
        return (id, map)
    }
    let got = Thread.isMainThread ? build() : DispatchQueue.main.sync(execute: build)
    guard let (id, map) = got else { return nil }
    layoutKeys = (id, map)
    return map[ch]
}

func resolveKey(_ key: String) -> (CGKeyCode, extra: [String])? {
    var name = key.trimmingCharacters(in: .whitespaces).isEmpty && !key.isEmpty ? " " : key.trimmingCharacters(in: .whitespaces)
    name = keyAliases[name.lowercased()] ?? name
    if name.count > 1, let code = keyCodes[name.lowercased()] { return (code, []) }
    guard name.count == 1 else { return nil }
    let ch = name.first!.isLetter ? name.lowercased() : name
    if let (code, shift, option) = layoutKey(ch) { return (code, (shift ? ["shift"] : []) + (option ? ["alt"] : [])) }
    return keyCodes[ch].map { ($0, []) }
}

func systemChord(_ key: String, _ mods: Set<String>) -> Bool {
    let k = key.lowercased()
    let cmd = mods.contains("cmd"), ctrl = mods.contains("ctrl"), alt = mods.contains("alt"), shift = mods.contains("shift")
    if cmd && ["tab", "space", "`"].contains(k) { return true }
    if ctrl && ["space", "left", "right", "up", "down"].contains(k) { return true }
    if cmd && alt && ["d", "escape", "esc", "space"].contains(k) { return true }
    if cmd && ctrl && ["q", "space", "f"].contains(k) { return true }
    if cmd && shift && ["q", "3", "4", "5", "6"].contains(k) { return true }
    if cmd && alt && k == "h" { return true }
    return false
}

struct MenuShortcut { let char: String; let virtualKey: Int?; let mods: Int; let item: AXUIElement; let title: String }
var shortcutIndex: (pid: pid_t, at: Double, items: [MenuShortcut])?
func menuShortcuts(_ pid: pid_t) -> [MenuShortcut] {
    if let c = shortcutIndex, c.pid == pid, nowMs() - c.at < 20_000 { return c.items }
    var bar: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXMenuBarAttribute as CFString, &bar) == .success,
          let b = bar, CFGetTypeID(b) == AXUIElementGetTypeID() else { return [] }
    var out: [MenuShortcut] = []
    func walk(_ menu: AXUIElement, depth: Int) {
        for item in axChildren(menu) where out.count < 600 {
            guard let v = axMany(item, [kAXTitleAttribute, kAXChildrenAttribute, kAXMenuItemCmdCharAttribute, kAXMenuItemCmdModifiersAttribute, kAXMenuItemCmdVirtualKeyAttribute]) else { continue }
            let title = v[0].value as? String ?? ""
            if let sub = (v[1].value as? [AXUIElement])?.first(where: { axString($0, kAXRoleAttribute) == kAXMenuRole }), depth < 3 {
                walk(sub, depth: depth + 1)
                continue
            }
            let char = (v[2].value as? String ?? "").lowercased()
            let vkey = (v[4].value as? NSNumber)?.intValue
            guard !char.isEmpty || vkey != nil, !title.isEmpty else { continue }
            out.append(MenuShortcut(char: char, virtualKey: vkey, mods: (v[3].value as? NSNumber)?.intValue ?? 0, item: item, title: title))
        }
    }
    for top in axChildren(b as! AXUIElement).dropFirst() {
        if let menu = axChildren(top).first(where: { axString($0, kAXRoleAttribute) == kAXMenuRole }) { walk(menu, depth: 1) }
    }
    shortcutIndex = (pid, nowMs(), out)
    return out
}

func shortcutItem(_ pid: pid_t, key: String, code: CGKeyCode, mods: Set<String>) -> MenuShortcut? {
    guard mods.contains("cmd") else { return nil }
    let k = key.count == 1 ? key.lowercased() : ""
    if ["x", "c", "v", "a", "z"].contains(k) && !mods.contains("alt") && !mods.contains("ctrl") { return nil }
    let want = (mods.contains("shift") ? 1 : 0) | (mods.contains("alt") ? 2 : 0) | (mods.contains("ctrl") ? 4 : 0)
    return menuShortcuts(pid).first { s in
        s.mods & 8 == 0 && s.mods & 7 == want && (!k.isEmpty ? s.char == k : s.virtualKey == Int(code))
    }
}

func checkMenuAim(_ pid: pid_t, _ action: [String: Any], map: AXMap) throws {
    guard let wid = action["window"] as? String, let aimed = map.known(wid), axAlive(aimed) else { return }
    let app = AXUIElementCreateApplication(pid)
    var target: AXUIElement?
    for attr in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] where target == nil {
        var v: CFTypeRef?
        if AXUIElementCopyAttributeValue(app, attr as CFString, &v) == .success, let w = v, CFGetTypeID(w) == AXUIElementGetTypeID() { target = (w as! AXUIElement) }
    }
    guard let t = target, !CFEqual(t, aimed) else { return }
    if axChildren(t).contains(where: { CFEqual($0, aimed) }) || axParent(aimed).map({ CFEqual($0, t) }) == true { return }
    let now = axString(t, kAXTitleAttribute).map { "“\(redacted($0))”" } ?? "another window"
    throw ActError.message("MENU_AIM", "a menu command here acts on the app's front window, \(now), not the window you were looking at; observe (it shows that window) and decide there")
}

let keyCodes: [String: CGKeyCode] = [
    "return": 36, "tab": 48, "space": 49, "delete": 51, "escape": 53,
    "left": 123, "right": 124, "down": 125, "up": 126,
    "arrowleft": 123, "arrowright": 124, "arrowdown": 125, "arrowup": 126,
    "leftarrow": 123, "rightarrow": 124, "downarrow": 125, "uparrow": 126,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98,
    "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25,
    "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37,
    "j": 38, "k": 40, "n": 45, "m": 46,
    "-": 27, "minus": 27, "[": 33, "]": 30, ";": 41, "'": 39, ",": 43, ".": 47, "/": 44, "`": 50, "\\": 42,
    "plus": 24, "equal": 24, "home": 115, "end": 119, "pageup": 116, "pagedown": 121, "forwarddelete": 117,
    "backspace": 51, "enter": 36, "esc": 53,
]

func postKey(pid: pid_t, keyCode: CGKeyCode, flags: CGEventFlags) {
    if keyCode == 36, flags.isEmpty, let app = bgApp(pid), app.kind == .chromium, cdpEnter(app) { return }
    ensureDrawn(pid)
    let src = CGEventSource(stateID: .privateState)
    let modifierKeys: [(CGEventFlags, CGKeyCode)] = [(.maskCommand, 55), (.maskControl, 59), (.maskAlternate, 58), (.maskShift, 56)]
    var held: CGEventFlags = []
    for (flag, code) in modifierKeys where flags.contains(flag) {
        held.insert(flag)
        let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true)
        e?.type = .flagsChanged; e?.flags = held
        e?.postToPid(pid)
    }
    let down = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: true)
    down?.flags = flags
    let up = CGEvent(keyboardEventSource: src, virtualKey: keyCode, keyDown: false)
    up?.flags = flags
    down?.postToPid(pid)
    up?.postToPid(pid)
    for (flag, code) in modifierKeys.reversed() where flags.contains(flag) {
        held.remove(flag)
        let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false)
        e?.type = .flagsChanged; e?.flags = held
        e?.postToPid(pid)
    }
}

func typeText(pid: pid_t, text: String) {
    if let app = bgApp(pid), app.kind == .chromium, cdpInsertText(app, text) { return }
    ensureDrawn(pid)
    let src = CGEventSource(stateID: .privateState)
    for scalarChunk in text.unicodeScalars.chunked(into: 20) {
        var utf16: [UniChar] = []
        for s in scalarChunk { utf16.append(contentsOf: Array(String(s).utf16)) }
        let down = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
        let up = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
        utf16.withUnsafeBufferPointer { buf in
            down?.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
            up?.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress)
        }
        down?.postToPid(pid)
        up?.postToPid(pid)
    }
}

struct EventWindow { let id: CGWindowID; let frame: CGRect }

var eventNumber = 0
func mouseEvent(_ src: CGEventSource?, _ type: CGEventType, _ at: CGPoint, _ button: CGMouseButton,
                window: EventWindow?, clickState: Int64 = 1) -> CGEvent? {
    var e: CGEvent?
    if let w = window, let nsType = NSEvent.EventType(rawValue: UInt(type.rawValue)) {
        let primaryHeight = CGDisplayBounds(CGMainDisplayID()).height
        let local = NSPoint(x: at.x - w.frame.minX, y: primaryHeight - (at.y - w.frame.minY))
        e = NSEvent.mouseEvent(with: nsType, location: local, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                               windowNumber: Int(w.id), context: nil, eventNumber: eventNumber,
                               clickCount: Int(clickState), pressure: type == .leftMouseUp || type == .mouseMoved ? 0 : 1)?.cgEvent
    }
    if e == nil { e = CGEvent(mouseEventSource: src, mouseType: type, mouseCursorPosition: at, mouseButton: button) }
    e?.setIntegerValueField(.mouseEventClickState, value: clickState)
    e?.setIntegerValueField(.eventSourceUserData, value: 0x4F4E4452)
    if let w = window {
        e?.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(w.id))
        e?.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(w.id))
    }
    return e
}

func postClick(pid: pid_t, at: CGPoint, button: CGMouseButton, count: Int, window: EventWindow?) {
    ensureDrawn(pid)
    let src = CGEventSource(stateID: .privateState)
    let downType: CGEventType = button == .right ? .rightMouseDown : .leftMouseDown
    let upType: CGEventType = button == .right ? .rightMouseUp : .leftMouseUp
    for i in 1...max(1, count) {
        eventNumber += 1
        mouseEvent(src, downType, at, button, window: window, clickState: Int64(i))?.postToPid(pid)
        mouseEvent(src, upType, at, button, window: window, clickState: Int64(i))?.postToPid(pid)
    }
}

func minJerk(_ t: Double) -> Double { t * t * t * (10 - 15 * t + 6 * t * t) }

func postDrag(pid: pid_t, from: CGPoint, to: CGPoint, window: EventWindow?) -> Int {
    ensureDrawn(pid)
    let src = CGEventSource(stateID: .privateState)
    let distance = hypot(to.x - from.x, to.y - from.y)
    let steps = max(4, min(12, Int(distance / 24)))
    mouseEvent(src, .mouseMoved, from, .left, window: window, clickState: 0)?.postToPid(pid)
    eventNumber += 1
    mouseEvent(src, .leftMouseDown, from, .left, window: window)?.postToPid(pid)
    usleep(16_000)
    for i in 1...steps {
        let k = minJerk(Double(i) / Double(steps))
        let p = CGPoint(x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k)
        mouseEvent(src, .leftMouseDragged, p, .left, window: window)?.postToPid(pid)
        usleep(8_000)
    }
    mouseEvent(src, .leftMouseUp, to, .left, window: window)?.postToPid(pid)
    return steps
}

extension Collection {
    func chunked(into size: Int) -> [[Element]] {
        var out: [[Element]] = []
        var it = makeIterator()
        var cur: [Element] = []
        while let e = it.next() { cur.append(e); if cur.count == size { out.append(cur); cur = [] } }
        if !cur.isEmpty { out.append(cur) }
        return out
    }
}

enum ActError: Error { case message(String, String) }

func userActive(in pid: pid_t) -> Bool {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
    let types: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown, .mouseMoved, .leftMouseDragged, .scrollWheel]
    let idle = types.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? .infinity
    return idle < 1.0
}

func focusedElement(pid: pid_t) -> AXUIElement? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXFocusedUIElementAttribute as CFString, &v) == .success,
          let f = v, CFGetTypeID(f) == AXUIElementGetTypeID() else { return nil }
    return (f as! AXUIElement)
}

func focusIsOn(_ el: AXUIElement, pid: pid_t) -> Bool {
    guard var cur = focusedElement(pid: pid) else { return false }
    for _ in 0..<6 {
        if CFEqual(cur, el) { return true }
        var parent: CFTypeRef?
        guard AXUIElementCopyAttributeValue(cur, kAXParentAttribute as CFString, &parent) == .success,
              let p = parent, CFGetTypeID(p) == AXUIElementGetTypeID() else { return false }
        cur = p as! AXUIElement
    }
    return false
}

func visibleFrame(of el: AXUIElement, within window: CGRect?) -> CGRect? {
    guard var r = axFrame(el) else { return nil }
    if let w = window { r = r.intersection(w) }
    var cur = el
    for _ in 0..<12 {
        var parent: CFTypeRef?
        guard AXUIElementCopyAttributeValue(cur, kAXParentAttribute as CFString, &parent) == .success,
              let p = parent, CFGetTypeID(p) == AXUIElementGetTypeID() else { break }
        cur = p as! AXUIElement
        if axString(cur, kAXRoleAttribute) == "AXScrollArea", let f = axFrame(cur) { r = r.intersection(f) }
    }
    return r.isNull || r.isEmpty ? nil : r
}

func axParent(_ el: AXUIElement) -> AXUIElement? {
    var parent: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXParentAttribute as CFString, &parent) == .success,
          let p = parent, CFGetTypeID(p) == AXUIElementGetTypeID() else { return nil }
    return (p as! AXUIElement)
}

func scrollArea(from start: AXUIElement?, containing point: CGPoint, pid: pid_t) -> AXUIElement? {
    var cur = start
    for _ in 0..<16 {
        guard let c = cur else { break }
        if axString(c, kAXRoleAttribute) == "AXScrollArea" { return c }
        cur = axParent(c)
    }
    guard let window = keyWindowElement(forPid: pid) else { return nil }
    var best: (AXUIElement, CGFloat)?
    var stack = [window], visited = 0
    while let el = stack.popLast(), visited < 4000 {
        visited += 1
        let a = readAttrs(el)
        if let f = a.frame, !f.contains(point) { continue }
        if a.role == "AXScrollArea", let f = a.frame, best == nil || f.width * f.height < best!.1 { best = (el, f.width * f.height) }
        stack.append(contentsOf: a.children)
    }
    return best?.0
}

func scrollAX(_ area: AXUIElement, direction: String, lines: Int) throws -> [String: Any] {
    let vertical = direction == "up" || direction == "down"
    let forward = direction == "down" || direction == "right"
    var barRef: CFTypeRef?
    let barAttr = vertical ? kAXVerticalScrollBarAttribute : kAXHorizontalScrollBarAttribute
    if AXUIElementCopyAttributeValue(area, barAttr as CFString, &barRef) == .success, let b = barRef,
       CFGetTypeID(b) == AXUIElementGetTypeID() {
        let bar = b as! AXUIElement
        var v: CFTypeRef?
        if axSettable(bar, kAXValueAttribute), AXUIElementCopyAttributeValue(bar, kAXValueAttribute as CFString, &v) == .success,
           let current = (v as? NSNumber)?.doubleValue, let view = axFrame(area) {
            var contentsRef: CFTypeRef?
            var content = vertical ? view.height : view.width
            if AXUIElementCopyAttributeValue(area, kAXContentsAttribute as CFString, &contentsRef) == .success,
               let list = contentsRef as? [AXUIElement], let first = list.first, let cf = axFrame(first) {
                content = vertical ? cf.height : cf.width
            }
            let range = max(1, content - (vertical ? view.height : view.width))
            let delta = Double(lines) * 24 / Double(range)
            let next = min(1, max(0, current + (forward ? delta : -delta)))
            if abs(next - current) > 1e-6, AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: next)) == .success {
                usleep(30_000)
                var after: CFTypeRef?
                if AXUIElementCopyAttributeValue(bar, kAXValueAttribute as CFString, &after) == .success,
                   let moved = (after as? NSNumber)?.doubleValue, abs(moved - current) > 1e-6 {
                    return ["scrolledTo": moved]
                }
            }
        }
    }
    let page = vertical ? (forward ? "AXScrollDownByPage" : "AXScrollUpByPage") : (forward ? "AXScrollRightByPage" : "AXScrollLeftByPage")
    if axActions(area).contains(page) {
        let before = contentOrigin(area)
        if AXUIElementPerformAction(area, page as CFString) == .success {
            usleep(30_000)
            if before == nil || contentOrigin(area) != before { return ["scrolledBy": "page"] }
        }
    }
    if let moved = scrollByReveal(area, direction: direction, lines: lines) { return moved }
    throw ActError.message("SCROLL_UNAVAILABLE", "this scroll area exposes no settable scroll bar or page action")
}

func contentOrigin(_ area: AXUIElement) -> CGPoint? {
    guard let first = axChildren(area).first, let f = axFrame(first) else { return nil }
    return f.origin
}

func scrollByReveal(_ area: AXUIElement, direction: String, lines: Int) -> [String: Any]? {
    guard let view = axFrame(area), view.width > 0, view.height > 0 else { return nil }
    let step = CGFloat(max(1, lines)) * 24
    func distance(_ f: CGRect) -> CGFloat? {
        switch direction {
        case "down":  return f.maxY > view.maxY + 1 ? abs(f.maxY - (view.maxY + step)) : nil
        case "up":    return f.minY < view.minY - 1 ? abs(f.minY - (view.minY - step)) : nil
        case "right": return f.maxX > view.maxX + 1 ? abs(f.maxX - (view.maxX + step)) : nil
        case "left":  return f.minX < view.minX - 1 ? abs(f.minX - (view.minX - step)) : nil
        default: return nil
        }
    }
    let vertical = direction == "up" || direction == "down"
    var best: (AXUIElement, CGFloat)?
    var stack = axChildren(area), visited = 0
    while let el = stack.popLast(), visited < 4000 {
        visited += 1
        let f = axFrame(el)
        let small = f.map { $0.width > 0 && $0.height > 0 && (vertical ? $0.height : $0.width) < (vertical ? view.height : view.width) * 0.6 } ?? false
        if small, let f, let d = distance(f), best == nil || d < best!.1 { best = (el, d) }
        if small, let f, !f.intersects(view) { continue }
        stack.append(contentsOf: axChildren(el))
    }
    guard let (el, _) = best, let before = axFrame(el) else { return nil }
    guard AXUIElementPerformAction(el, "AXScrollToVisible" as CFString) == .success else { return nil }
    usleep(60_000)
    if let after = axFrame(el), abs(after.minY - before.minY) < 1, abs(after.minX - before.minX) < 1 { return nil }
    return ["scrolledBy": "reveal"]
}

func scrollInside(start: AXUIElement?, point: CGPoint, pid: pid_t, direction: String, lines: Int, window: EventWindow?) -> [String: Any]? {
    var hit: AXUIElement?
    if start == nil {
        var el: AXUIElement?
        if AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid), Float(point.x), Float(point.y), &el) == .success { hit = el }
    }
    let first = start ?? hit
    var cur = first, lastFrame: CGRect?
    for _ in 0..<14 {
        guard let c = cur else { break }
        let role = axString(c, kAXRoleAttribute) ?? ""
        if role == kAXWindowRole || role == kAXApplicationRole { break }
        if let f = axFrame(c), f != lastFrame {
            lastFrame = f
            if let moved = scrollByReveal(c, direction: direction, lines: lines) { return moved }
        }
        cur = axParent(c)
    }
    guard let w = window else { return nil }
    let probe = first.flatMap(axFrame)
    let vertical = direction == "up" || direction == "down"
    let n = Int32(max(1, min(50, lines))) * ((direction == "down" || direction == "right") ? -1 : 1)
    guard let e = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2,
                          wheel1: vertical ? n : 0, wheel2: vertical ? 0 : n, wheel3: 0) else { return nil }
    e.location = point
    e.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(w.id))
    e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(w.id))
    e.setIntegerValueField(.eventSourceUserData, value: 0x4F4E4452)
    e.postToPid(pid)
    usleep(120_000)
    if let before = probe, let el = first, let after = axFrame(el), abs(after.minY - before.minY) >= 1 || abs(after.minX - before.minX) >= 1 {
        return ["scrolledBy": "wheel"]
    }
    return nil
}

func menuBarTitles(_ pid: pid_t) -> [String] {
    var bar: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXMenuBarAttribute as CFString, &bar) == .success,
          let b = bar, CFGetTypeID(b) == AXUIElementGetTypeID() else { return [] }
    let titles = axChildren(b as! AXUIElement).compactMap { axString($0, kAXTitleAttribute) }.filter { !$0.isEmpty }
    return Array(titles.dropFirst(2).prefix(14))
}

func pressMenuPath(pid: pid_t, path: [String]) throws -> [String: Any] {
    var bar: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXMenuBarAttribute as CFString, &bar) == .success,
          let b = bar, CFGetTypeID(b) == AXUIElementGetTypeID() else { throw ActError.message("NO_MENU_BAR", "this app has no menu bar to use") }
    func norm(_ t: String) -> String {
        t.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "")
            .trimmingCharacters(in: .whitespaces)
    }
    func items(_ el: AXUIElement) -> [AXUIElement] {
        let kids = axChildren(el)
        if let menu = kids.first(where: { axString($0, kAXRoleAttribute) == kAXMenuRole }) { return axChildren(menu) }
        return kids
    }
    func offered(_ list: [AXUIElement]) -> String {
        list.compactMap { e -> String? in
            guard let t = axString(e, kAXTitleAttribute), !t.isEmpty else { return nil }
            let sub = items(e).isEmpty ? "" : " ›"
            return axBool(e, kAXEnabledAttribute) == false ? "\(t)\(sub) (disabled)" : "\(t)\(sub)"
        }.joined(separator: ", ")
    }
    var level = axChildren(b as! AXUIElement)
    var walked: [String] = []
    for (i, name) in path.enumerated() {
        let want = norm(name)
        let titled = level.map { ($0, norm(axString($0, kAXTitleAttribute) ?? "")) }.filter { !$0.1.isEmpty }
        guard let hit = titled.first(where: { $0.1 == want })?.0 ?? titled.first(where: { $0.1.hasPrefix(want) })?.0
                ?? titled.first(where: { $0.1.contains(want) })?.0 else {
            let at = walked.isEmpty ? "the menu bar" : walked.map { "“\($0)”" }.joined(separator: " › ")
            throw ActError.message("NO_SUCH_ITEM", "\(at) has no “\(name)”; it offers: \(offered(level))")
        }
        walked.append(axString(hit, kAXTitleAttribute) ?? name)
        let sub = items(hit)
        if i == path.count - 1 {
            if !sub.isEmpty || axString(hit, kAXRoleAttribute) == kAXMenuBarItemRole {
                throw ActError.message("MENU_LEVEL", "\(walked.map { "“\($0)”" }.joined(separator: " › ")) is a menu; it offers: \(offered(sub)). Add one of them to the path")
            }
            let r = AXUIElementPerformAction(hit, kAXPressAction as CFString)
            guard r == .success else {
                throw ActError.message(axBool(hit, kAXEnabledAttribute) == false ? "DISABLED" : "MENU_FAILED",
                                       "the app did not accept “\(walked.last!)” (AX \(r.rawValue))")
            }
            return ["via": "menu", "picked": walked.joined(separator: " › ")]
        }
        level = sub
    }
    throw ActError.message("BAD_ACTION", "empty menu path")
}

func elementIsSecure(_ el: AXUIElement) -> Bool {
    if let v = axMany(el, [kAXRoleAttribute, kAXSubroleAttribute]) {
        return isSecure(role: v[0].value as? String ?? "", subrole: v[1].value as? String)
    }
    return isSecure(role: axString(el, kAXRoleAttribute) ?? "", subrole: axString(el, kAXSubroleAttribute))
}

func verifyCoordinates(_ specs: [[String: Any]], pid: pid_t) throws {
    let points = specs.compactMap { spec -> CGPoint? in
        guard !(spec["ref"] is String), let x = spec["x"] as? NSNumber, let y = spec["y"] as? NSNumber else { return nil }
        return CGPoint(x: x.doubleValue, y: y.doubleValue)
    }
    if points.isEmpty { return }
    func stale() -> ActError {
        lastLook.removeValue(forKey: pid)
        return .message("NEEDS_LOOK", "the pixels at the target changed or could not be verified; look again before using coordinates")
    }
    guard #available(macOS 14.0, *), let look = lastLook[pid], !capturesRestricted, selectedTarget == nil,
          !callerGone(), !userActive(in: pid), let window = keyWindowElement(forPid: pid),
          CFEqual(window, look.window), look.target.owningApplication?.processID == pid,
          let bounds = cgWindowBounds(look.windowID), nearlySame(bounds, look.frame, 4),
          windowSensitivity(pid: pid, window: window) == .ordinary else { throw stale() }
    guard let image = freshWindowImage(look.target, frame: look.frame),
          points.allSatisfy({ look.tiles.unchanged(image, at: $0) }), !capturesRestricted, !callerGone(),
          !userActive(in: pid), let now = keyWindowElement(forPid: pid),
          CFEqual(now, look.window), let frame = axFrame(now), nearlySame(frame, look.frame),
          let cg = cgWindowBounds(look.windowID), nearlySame(cg, look.frame, 4),
          windowSensitivity(pid: pid, window: now) == .ordinary else { throw stale() }
}

func resolvePoint(_ spec: [String: Any], pid: pid_t, map: AXMap) throws -> (CGPoint, EventWindow?) {
    if let ref = spec["ref"] as? String {
        guard let el = map.element(ref) else { throw ActError.message("STALE_REF", "unknown or stale element ref") }
        guard let f = axFrame(el), f.width > 0, f.height > 0 else { throw ActError.message("NO_BOUNDS", "this element has no visible bounds") }
        let win = keyWindowElement(forPid: pid)
        var window: EventWindow?
        if let wf = win.flatMap(axFrame), let wid = cgWindowID(pid: pid, frame: wf, title: win.flatMap { axString($0, kAXTitleAttribute) }) {
            window = EventWindow(id: wid, frame: wf)
        }
        let visible = visibleFrame(of: el, within: window?.frame) ?? f
        return (CGPoint(x: visible.midX, y: visible.midY), window)
    }
    guard let x = (spec["x"] as? NSNumber)?.doubleValue, let y = (spec["y"] as? NSNumber)?.doubleValue else {
        throw ActError.message("BAD_ACTION", "missing coordinates")
    }
    guard let look = lastLook[pid] else { throw ActError.message("NEEDS_LOOK", "coordinates are pixels of a look; look first") }
    guard let current = keyWindowElement(forPid: pid), CFEqual(current, look.window),
          let axNow = axFrame(current), let cgNow = cgWindowBounds(look.windowID) else {
        throw ActError.message("NEEDS_LOOK", "the target window changed; look again")
    }
    guard nearlySame(axNow, look.frame), nearlySame(cgNow, look.frame, 4) else {
        throw ActError.message("WINDOW_MOVED", "the window moved or resized since the last look; look again")
    }
    guard x >= 0, y >= 0, x < Double(look.width), y < Double(look.height) else {
        throw ActError.message("OUT_OF_WINDOW", "coordinates are outside the captured window")
    }
    let sx = look.frame.width / CGFloat(max(1, look.width)), sy = look.frame.height / CGFloat(max(1, look.height))
    return (CGPoint(x: look.frame.minX + CGFloat(x) * sx, y: look.frame.minY + CGFloat(y) * sy),
            EventWindow(id: look.windowID, frame: look.frame))
}

func takesNoAXText(_ pid: pid_t) -> Bool {
    (NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? "").lowercased().hasPrefix("org.libreoffice")
}

func axRange(_ el: AXUIElement, _ attr: String = kAXSelectedTextRangeAttribute) -> CFRange? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let r = v, CFGetTypeID(r) == AXValueGetTypeID() else { return nil }
    var range = CFRange(location: 0, length: 0)
    return AXValueGetValue(r as! AXValue, .cfRange, &range) ? range : nil
}

struct FieldState: Equatable {
    var value: String?, caret: CFRange?, count: Int?
    static func == (a: FieldState, b: FieldState) -> Bool {
        a.value == b.value && a.caret?.location == b.caret?.location && a.caret?.length == b.caret?.length && a.count == b.count
    }
}
func fieldState(_ el: AXUIElement) -> FieldState {
    let v = axMany(el, [kAXValueAttribute, kAXNumberOfCharactersAttribute])
    let value = v?[0].value as? String ?? axString(el, kAXValueAttribute)
    let count = (v?[1].value as? NSNumber)?.intValue
    return FieldState(value: value, caret: axRange(el), count: count)
}

func replacing(_ value: String, _ range: CFRange, with text: String) -> String? {
    let u = Array(value.utf16)
    guard range.location >= 0, range.length >= 0, range.location + range.length <= u.count else { return nil }
    return String(decoding: u[..<range.location] + Array(text.utf16) + u[(range.location + range.length)...], as: UTF16.self)
}

func typedOutcome(_ text: String, before: FieldState, after: FieldState) -> String {
    let n = text.utf16.count
    if let v0 = before.value, let r0 = before.caret, let want = replacing(v0, r0, with: text), after.value == want { return "complete" }
    if after == before { return "unchanged" }
    if let r0 = before.caret, let r1 = after.caret, r1.length == 0, r1.location == r0.location + n,
       let v1 = after.value, v1.contains(text) { return "complete" }
    if let r0 = before.caret, let c0 = before.count, let c1 = after.count, c1 == c0 - r0.length + n,
       let v1 = after.value, v1.contains(text) { return "complete" }
    return "changed"
}

func awaitTyped(_ el: AXUIElement, _ text: String, before: FieldState, ms: Double = 525) -> (String, FieldState) {
    let t0 = nowMs()
    var after = fieldState(el), outcome = typedOutcome(text, before: before, after: after)
    while outcome != "complete", nowMs() - t0 < ms, !callerGone() {
        usleep(35_000)
        after = fieldState(el); outcome = typedOutcome(text, before: before, after: after)
    }
    return (outcome, after)
}

func insertAtCaret(_ el: AXUIElement, _ text: String) -> [String: Any]? {
    let role = axString(el, kAXRoleAttribute) ?? ""
    guard !text.contains("\t"), !text.contains("\n") || role == kAXTextAreaRole, axSettable(el, kAXSelectedTextAttribute) else { return nil }
    let before = fieldState(el)
    guard before.value != nil, before.caret != nil else { return nil }
    if let v0 = before.value, let r0 = before.caret, replacing(v0, r0, with: text) == v0 { return ["via": "ax-insert", "typed": "complete"] }
    guard AXUIElementSetAttributeValue(el, kAXSelectedTextAttribute as CFString, text as CFTypeRef) == .success else { return nil }
    var (outcome, _) = awaitTyped(el, text, before: before)
    if outcome == "unchanged" { (outcome, _) = awaitTyped(el, text, before: before, ms: 500) }
    if outcome == "unchanged" { return nil }
    return ["via": "ax-insert", "typed": outcome]
}

func typeKeys(pid: pid_t, _ text: String, field: AXUIElement?) throws -> [String: Any] {
    let before = field.map(fieldState)
    var sent = 0, keys: [String] = []
    var piece = ""
    func flush() throws {
        guard !piece.isEmpty else { return }
        for chunk in piece.unicodeScalars.chunked(into: 20) {
            if let f = field, !focusIsOn(f, pid: pid) {
                throw ActError.message("TYPE_INTERRUPTED", "the field lost the keyboard after \(sent) of \(text.unicodeScalars.count) characters; the rest was not typed. Observe, then type the rest")
            }
            typeText(pid: pid, text: String(String.UnicodeScalarView(chunk)))
            sent += chunk.count
        }
        piece = ""
    }
    for ch in text.unicodeScalars {
        if ch == "\n" || ch == "\r" || ch == "\t" {
            try flush()
            if let f = field, !focusIsOn(f, pid: pid) {
                throw ActError.message("TYPE_INTERRUPTED", "the field lost the keyboard after \(sent) of \(text.unicodeScalars.count) characters; the rest was not typed. Observe, then type the rest")
            }
            let tab = ch == "\t"
            postKey(pid: pid, keyCode: tab ? 48 : 36, flags: [])
            keys.append(tab ? "tab" : "return")
            sent += 1
            usleep(30_000)
        } else {
            piece.unicodeScalars.append(ch)
        }
    }
    try flush()
    var out: [String: Any] = ["via": "keys"]
    if !keys.isEmpty { out["keys"] = keys }
    if let f = field, let b = before, keys.isEmpty, b.value != nil { out["typed"] = awaitTyped(f, text, before: b).0 }
    return out
}

func savePasteboard(_ pb: NSPasteboard) -> (items: [[(NSPasteboard.PasteboardType, Data)]], count: Int)? {
    let count = pb.changeCount
    let items = (pb.pasteboardItems ?? []).map { item in item.types.compactMap { t in item.data(forType: t).map { (t, $0) } } }
    return pb.changeCount == count ? (items, count) : nil
}

func restorePasteboard(_ pb: NSPasteboard, _ items: [[(NSPasteboard.PasteboardType, Data)]], expected: Int) -> Bool {
    guard pb.changeCount == expected else { return false }
    pb.clearContents()
    let objects = items.map { types -> NSPasteboardItem in
        let item = NSPasteboardItem()
        for (t, d) in types { item.setData(d, forType: t) }
        return item
    }
    return objects.isEmpty || pb.writeObjects(objects)
}

func throughClipboard(_ text: String, pasteboard pb: NSPasteboard, paste: () throws -> String) throws -> (typed: String, restored: Bool) {
    guard let saved = savePasteboard(pb) else { throw ActError.message("CLIPBOARD_BUSY", "the clipboard changed while it was saved; nothing was pasted") }
    guard pb.changeCount == saved.count else { throw ActError.message("CLIPBOARD_BUSY", "the user copied something just now; nothing was pasted") }
    pb.clearContents()
    let claimed = pb.changeCount
    guard pb.setString(text, forType: .string), pb.changeCount == claimed else {
        throw ActError.message("CLIPBOARD_BUSY", "the clipboard was taken while the text was written; nothing was pasted")
    }
    let written = pb.changeCount
    var typed = "unchanged"
    do { typed = try paste() } catch {
        _ = restorePasteboard(pb, saved.items, expected: written)
        throw error
    }
    return (typed, restorePasteboard(pb, saved.items, expected: written))
}

func pasteText(pid: pid_t, _ text: String, into field: AXUIElement) throws -> [String: Any] {
    let before = fieldState(field)
    let (typed, restored) = try throughClipboard(text, pasteboard: .general) {
        let pastedByMenu = menuShortcuts(pid).first(where: { $0.char == "v" && $0.mods & 15 == 0 })
            .map { AXUIElementPerformAction($0.item, kAXPressAction as CFString) == .success } ?? false
        if !pastedByMenu, let (code, _) = resolveKey("v") { postKey(pid: pid, keyCode: code, flags: .maskCommand) }
        var (outcome, _) = awaitTyped(field, text, before: before, ms: 800)
        if outcome == "unchanged", before.value == nil { usleep(300_000); outcome = "unverified" }
        return outcome
    }
    return ["via": "paste", "typed": typed, "clipboardRestored": restored]
}

func valueMatches(_ now: String?, _ want: String) -> Bool {
    guard let now = now else { return false }
    if plain(now) == plain(want) { return true }
    let digits = { (s: String) in s.filter { "0123456789.-".contains($0) } }
    let a = digits(now), b = digits(want)
    return !b.isEmpty && b.count * 2 >= want.count && Double(a) != nil && Double(a) == Double(b)
}

func performAction(pid: pid_t, action: [String: Any], map: AXMap, approved: Bool = false) throws -> [String: Any] {
    guard let kind = action["kind"] as? String else { throw ActError.message("BAD_ACTION", "missing kind") }
    guard pid != hostAppPID else { throw ActError.message("HOST_APP_REFUSED", "the app that owns the confirmation cannot be controlled") }
    let window = keyWindowElement(forPid: pid)
    if window == nil && (selectedTarget != nil || kind != "menu" || !appWindows(pid).isEmpty) {
        throw ActError.message("NO_WINDOW", "target has no accessible window")
    }
    try checkExpected(action, map: map)
    for end in ["from", "to"] { if let spec = action[end] as? [String: Any] { try checkExpected(spec, map: map) } }
    let sensitivity = window.map { windowSensitivity(pid: pid, window: $0) } ?? .ordinary
    guard sensitivity != .unknown else { throw ActError.message("SECURITY_UNVERIFIED", "the complete window could not be inspected; nothing was sent") }
    let secure = selectedTarget != nil || kind == "fill-secret" || securityProcess(pid) || sensitivity == .secure
    let sensitive = secure || sensitivity == .dialog
    if let live = liveWindow {
        if let window, !sensitive, live.feed.pid == pid, CFEqual(window, live.window) {
            liveWindow?.fence = UInt64.max
        } else { endFeed() }
    }
    if sensitive && !approved { throw ActError.message("APPROVAL_REQUIRED", "this target needs a fresh user confirmation") }
    if secure {
        guard let ref = action["ref"] as? String, let el = map.element(ref),
              ["press-action", "set-value", "fill-secret"].contains(kind) else {
            throw ActError.message("SECURE_ACTION_UNSUPPORTED", "use an element ref with click, action, set-value or fill-secret; keys, menus and coordinates are not sent to approval windows")
        }
        if callerGone() { throw ActError.message("CANCELLED", "cancelled before input") }
        if userActive(in: pid) { throw ActError.message("USER_ACTIVE", "the user is working in this app; nothing was sent") }
        if kind == "fill-secret" {
            guard elementIsSecure(el) else { throw ActError.message("NOT_SECURE_FIELD", "fill-secret requires a password field") }
            guard let name = action["secret"] as? String, let value = secrets[name] else {
                throw ActError.message("SECRET_UNAVAILABLE", secretMissing)
            }
            capturesRestricted = true
            guard AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, value as CFTypeRef) == .success else {
                throw ActError.message("SECURE_INPUT_UNSUPPORTED", "the app refused secure AX replacement; enter it yourself (no keyboard or clipboard fallback)")
            }
            return ["via": "secure-ax"]
        }
        if kind == "press-action" {
            let name = action["action"] as? String ?? kAXPressAction
            guard name != kAXRaiseAction, action["pointer"] as? Bool != true,
                  (action["count"] as? Int ?? 1) == 1, action["button"] as? String != "right",
                  axActions(el).contains(name) else { throw ActError.message("SECURE_ACTION_UNSUPPORTED", "use an accessibility action listed on this element; pointer fallback is disabled") }
            guard AXUIElementPerformAction(el, name as CFString) == .success else { throw ActError.message("AX_ACTION_FAILED", "the approval control refused its accessibility action") }
            return ["via": "ax"]
        }
        guard !elementIsSecure(el), !wasSecureField(el, pid: pid) else { throw ActError.message("SECURE_FIELD", "use fill-secret with a saved secret name; revealed password fields are not ordinary text inputs") }
        guard let value = action["value"] as? String, axSettable(el, kAXValueAttribute),
              AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, value as CFTypeRef) == .success else {
            throw ActError.message("AX_SET_FAILED", "the approval field refused its value")
        }
        return ["via": "ax"]
    }
    if ["type", "press", "menu"].contains(kind), let focused = focusedElement(pid: pid), elementIsSecure(focused) {
        throw ActError.message("SECURE_FIELD", "use fill-secret with a saved secret name; keys and paste are not sent to password fields")
    }
    if sensitivity == .dialog, ["type", "press"].contains(kind) {
        guard let window = window, let focused = focusedElement(pid: pid), containsElement(window, focused),
              isDialogElement(approvalRoot(focused, window: window)),
              action["ref"] == nil || (action["ref"] as? String).flatMap({ map.element($0) }).map({ CFEqual($0, focused) }) == true else {
            throw ActError.message("FOCUS_UNVERIFIED", "keyboard focus is not on the confirmed dialog control; nothing was sent")
        }
    }
    func elementFor() throws -> AXUIElement {
        guard let id = action["ref"] as? String, let el = map.element(id) else {
            throw ActError.message("STALE_REF", "unknown or stale element ref")
        }
        return el
    }
    if callerGone() { throw ActError.message("CANCELLED", "cancelled before input") }
    if ["type", "press", "press-action", "set-value", "click-at", "drag"].contains(kind), userActive(in: pid) {
        throw ActError.message("USER_ACTIVE", "the user is working in this app; nothing was sent")
    }
    if let token = action["liveTicket"] as? String {
        guard !approved, !sensitive, let control = liveControl, liveControl?.ready(pid, token) == true else {
            throw ActError.message("LIVE_CHANGED", "live target changed before input")
        }
        func consume() throws -> Double {
            guard !callerGone(), !userActive(in: pid), liveTargetInPlace(pid, control.frame) else {
                throw ActError.message("LIVE_CHANGED", "window changed before input")
            }
            if let feed = control.feed { control.nextReading?.start(feed, version: control.version, previous: control.reading) }
            let elapsed: Double
            if let feed = control.feed, let age = feed.ageForInput(requiring: control.vision ? control.version : nil) {
                elapsed = age
            } else if control.feed == nil, kind == "press-action", control.ready(pid, token) {
                elapsed = nowMs() - control.inspectedAt
            } else {
                throw ActError.message("LIVE_CHANGED", "frame changed before input")
            }
            control.consumed = token
            return elapsed
        }
        if kind == "press-action" {
            guard action["action"] as? String == kAXPressAction, let ref = action["ref"] as? String,
                  let el = map.element(ref), let window, containsElement(window, el),
                  let expected = (action["expect"] as? [String: Any])?["name"] as? String, !expected.isEmpty,
                  let role = axString(el, kAXRoleAttribute), role == kAXButtonRole || role == kAXRadioButtonRole,
                  (action["expect"] as? [String: Any])?["role"] as? String == role, liveTexts(el).first == expected,
                  axBool(el, kAXEnabledAttribute) == true, axActions(el).contains(kAXPressAction) else {
                throw ActError.message("LIVE_CHANGED", "live button changed")
            }
            if let (target, box) = control.numberedTarget {
                guard CFEqual(el, target), let rect = axFrame(el), nearlySame(rect, box) else {
                    throw ActError.message("LIVE_CHANGED", "numbered target moved")
                }
            }
            let elapsed = try consume()
            guard AXUIElementPerformAction(el, kAXPressAction as CFString) == .success else {
                throw ActError.message("AX_ACTION_FAILED", "live button refused AXPress")
            }
            showLivePress(pid, ref)
            return ["via": "ax", "dispatchMs": elapsed]
        }
        guard kind == "press", let key = action["key"] as? String, ["left", "right", "up", "down"].contains(key),
              (action["modifiers"] as? [String] ?? []).isEmpty, let code = keyCodes[key],
              let source = CGEventSource(stateID: .privateState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else {
            throw ActError.message("BAD_ACTION", "live input requires AXPress or a plain arrow")
        }
        down.flags = []
        up.flags = []
        let elapsed = try consume()
        down.postToPid(pid)
        up.postToPid(pid)
        return ["via": "keys", "dispatchMs": elapsed]
    }
    switch kind {
    case "press-action":
        let el = try elementFor()
        let name = (action["action"] as? String) ?? kAXPressAction
        if name == kAXRaiseAction { throw ActError.message("RAISE_REFUSED", "AXRaise would bring the window in front of the user's; act on it where it is") }
        let count = max(1, min(2, (action["count"] as? Int) ?? 1))
        let right = (action["button"] as? String) == "right"
        let forcePointer = (action["pointer"] as? Bool) ?? false
        if right || name == kAXShowMenuAction || opensMenu(el) { try refuseMenuInBackground(pid) }
        let spot = try? resolvePoint(["ref": action["ref"] ?? ""], pid: pid, map: map)
        VirtualCursor.shared.lead(spot)
        let menuOwner = axString(el, kAXRoleAttribute) == kAXMenuItemRole ? axParent(el).flatMap(axParent) : nil
        if count == 1 && !right && !forcePointer && AXUIElementPerformAction(el, name as CFString) == .success {
            VirtualCursor.shared.press()
            if let owner = menuOwner { _ = waitForMenuClosed(owner) }
            return ["via": "ax"]
        }
        if count == 1 && right && !forcePointer && axActions(el).contains(kAXShowMenuAction),
           AXUIElementPerformAction(el, kAXShowMenuAction as CFString) == .success {
            VirtualCursor.shared.press()
            return ["via": "ax-menu"]
        }
        if count == 1 && !right && !forcePointer, let row = selectableRow(el), selectRow(row) {
            VirtualCursor.shared.press()
            return ["via": "ax-select"]
        }
        guard (action["fallbackClick"] as? Bool) ?? false else {
            throw ActError.message("AX_ACTION_FAILED", "AX action \(name) failed")
        }
        if userActive(in: pid) { throw ActError.message("USER_ACTIVE", "the user is working in this app; nothing was sent") }
        try refusePointerIfItRaises(pid)
        guard let (p, w) = spot else { throw ActError.message("NO_BOUNDS", "this element has no visible bounds to click") }
        VirtualCursor.shared.press()
        postClick(pid: pid, at: p, button: right ? .right : .left, count: count, window: w)
        return ["via": "pointer"]
    case "set-value":
        let el = try elementFor()
        if elementIsSecure(el) { throw ActError.message("SECURE_FIELD", "password fields are left to the user") }
        let value = (action["value"] as? String) ?? ""
        if !axSettable(el, kAXValueAttribute) {
            let role = axString(el, kAXRoleAttribute) ?? ""
            guard [kAXPopUpButtonRole, kAXMenuButtonRole, kAXComboBoxRole].contains(role) else {
                throw ActError.message("NOT_SETTABLE", "value is not settable")
            }
            if let (via, picked) = try chooseWithoutMenu(el, value, pid: pid) {
                if let (p, w) = try? resolvePoint(["ref": action["ref"] ?? ""], pid: pid, map: map) { VirtualCursor.shared.show(at: p, window: w, click: true) }
                return ["via": via, "picked": picked]
            }
            try refuseMenuInBackground(pid)
            let picked = try pickFromMenu(el, value)
            if let (p, w) = try? resolvePoint(["ref": action["ref"] ?? ""], pid: pid, map: map) { VirtualCursor.shared.show(at: p, window: w, click: true) }
            return ["via": "menu", "picked": picked]
        }
        let set = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, value as CFTypeRef)
        let t0 = nowMs()
        var now = axString(el, kAXValueAttribute)
        while !valueMatches(now, value), nowMs() - t0 < (set == .success ? 600 : 2000), !callerGone() {
            usleep(50_000)
            now = axString(el, kAXValueAttribute)
        }
        let matched = valueMatches(now, value)
        if set != .success && !matched { throw ActError.message("AX_SET_FAILED", "could not set value") }
        if let (p, w) = try? resolvePoint(["ref": action["ref"] ?? ""], pid: pid, map: map) { VirtualCursor.shared.show(at: p, window: w, click: false) }
        var out: [String: Any] = ["via": "ax", "verified": matched]
        if !matched, let n = now { out["valueNow"] = n.count > 200 ? String(n.prefix(200)) + "…" : n }
        return out
    case "focus":
        let el = try elementFor()
        _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    case "menu":
        guard let path = action["path"] as? [String], !path.isEmpty else { throw ActError.message("BAD_ACTION", "menu needs a path") }
        try checkMenuAim(pid, action, map: map)
        return try pressMenuPath(pid: pid, path: path)
    case "type":
        guard let text = action["text"] as? String else { throw ActError.message("BAD_ACTION", "missing text") }
        if let bg = bgApp(pid), bg.kind == .chromium {
            if let _ = action["ref"] {
                let el = try elementFor()
                if elementIsSecure(el) { throw ActError.message("SECURE_FIELD", "password fields are left to the user") }
                _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                if let (p, w) = try? resolvePoint(["ref": action["ref"] ?? ""], pid: pid, map: map) {
                    if !focusIsOn(el, pid: pid) { postClick(pid: pid, at: p, button: .left, count: 1, window: w); usleep(80_000) }
                    VirtualCursor.shared.show(at: p, window: w, click: false)
                }
            }
            guard cdpInsertText(bg, text) else { throw ActError.message("TYPE_FAILED", "could not insert text into the page") }
            return ["via": "cdp"]
        }
        let axText = !takesNoAXText(pid)
        if action["paste"] as? Bool == true {
            var field = focusedElement(pid: pid)
            if action["ref"] != nil {
                let el = try elementFor()
                if elementIsSecure(el) { throw ActError.message("SECURE_FIELD", "password fields are left to the user") }
                _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
                field = focusIsOn(el, pid: pid) || axBool(el, kAXFocusedAttribute) == true ? el : nil
            }
            guard let f = field else { throw ActError.message("FOCUS_UNVERIFIED", "paste needs the field to have the keyboard, and it does not; nothing was pasted") }
            if elementIsSecure(f) || wasSecureField(f, pid: pid) { throw ActError.message("SECURE_FIELD", "nothing is pasted into password fields") }
            if userActive(in: pid) { throw ActError.message("USER_ACTIVE", "the user is working in this app; nothing was sent") }
            return try pasteText(pid: pid, text, into: f)
        }
        if let _ = action["ref"] {
            let el = try elementFor()
            if elementIsSecure(el) { throw ActError.message("SECURE_FIELD", "password fields are left to the user") }
            _ = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            let spot = try? resolvePoint(["ref": action["ref"] ?? ""], pid: pid, map: map)
            if axText, focusIsOn(el, pid: pid) || axString(el, kAXRoleAttribute) == kAXTextAreaRole || (axString(el, kAXValueAttribute) ?? "").isEmpty,
               let done = insertAtCaret(el, text) {
                if let (p, w) = spot { VirtualCursor.shared.show(at: p, window: w, click: false) }
                return done
            }
            let background = NSWorkspace.shared.frontmostApplication?.processIdentifier != pid
            if !focusIsOn(el, pid: pid), !(background && axSettable(el, kAXValueAttribute)),
               let (p, w) = spot, (try? refusePointerIfItRaises(pid)) != nil {
                VirtualCursor.shared.lead((p, w))
                VirtualCursor.shared.press()
                postClick(pid: pid, at: p, button: .left, count: 1, window: w)
                usleep(80_000)
            }
            if let (p, w) = spot { VirtualCursor.shared.show(at: p, window: w, click: false) }
            if !focusIsOn(el, pid: pid) {
                if axText, axSettable(el, kAXValueAttribute) {
                    let current = axString(el, kAXValueAttribute) ?? ""
                    if AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, (current + text) as CFTypeRef) == .success {
                        let t0 = nowMs()
                        var now = axString(el, kAXValueAttribute)
                        while now != current + text, nowMs() - t0 < 600, !callerGone() { usleep(50_000); now = axString(el, kAXValueAttribute) }
                        return ["via": "value", "typed": now == current + text ? "complete" : now == current ? "unchanged" : "changed"]
                    }
                }
                throw ActError.message("FOCUS_UNVERIFIED", "keyboard focus is not on the target; nothing was typed")
            }
            if axText, let done = insertAtCaret(el, text) { return done }
            return try typeKeys(pid: pid, text, field: el)
        } else {
            if let f = focusedElement(pid: pid) {
                if elementIsSecure(f) { throw ActError.message("SECURE_FIELD", "password fields are left to the user") }
                if axText, let done = insertAtCaret(f, text) { return done }
                return try typeKeys(pid: pid, text, field: f)
            } else {
                var out = try typeKeys(pid: pid, text, field: nil)
                out["focusUnknown"] = true
                return out
            }
        }
    case "press":
        guard let key = action["key"] as? String, let (code, extra) = resolveKey(key) else {
            throw ActError.message("BAD_KEY", "unknown key: a letter, digit or symbol, or return, tab, space, delete, forwarddelete, escape, home, end, pageup, pagedown, an arrow or f1–f12")
        }
        let given = (action["modifiers"] as? [String]) ?? []
        let named = given.compactMap(modifierName)
        guard named.count == given.count else { throw ActError.message("BAD_KEY", "modifiers are cmd, ctrl, alt and shift") }
        let mods = Set(named + extra)
        if systemChord(keyAliases[key.lowercased()] ?? key, mods) {
            throw ActError.message("SYSTEM_SHORTCUT", "that is a system shortcut (switching apps, Spotlight, Spaces, screenshots, log out): it is not sent")
        }
        if let shortcut = shortcutItem(pid, key: keyAliases[key.lowercased()] ?? key, code: code, mods: mods) {
            try checkMenuAim(pid, action, map: map)
            if AXUIElementPerformAction(shortcut.item, kAXPressAction as CFString) == .success {
                return ["via": "menu-shortcut", "menuItem": redacted(shortcut.title)]
            }
            shortcutIndex = nil
        }
        postKey(pid: pid, keyCode: code, flags: pressModifiersFlags(Array(mods)))
        if mods.isEmpty, code == 36 { return ["keys": ["return"]] }
    case "click-at":
        try refusePointerIfItRaises(pid)
        if (action["button"] as? String) == "right" { try refuseMenuInBackground(pid) }
        let (p, w) = try resolvePoint(action, pid: pid, map: map)
        try verifyCoordinates([action], pid: pid)
        let button: CGMouseButton = (action["button"] as? String) == "right" ? .right : .left
        let count = (action["count"] as? Int) ?? 1
        VirtualCursor.shared.lead((p, w))
        VirtualCursor.shared.press()
        postClick(pid: pid, at: p, button: button, count: count, window: w)
    case "scroll":
        let (p, w) = try resolvePoint(action, pid: pid, map: map)
        try verifyCoordinates([action], pid: pid)
        let start = (action["ref"] as? String).flatMap { map.element($0) }
        let dir = (action["direction"] as? String) ?? "down"
        let amount = (action["amount"] as? Int) ?? 3
        var failure: Error = ActError.message("NO_SCROLL_AREA", "no scroll area at this target")
        if let area = scrollArea(from: start, containing: p, pid: pid) {
            do { return try scrollAX(area, direction: dir, lines: amount) } catch { failure = error }
        }
        if let moved = scrollInside(start: start, point: p, pid: pid, direction: dir, lines: amount, window: w) { return moved }
        throw failure
    case "drag":
        try refusePointerIfItRaises(pid)
        guard let fromSpec = action["from"] as? [String: Any], let toSpec = action["to"] as? [String: Any] else {
            throw ActError.message("BAD_ACTION", "drag needs from and to")
        }
        let (a, w) = try resolvePoint(fromSpec, pid: pid, map: map)
        let (b, _) = try resolvePoint(toSpec, pid: pid, map: map)
        try verifyCoordinates([fromSpec, toSpec], pid: pid)
        VirtualCursor.shared.lead((a, w))
        VirtualCursor.shared.press()
        let t0 = nowMs()
        VirtualCursor.shared.show(at: b, window: w, click: false)
        let steps = postDrag(pid: pid, from: a, to: b, window: w)
        VirtualCursor.shared.press()
        return ["dragSteps": steps, "dragMs": nowMs() - t0, "dropInApp": bgApp(pid)?.guarded == true]
    default:
        throw ActError.message("BAD_ACTION", "unsupported kind \(kind)")
    }
    return [:]
}

func openMenu(of el: AXUIElement) -> AXUIElement? {
    axChildren(el).first { [kAXMenuRole, kAXListRole].contains(axString($0, kAXRoleAttribute) ?? "") }
}

func waitForMenuClosed(_ owner: AXUIElement) -> Bool {
    for _ in 0..<40 {
        if openMenu(of: owner) == nil { usleep(30_000); return true }
        usleep(25_000)
    }
    return false
}

func selectableRow(_ el: AXUIElement) -> AXUIElement? {
    var cur: AXUIElement? = el
    for _ in 0..<5 {
        guard let c = cur else { return nil }
        let role = axString(c, kAXRoleAttribute) ?? ""
        if role == kAXRowRole { return axSettable(c, kAXSelectedAttribute) ? c : nil }
        if role == kAXTableRole || role == kAXOutlineRole || role == kAXWindowRole { return nil }
        cur = axParent(c)
    }
    return nil
}

func selectRow(_ row: AXUIElement) -> Bool {
    if axBool(row, kAXSelectedAttribute) == true { return true }
    _ = AXUIElementSetAttributeValue(row, kAXSelectedAttribute as CFString, kCFBooleanTrue)
    usleep(20_000)
    if axBool(row, kAXSelectedAttribute) == true { return true }
    if let table = axParent(row), axSettable(table, kAXSelectedRowsAttribute) {
        _ = AXUIElementSetAttributeValue(table, kAXSelectedRowsAttribute as CFString, [row] as CFArray)
        usleep(20_000)
    }
    return axBool(row, kAXSelectedAttribute) == true
}

func opensMenu(_ el: AXUIElement) -> Bool {
    let role = axString(el, kAXRoleAttribute) ?? ""
    if role == kAXPopUpButtonRole || role == kAXMenuButtonRole { return true }
    return role == kAXComboBoxRole && !axSettable(el, kAXValueAttribute)
}

var raisesOnPointer = Set<pid_t>()
func refusePointerIfItRaises(_ pid: pid_t) throws {
    guard raisesOnPointer.contains(pid), NSWorkspace.shared.frontmostApplication?.processIdentifier != pid else { return }
    throw ActError.message("POINTER_RAISES", "this app lifts its window over the user's when clicked with the pointer, so pointer clicks are not sent to it in the background. Use refs (click without pointer), keys, set-value or menu commands")
}

func refuseMenuInBackground(_ pid: pid_t) throws {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier != pid else { return }
    throw ActError.message("NEEDS_FOREGROUND", "this opens a menu, and an open menu takes the keyboard from the user's app, so it is not done in the background. Use the app's menu bar (menu action) or keys if they offer the same choice; otherwise finish the rest and tell the user which choice is left for them")
}

var keptChoices: [(control: AXUIElement, items: [(String, AXUIElement)])] = []

func keepChoices(_ control: AXUIElement, _ items: [(String, AXUIElement)]) {
    keptChoices.removeAll { CFEqual($0.control, control) }
    keptChoices.append((control, items))
    if keptChoices.count > 64 { keptChoices.removeFirst(keptChoices.count - 64) }
}

func shownChoice(_ control: AXUIElement) -> String {
    plain(axString(control, kAXValueAttribute) ?? axString(control, kAXTitleAttribute) ?? "")
}

func matchChoice(_ items: [(String, AXUIElement)], _ want: String) -> (String, AXUIElement)? {
    let w = plain(want).lowercased()
    guard !w.isEmpty else { return nil }
    return items.first { plain($0.0).lowercased() == w } ?? items.first { plain($0.0).lowercased().hasPrefix(w) }
}

func inWebArea(_ el: AXUIElement) -> Bool {
    var cur = axParent(el)
    for _ in 0..<40 {
        guard let c = cur else { return false }
        if axString(c, kAXRoleAttribute) == "AXWebArea" { return true }
        cur = axParent(c)
    }
    return false
}

func awaitChoice(_ control: AXUIElement, _ title: String, ms: Double = 600) -> Bool {
    let t0 = nowMs(), want = plain(title).lowercased()
    while nowMs() - t0 < ms, !callerGone() {
        if shownChoice(control).lowercased() == want { return true }
        usleep(30_000)
    }
    return shownChoice(control).lowercased() == want
}

var lastTypeToChoose = 0.0

func chooseWithoutMenu(_ control: AXUIElement, _ value: String, pid: pid_t) throws -> (String, String)? {
    let want = plain(value).lowercased()
    if shownChoice(control).lowercased() == want { return ("unchanged", value) }
    var items: [(String, AXUIElement)] = []
    if let menu = openMenu(of: control) {
        items = axChildren(menu).compactMap { i in
            let t = axString(i, kAXTitleAttribute) ?? axString(i, kAXValueAttribute) ?? ""
            return t.isEmpty || axBool(i, kAXEnabledAttribute) == false ? nil : (t, i)
        }
    }
    if items.isEmpty { items = keptChoices.first { CFEqual($0.control, control) }?.items.filter { axAlive($0.1) } ?? [] }
    if let (title, item) = matchChoice(items, value),
       AXUIElementPerformAction(item, kAXPressAction as CFString) == .success || AXUIElementPerformAction(item, "AXPick" as CFString) == .success,
       awaitChoice(control, title) {
        if let m = openMenu(of: control) { _ = AXUIElementPerformAction(m, kAXCancelAction as CFString); _ = waitForMenuClosed(control) }
        return ("kept-choice", title)
    }
    guard inWebArea(control), bgApp(pid)?.kind != .chromium, !value.contains("\n") else { return nil }
    let before = shownChoice(control)
    _ = AXUIElementSetAttributeValue(control, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    guard focusIsOn(control, pid: pid) || axBool(control, kAXFocusedAttribute) == true else { return nil }
    if userActive(in: pid) { throw ActError.message("USER_ACTIVE", "the user is working in this app; nothing was sent") }
    let since = nowMs() - lastTypeToChoose
    if since < 1100 { usleep(UInt32((1100 - since) * 1000)) }
    typeText(pid: pid, text: value)
    lastTypeToChoose = nowMs()
    if awaitChoice(control, value) { return ("type-to-choose", shownChoice(control)) }
    let now = shownChoice(control)
    if now != before {
        throw ActError.message("CHOSE_OTHER", "typing “\(value)” into the list chose “\(now)” instead; use the option's full title as the list shows it")
    }
    throw ActError.message("NO_SUCH_ITEM", "typing “\(value)” into the list chose nothing: no option starts with it (or the page took no keys); check the option's title as the list shows it")
}

func pickFromMenu(_ control: AXUIElement, _ value: String) throws -> String {
    let want = value.trimmingCharacters(in: .whitespaces).lowercased()
    if (axString(control, kAXValueAttribute) ?? axString(control, kAXTitleAttribute) ?? "").lowercased() == want { return value }
    var menu = openMenu(of: control)
    if menu == nil {
        let open = axActions(control).contains(kAXShowMenuAction) && axString(control, kAXRoleAttribute) != kAXPopUpButtonRole ? kAXShowMenuAction : kAXPressAction
        guard AXUIElementPerformAction(control, open as CFString) == .success else {
            throw ActError.message("AX_ACTION_FAILED", "could not open the pop-up's menu")
        }
        for _ in 0..<40 {
            if let m = openMenu(of: control) { menu = m; break }
            usleep(25_000)
        }
    }
    guard let m = menu else { throw ActError.message("NO_MENU", "the pop-up did not show its menu") }
    let items = axChildren(m).filter { [kAXMenuItemRole, kAXStaticTextRole, "AXRow"].contains(axString($0, kAXRoleAttribute) ?? "") }
    let title = { (i: AXUIElement) -> String in axString(i, kAXTitleAttribute) ?? axString(i, kAXValueAttribute) ?? "" }
    let titles = items.map(title)
    keepChoices(control, zip(titles, items).filter { !$0.0.isEmpty }.map { ($0.0, $0.1) })
    guard let k = titles.firstIndex(where: { $0.lowercased() == want }) ?? titles.firstIndex(where: { $0.lowercased().hasPrefix(want) }),
          axBool(items[k], kAXEnabledAttribute) != false else {
        _ = AXUIElementPerformAction(m, kAXCancelAction as CFString)
        _ = waitForMenuClosed(control)
        throw ActError.message("NO_SUCH_ITEM", "no enabled item \"\(value)\"; it offers: " + titles.filter { !$0.isEmpty }.joined(separator: ", "))
    }
    let item = items[k]
    if AXUIElementPerformAction(item, "AXPick" as CFString) != .success,
       AXUIElementPerformAction(item, kAXPressAction as CFString) != .success {
        _ = AXUIElementPerformAction(m, kAXCancelAction as CFString)
        throw ActError.message("AX_ACTION_FAILED", "could not pick \"\(titles[k])\"")
    }
    _ = waitForMenuClosed(control)
    for _ in 0..<20 {
        if (axString(control, kAXValueAttribute) ?? axString(control, kAXTitleAttribute) ?? "").lowercased() == titles[k].lowercased() { break }
        usleep(25_000)
    }
    return titles[k]
}

func userInputSince(seconds: Double) -> Bool {
    let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .keyDown, .flagsChanged, .scrollWheel]
    let idle = types.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? .infinity
    return idle <= seconds + 0.05
}

func userSwitchedSince(seconds: Double) -> Bool {
    let clicks: [CGEventType] = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
    let idle = clicks.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? .infinity
    return idle <= seconds + 0.05 || CGEventSource.flagsState(.hidSystemState).contains(.maskCommand)
}

func giveFrontBack(to pid: pid_t, from target: pid_t, window: AXUIElement? = nil) -> Bool {
    guard let prev = NSRunningApplication(processIdentifier: pid) else { return false }
    _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    if #available(macOS 14.0, *), NSWorkspace.shared.frontmostApplication?.processIdentifier != pid,
       let source = NSRunningApplication(processIdentifier: target) {
        _ = prev.activate(from: source, options: [])
    }
    if NSWorkspace.shared.frontmostApplication?.processIdentifier != pid { _ = prev.activate(options: []) }
    if let w = window { _ = AXUIElementSetAttributeValue(w, kAXMainAttribute as CFString, kCFBooleanTrue) }
    let back = { () -> Bool in
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
        guard let w = window else { return true }
        return appKeyWindow(pid).map { CFEqual($0, w) } ?? false
    }
    for _ in 0..<25 {
        if back() { return true }
        CFRunLoopRunInMode(.defaultMode, 0.02, true)
    }
    return back()
}

struct JobLook {
    let title: String
    let top: NSColor
    let bottom: NSColor

    private static let hues: [(Int, Int)] = [
        (0x6BB5F7, 0x1F70D9), (0xFF9A76, 0xE2502F), (0x7ED9A0, 0x1E9458), (0xC39BFF, 0x7A45E0),
        (0xFFC24D, 0xB06C00), (0xFF93C4, 0xDB3E86), (0x6FDCDD, 0x118E98), (0xA9B4C6, 0x55637A),
    ]
    static var current: JobLook?

    static func color(_ hex: Int) -> NSColor {
        NSColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
    }

    init(title: String, index: Int) {
        let (a, b) = Self.hues[((index % Self.hues.count) + Self.hues.count) % Self.hues.count]
        self.title = String(title.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces).prefix(24))
        top = Self.color(a)
        bottom = Self.color(b)
    }

    static var paint: JobLook { current ?? JobLook(title: "", index: 0) }
}

func lettering(_ text: String, size: CGFloat, weight: NSFont.Weight, color: NSColor) -> NSAttributedString {
    let style = NSMutableParagraphStyle()
    style.lineBreakMode = .byWordWrapping
    style.lineBreakStrategy = .hangulWordPriority
    style.lineSpacing = 1.5
    return NSAttributedString(string: text, attributes: [.font: NSFont.systemFont(ofSize: size, weight: weight), .foregroundColor: color, .paragraphStyle: style])
}

final class CardLayer: CALayer {
    private(set) var size: CGSize = .zero

    init(_ text: NSAttributedString, width: CGFloat, fill: CGColor, pad: CGSize, radius: CGFloat) {
        super.init()
        let scale = NSScreen.screens.map(\.backingScaleFactor).max() ?? 2
        let fit = text.boundingRect(with: CGSize(width: width, height: 400), options: [.usesLineFragmentOrigin, .usesFontLeading])
        let inner = CGSize(width: ceil(fit.width) + 1, height: ceil(fit.height))
        size = CGSize(width: inner.width + 2 * pad.width, height: inner.height + 2 * pad.height)
        bounds = CGRect(origin: .zero, size: size)
        backgroundColor = fill
        cornerRadius = min(radius, size.height / 2)
        cornerCurve = .continuous
        shadowColor = NSColor.black.cgColor
        shadowOpacity = 0.24
        shadowRadius = 7
        shadowOffset = CGSize(width: 0, height: -2)
        shadowPath = CGPath(roundedRect: bounds, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)
        let words = CATextLayer()
        words.string = text
        words.isWrapped = true
        words.contentsScale = scale
        words.frame = CGRect(x: pad.width, y: pad.height, width: inner.width, height: inner.height)
        addSublayer(words)
        contentsScale = scale
    }
    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { nil }
}

final class PointerLayer: CALayer {
    static let box = CGSize(width: 32, height: 32)
    static let tip = CGPoint(x: 6, y: 26)
    private let body = CAGradientLayer()
    private let rim = CAShapeLayer()
    private let ripple = CAShapeLayer()

    override init() {
        super.init()
        bounds = CGRect(origin: .zero, size: Self.box)
        anchorPoint = CGPoint(x: Self.tip.x / Self.box.width, y: Self.tip.y / Self.box.height)
        contentsScale = NSScreen.main?.backingScaleFactor ?? 2
        let path = Self.arrow()
        let r: CGFloat = 15
        ripple.path = CGPath(ellipseIn: CGRect(x: -r, y: -r, width: 2 * r, height: 2 * r), transform: nil)
        ripple.position = Self.tip
        ripple.lineWidth = 1.25
        ripple.opacity = 0
        addSublayer(ripple)
        shadowPath = path
        shadowColor = NSColor.black.cgColor
        shadowOpacity = 0.32
        shadowRadius = 3.5
        shadowOffset = CGSize(width: 0, height: -1.5)
        body.frame = bounds
        body.startPoint = CGPoint(x: 0.3, y: 1)
        body.endPoint = CGPoint(x: 0.6, y: 0)
        let mask = CAShapeLayer()
        mask.path = path
        body.mask = mask
        addSublayer(body)
        rim.path = path
        rim.fillColor = nil
        rim.strokeColor = NSColor.white.cgColor
        rim.lineWidth = 1.5
        rim.lineJoin = .round
        addSublayer(rim)
        for l in [body, rim, ripple, mask] as [CALayer] { l.contentsScale = contentsScale }
        dress()
    }

    func dress() {
        let look = JobLook.paint
        let middle = look.top.blended(withFraction: 0.5, of: look.bottom) ?? look.bottom
        ripple.fillColor = middle.withAlphaComponent(0.20).cgColor
        ripple.strokeColor = middle.withAlphaComponent(0.55).cgColor
        body.colors = [look.top.cgColor, look.bottom.cgColor]
    }

    private var tag: CALayer?
    private var tagSize: CGSize = .zero

    func label(_ title: String, _ words: String) {
        tag?.removeFromSuperlayer()
        tag = nil
        tagSize = .zero
        guard !title.isEmpty || !words.isEmpty else { return }
        let look = JobLook.paint
        let box = CALayer()
        var cards: [CardLayer] = []
        if !title.isEmpty {
            cards.append(CardLayer(lettering(title, size: 11.5, weight: .semibold, color: .white), width: 180, fill: look.bottom.cgColor, pad: CGSize(width: 9, height: 4), radius: 11))
        }
        if !words.isEmpty {
            cards.append(CardLayer(lettering(words, size: 12.5, weight: .medium, color: NSColor(white: 0.1, alpha: 1)), width: 220, fill: NSColor.white.cgColor, pad: CGSize(width: 11, height: 7), radius: 12))
        }
        let gap: CGFloat = 4
        tagSize = CGSize(width: cards.map(\.size.width).max() ?? 0, height: cards.map(\.size.height).reduce(0, +) + gap * CGFloat(cards.count - 1))
        var y = tagSize.height
        for card in cards {
            y -= card.size.height
            card.anchorPoint = .zero
            card.position = CGPoint(x: 0, y: y)
            y -= gap
            box.addSublayer(card)
        }
        box.bounds = CGRect(origin: .zero, size: tagSize)
        tag = box
        addSublayer(box)
        lean(left: leansLeft, up: leansUp)
    }

    private var leansLeft = false, leansUp = false

    func fits(at p: CGPoint, in area: CGSize) {
        lean(left: p.x + 22 + tagSize.width > area.width - 6 && p.x - 14 - tagSize.width > 0, up: p.y - 24 - tagSize.height < 6)
    }

    private func lean(left: Bool, up: Bool) {
        leansLeft = left; leansUp = up
        guard let tag else { return }
        for card in tag.sublayers ?? [] { card.position.x = left ? tagSize.width - card.bounds.width : 0 }
        tag.anchorPoint = CGPoint(x: left ? 1 : 0, y: up ? 0 : 1)
        tag.position = CGPoint(x: Self.tip.x + (left ? -6 : 16), y: Self.tip.y + (up ? 10 : -20))
    }

    override init(layer: Any) { super.init(layer: layer) }
    required init?(coder: NSCoder) { nil }

    static func arrow() -> CGPath {
        let t = tip
        let pts: [(CGPoint, CGFloat)] = [
            (t, 1.8),
            (CGPoint(x: t.x + 23, y: t.y - 8), 2.5),
            (CGPoint(x: t.x + 10.4, y: t.y - 10.4), 1.4),
            (CGPoint(x: t.x + 8, y: t.y - 23), 2.5),
        ]
        let p = CGMutablePath()
        let n = pts.count
        let start = CGPoint(x: (pts[n - 1].0.x + pts[0].0.x) / 2, y: (pts[n - 1].0.y + pts[0].0.y) / 2)
        p.move(to: start)
        for i in 0..<n { p.addArc(tangent1End: pts[i].0, tangent2End: pts[(i + 1) % n].0, radius: pts[i].1) }
        p.closeSubpath()
        return p
    }

    func press(after delay: CFTimeInterval = 0) {
        let at = convertTime(CACurrentMediaTime(), from: nil) + delay
        let dip = CAKeyframeAnimation(keyPath: "transform.scale")
        dip.values = [1, 0.84, 1.05, 1]
        dip.keyTimes = [0, 0.35, 0.72, 1]
        dip.duration = 0.28
        dip.beginTime = at
        dip.timingFunctions = [CAMediaTimingFunction(name: .easeOut), CAMediaTimingFunction(name: .easeInEaseOut), CAMediaTimingFunction(name: .easeOut)]
        add(dip, forKey: "press")
        let grow = CABasicAnimation(keyPath: "transform.scale")
        grow.fromValue = 0.3; grow.toValue = 1.0
        let fade = CAKeyframeAnimation(keyPath: "opacity")
        fade.values = [0, 1, 0]; fade.keyTimes = [0, 0.2, 1]
        let g = CAAnimationGroup()
        g.animations = [grow, fade]
        g.duration = 0.45
        g.beginTime = ripple.convertTime(CACurrentMediaTime(), from: nil) + delay + 0.06
        g.timingFunction = CAMediaTimingFunction(name: .easeOut)
        ripple.add(g, forKey: "ripple")
    }
}

var petHands = false
var shownApps: Set<pid_t> = []

func tellHands(_ fields: [String: Any]) {
    guard petHands else { return }
    writeLine(["event": "hand"].merging(fields) { a, _ in a })
}

func comeForward(_ pid: pid_t) -> Bool {
    guard let front = NSWorkspace.shared.frontmostApplication?.processIdentifier, front != pid else { return true }
    let t0 = nowMs()
    while CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown) < 1.5 {
        if callerGone() || nowMs() - t0 > 4000 { return false }
        usleep(100_000)
    }
    return giveFrontBack(to: pid, from: front)
}

func awaitQuiet(_ pid: pid_t) {
    guard shownApps.contains(pid) else { return }
    let t0 = nowMs()
    while userActive(in: pid), nowMs() - t0 < 5000, !callerGone() { usleep(100_000) }
}

final class VirtualCursor {
    static let shared = VirtualCursor()
    private let margin: CGFloat = 160
    private var panel: NSPanel?
    private var pointer: PointerLayer?
    private var hide: DispatchWorkItem?
    private let lock = NSLock()
    private var lastAt: CGPoint?
    private var lastWindow: CGWindowID?
    private var lastFrame: CGRect = .zero
    private var shown = false
    private var arrival: CFTimeInterval = 0
    private var words = ""
    private var follower: Timer?

    func say(_ text: String) {
        let clean = String(text.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces).prefix(90))
        DispatchQueue.main.async {
            guard clean != self.words else { return }
            self.words = clean
            self.relabel()
        }
    }

    private func relabel() {
        guard let ptr = pointer, let p = panel else { return }
        CATransaction.begin(); CATransaction.setDisableActions(true)
        ptr.dress()
        ptr.label(petHands ? "" : JobLook.current?.title ?? "", petHands ? "" : words)
        ptr.fits(at: ptr.position, in: p.frame.size)
        CATransaction.commit()
    }

    private func follow() {
        guard follower == nil else { return }
        let t = Timer(timeInterval: 0.12, repeats: true) { [weak self] _ in self?.track() }
        RunLoop.main.add(t, forMode: .common)
        follower = t
    }

    private func track() {
        guard let p = panel, p.isVisible else { follower?.invalidate(); follower = nil; return }
        lock.lock(); let id = lastWindow; lock.unlock()
        guard let id else { return }
        guard let now = windowOnScreen(id) else { hide?.cancel(); vanish(); return }
        guard now != lastFrame else { return }
        let shift = CGPoint(x: now.minX - lastFrame.minX, y: now.minY - lastFrame.minY)
        lock.lock(); if let at = lastAt { lastAt = CGPoint(x: at.x + shift.x, y: at.y + shift.y) }; lock.unlock()
        lastFrame = now
        p.setFrame(overlayFrame(now), display: false)
        p.order(.above, relativeTo: Int(id))
    }

    @discardableResult
    func show(at point: CGPoint, window: EventWindow?, click: Bool) -> TimeInterval {
        guard let w = window, shownAsIs(w), visible(w.id, at: point) else { return 0 }
        lock.lock()
        let from = shown && lastWindow == w.id ? lastAt : nil
        lastAt = point
        lastWindow = w.id
        shown = true
        lock.unlock()
        let travel = from.map { Self.travel(from: $0, to: point) } ?? 0
        tellHands(["x": Double(point.x), "y": Double(point.y), "ms": Int(travel * 1000), "press": click])
        DispatchQueue.main.async { self.place(point, over: w, from: from, travel: travel, click: click) }
        return travel
    }

    func lead(_ spot: (CGPoint, EventWindow?)?) {
        guard let (p, w) = spot else { return }
        show(at: p, window: w, click: false)
    }

    func press() {
        lock.lock(); let on = shown; lock.unlock()
        guard on else { return }
        tellHands(["press": true])
        DispatchQueue.main.async { self.pointer?.press(after: max(0, self.arrival - CACurrentMediaTime())); self.keepAlive() }
    }

    static func travel(from a: CGPoint, to b: CGPoint) -> TimeInterval {
        let d = hypot(b.x - a.x, b.y - a.y)
        return d < 2 ? 0 : min(0.21, 0.0411 * log2(1 + d / 100))
    }

    private func shownAsIs(_ w: EventWindow) -> Bool {
        guard let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], w.id) as? [[String: Any]], let d = info.first,
              (d[kCGWindowIsOnscreen as String] as? Bool) == true,
              let b = d[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { return false }
        return nearlySame(r, w.frame, 4)
    }

    private func visible(_ id: CGWindowID, at point: CGPoint) -> Bool {
        let me = getpid()
        let infos = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
        for d in infos where (d[kCGWindowLayer as String] as? Int) == 0 && (d[kCGWindowOwnerPID as String] as? Int32) != me {
            guard let b = d[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b),
                  r.contains(point) else { continue }
            return (d[kCGWindowNumber as String] as? Int).map { CGWindowID($0) } == id
        }
        return false
    }

    private func make() -> NSPanel {
        let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 10, height: 10), styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.ignoresMouseEvents = true
        p.isReleasedWhenClosed = false
        p.hidesOnDeactivate = false
        p.collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
        let v = NSView(frame: p.contentLayoutRect)
        v.wantsLayer = true
        v.autoresizingMask = [.width, .height]
        p.contentView = v
        let ptr = PointerLayer()
        ptr.opacity = 0
        v.layer?.addSublayer(ptr)
        pointer = ptr
        panel = p
        relabel()
        return p
    }

    private func overlayFrame(_ r: CGRect) -> NSRect {
        let primary = NSScreen.screens.first?.frame.height ?? CGDisplayBounds(CGMainDisplayID()).height
        return NSRect(x: r.minX - margin, y: primary - r.maxY - margin, width: r.width + 2 * margin, height: r.height + 2 * margin)
    }

    private func local(_ g: CGPoint, in r: CGRect) -> CGPoint {
        CGPoint(x: g.x - r.minX + margin, y: r.maxY + margin - g.y)
    }

    private func place(_ point: CGPoint, over w: EventWindow, from: CGPoint?, travel: TimeInterval, click: Bool) {
        let p = panel ?? make()
        panel = p
        guard let ptr = pointer else { return }
        if lastFrame != w.frame || !p.isVisible {
            CATransaction.begin(); CATransaction.setDisableActions(true)
            p.setFrame(overlayFrame(w.frame), display: false)
            if let f = from { ptr.position = local(f, in: w.frame) }
            CATransaction.commit()
            lastFrame = w.frame
        }
        p.order(.above, relativeTo: Int(w.id))
        follow()
        let to = local(point, in: w.frame)
        CATransaction.begin(); CATransaction.setDisableActions(true)
        ptr.fits(at: to, in: p.frame.size)
        CATransaction.commit()
        arrival = CACurrentMediaTime() + travel
        CATransaction.begin(); CATransaction.setDisableActions(true)
        if ptr.opacity < 0.5 || from == nil {
            ptr.removeAllAnimations()
            ptr.position = to
            ptr.opacity = 1
            let drift = CABasicAnimation(keyPath: "position")
            drift.fromValue = NSValue(point: CGPoint(x: to.x + 14, y: to.y - 14))
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = 0
            let grow = CABasicAnimation(keyPath: "transform.scale")
            grow.fromValue = 0.7
            let g = CAAnimationGroup()
            g.animations = [drift, fade, grow]
            g.duration = 0.09
            g.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.3, 1)
            ptr.add(g, forKey: "appear")
            ptr.transform = CATransform3DIdentity
            CATransaction.commit()
            arrival = CACurrentMediaTime() + g.duration
            if click { ptr.press(after: g.duration) }
            keepAlive()
            return
        }
        let start = (ptr.presentation() ?? ptr).position
        ptr.position = to
        ptr.removeAnimation(forKey: "appear")
        if travel > 0 {
            let dx = to.x - start.x, dy = to.y - start.y
            let d = max(1, hypot(dx, dy))
            let bend = min(48, d * 0.12)
            let control = CGPoint(x: (start.x + to.x) / 2 - dy / d * bend, y: (start.y + to.y) / 2 + dx / d * bend)
            let path = CGMutablePath()
            path.move(to: start)
            path.addQuadCurve(to: to, control: control)
            let glide = CAKeyframeAnimation(keyPath: "position")
            glide.path = path
            glide.duration = travel
            glide.calculationMode = .linear
            glide.timingFunction = CAMediaTimingFunction(controlPoints: 1.0 / 3, 1, 2.0 / 3, 1)
            ptr.add(glide, forKey: "glide")
        }
        CATransaction.commit()
        if click { ptr.press(after: travel) }
        keepAlive()
    }

    private func vanish() {
        guard let p = panel, let ptr = pointer else { return }
        lock.lock(); shown = false; lock.unlock()
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.3)
        CATransaction.setCompletionBlock { if ptr.opacity == 0 { p.orderOut(nil) } }
        ptr.opacity = 0
        ptr.transform = CATransform3DMakeScale(0.85, 0.85, 1)
        CATransaction.commit()
    }

    private func keepAlive() {
        hide?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.vanish() }
        hide = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (JobLook.current != nil && !petHands ? 90 : 3), execute: work)
    }
}

func windowOnScreen(_ id: CGWindowID) -> CGRect? {
    guard let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]], let d = info.first,
          (d[kCGWindowIsOnscreen as String] as? Bool) == true, let b = d[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: b)
}

struct Mark {
    enum Kind: String { case circle, box, underline, highlight, arrow, note }
    let kind: Kind
    let area: CGRect
    let text: String
    let element: AXUIElement?
}

final class Board {
    static let shared = Board()
    private var panel: NSPanel?
    private var window: EventWindow?
    private var marks: [Mark] = []
    private var ends = 0.0
    private var timer: Timer?
    private var checking = false
    private var generation = 0

    func show(_ marks: [Mark], over window: EventWindow, seconds: Double) {
        DispatchQueue.main.async {
            self.generation += 1
            self.marks = marks
            self.window = window
            self.ends = nowMs() + seconds * 1000
            self.draw(animated: true)
            guard self.timer == nil else { return }
            let t = Timer(timeInterval: 0.15, repeats: true) { [weak self] _ in self?.track() }
            RunLoop.main.add(t, forMode: .common)
            self.timer = t
        }
    }

    func clear(fixedOnly: Bool = false) {
        DispatchQueue.main.async {
            guard self.panel != nil, !fixedOnly || self.marks.contains(where: { $0.element == nil }) else { return }
            self.wipe()
        }
    }

    private func wipe() {
        generation += 1
        timer?.invalidate(); timer = nil
        marks = []; window = nil
        guard let p = panel else { return }
        panel = nil
        NSAnimationContext.runAnimationGroup({ $0.duration = 0.22; p.animator().alphaValue = 0 }, completionHandler: { p.orderOut(nil) })
    }

    private func track() {
        guard let w = window, nowMs() < ends, let now = windowOnScreen(w.id), sameSize(now.size, w.frame.size) else { return wipe() }
        let shift = CGPoint(x: now.minX - w.frame.minX, y: now.minY - w.frame.minY)
        if shift != .zero {
            window = EventWindow(id: w.id, frame: now)
            marks = marks.map { Mark(kind: $0.kind, area: $0.area.offsetBy(dx: shift.x, dy: shift.y), text: $0.text, element: $0.element) }
            draw(animated: false)
            return
        }
        panel?.order(.above, relativeTo: Int(w.id))
        guard !checking, marks.contains(where: { $0.element != nil }) else { return }
        checking = true
        let held = marks, turn = generation
        DispatchQueue.global(qos: .utility).async {
            let fresh = held.compactMap { m -> Mark? in
                guard let el = m.element else { return m }
                guard let f = visibleFrame(of: el, within: now) ?? axFrame(el), f.width > 0, f.height > 0, now.intersects(f) else { return nil }
                return Mark(kind: m.kind, area: f, text: m.text, element: el)
            }
            DispatchQueue.main.async {
                self.checking = false
                guard turn == self.generation else { return }
                if fresh.isEmpty { return self.wipe() }
                if fresh.count == held.count, zip(fresh, held).allSatisfy({ nearlySame($0.area, $1.area, 1) }) { return }
                self.marks = fresh
                self.draw(animated: false)
            }
        }
    }

    private func sameSize(_ a: CGSize, _ b: CGSize) -> Bool { abs(a.width - b.width) < 4 && abs(a.height - b.height) < 4 }

    private func draw(animated: Bool) {
        guard let w = window else { return }
        let primary = NSScreen.screens.first?.frame.height ?? CGDisplayBounds(CGMainDisplayID()).height
        let center = CGPoint(x: w.frame.midX, y: w.frame.midY)
        let displays = NSScreen.screens.map { s in CGRect(x: s.visibleFrame.minX, y: primary - s.visibleFrame.maxY, width: s.visibleFrame.width, height: s.visibleFrame.height) }
        let screen = displays.first { $0.contains(center) } ?? displays.first ?? w.frame
        let p = panel ?? {
            let p = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            p.isOpaque = false; p.backgroundColor = .clear; p.hasShadow = false
            p.ignoresMouseEvents = true; p.isReleasedWhenClosed = false; p.hidesOnDeactivate = false
            p.collectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
            let v = NSView(); v.wantsLayer = true
            p.contentView = v
            return p
        }()
        panel = p
        CATransaction.begin(); CATransaction.setDisableActions(true)
        p.setFrame(NSRect(x: screen.minX, y: primary - screen.maxY, width: screen.width, height: screen.height), display: false)
        guard let root = p.contentView?.layer else { CATransaction.commit(); return }
        root.sublayers?.forEach { $0.removeFromSuperlayer() }
        let flat = { (g: CGRect) in CGRect(x: g.minX - screen.minX, y: screen.maxY - g.maxY, width: g.width, height: g.height) }
        var taken = marks.map { reach($0.kind, flat($0.area)) }
        let look = JobLook.paint
        for (i, m) in marks.enumerated() {
            let area = flat(m.area)
            let delay = animated ? Double(i) * 0.35 : 0
            var card: CardLayer?
            if !m.text.isEmpty {
                let c = CardLayer(lettering(m.text, size: 14, weight: .semibold, color: .white), width: 260, fill: look.bottom.cgColor, pad: CGSize(width: 13, height: 9), radius: 13)
                let spot = place(c.size, by: m.kind == .arrow ? area : reach(m.kind, area).insetBy(dx: 6, dy: 6), in: root.bounds.insetBy(dx: 10, dy: 10), avoiding: taken, gap: m.kind == .arrow ? 54 : 16)
                c.anchorPoint = .zero
                c.position = spot.origin
                taken.append(spot.insetBy(dx: -6, dy: -6))
                card = c
            }
            if m.kind != .note { root.addSublayer(stroke(m.kind, area, from: card?.frame, look: look, delay: animated ? delay : nil)) }
            if let card {
                root.addSublayer(card)
                if animated { appear(card, delay + (m.kind == .note ? 0 : 0.25)) }
            }
        }
        CATransaction.commit()
        p.alphaValue = 1
        p.order(.above, relativeTo: Int(w.id))
    }

    func reach(_ kind: Mark.Kind, _ area: CGRect) -> CGRect {
        guard kind == .circle else { return area.insetBy(dx: -8, dy: -8) }
        let w = max(area.width + 28, 40), h = max(area.height + 26, 40)
        return CGRect(x: area.midX - w / 2, y: area.midY - h / 2, width: w, height: h).insetBy(dx: -7, dy: -7)
    }

    func place(_ size: CGSize, by area: CGRect, in room: CGRect, avoiding taken: [CGRect], gap: CGFloat) -> CGRect {
        let spots = [
            CGPoint(x: area.maxX + gap, y: area.midY - size.height / 2), CGPoint(x: area.midX - size.width / 2, y: area.minY - gap - size.height),
            CGPoint(x: area.midX - size.width / 2, y: area.maxY + gap), CGPoint(x: area.minX - gap - size.width, y: area.midY - size.height / 2),
            CGPoint(x: area.maxX + gap, y: area.minY - gap - size.height), CGPoint(x: area.minX - gap - size.width, y: area.minY - gap - size.height),
            CGPoint(x: area.maxX + gap, y: area.maxY + gap), CGPoint(x: area.minX - gap - size.width, y: area.maxY + gap),
        ]
        var best: (CGRect, CGFloat)?
        for s in spots {
            let r = CGRect(x: min(max(s.x, room.minX), room.maxX - size.width), y: min(max(s.y, room.minY), room.maxY - size.height), width: size.width, height: size.height)
            let covered = taken.reduce(CGFloat(0)) { let o = $1.intersection(r); return $0 + (o.isNull ? 0 : o.width * o.height) }
            if covered == 0 { return r }
            if best == nil || covered < best!.1 { best = (r, covered) }
        }
        return best!.0
    }

    private func appear(_ layer: CALayer, _ delay: Double) {
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0
        let grow = CASpringAnimation(keyPath: "transform.scale")
        grow.fromValue = 0.86; grow.damping = 16; grow.stiffness = 260
        let g = CAAnimationGroup()
        g.animations = [fade, grow]
        g.duration = 0.32
        g.beginTime = CACurrentMediaTime() + delay
        g.fillMode = .backwards
        layer.add(g, forKey: "appear")
    }

    private func stroke(_ kind: Mark.Kind, _ area: CGRect, from card: CGRect?, look: JobLook, delay: Double?) -> CALayer {
        let path = CGMutablePath()
        let around = area.insetBy(dx: -7, dy: -7)
        switch kind {
        case .circle:
            let ring = reach(.circle, area).insetBy(dx: 7, dy: 7)
            let turn = CGAffineTransform(translationX: ring.midX, y: ring.midY).rotated(by: -0.05)
            for i in 0...44 {
                let a = 2.2 - Double(i) / 44 * (2 * .pi + 0.35), grow = 1 + 0.045 * Double(i) / 44
                let q = CGPoint(x: cos(a) * ring.width / 2 * grow, y: sin(a) * ring.height / 2 * grow)
                i == 0 ? path.move(to: q, transform: turn) : path.addLine(to: q, transform: turn)
            }
        case .underline:
            path.move(to: CGPoint(x: area.minX, y: area.minY - 3))
            path.addQuadCurve(to: CGPoint(x: area.maxX, y: area.minY - 2), control: CGPoint(x: area.midX, y: area.minY - 7))
        case .arrow:
            let start = card.map { c in CGPoint(x: min(max(area.midX, c.minX + 14), c.maxX - 14), y: c.midY > area.midY ? c.minY : c.maxY) }
                .flatMap { s in card!.maxX < area.minX ? CGPoint(x: card!.maxX, y: card!.midY) : card!.minX > area.maxX ? CGPoint(x: card!.minX, y: card!.midY) : s }
                ?? CGPoint(x: area.maxX + 70, y: area.midY - 50)
            let end = CGPoint(x: min(max(start.x, area.minX - 5), area.maxX + 5), y: min(max(start.y, area.minY - 5), area.maxY + 5))
            let dx = end.x - start.x, dy = end.y - start.y, d = max(1, hypot(dx, dy))
            let control = CGPoint(x: (start.x + end.x) / 2 - dy / d * d * 0.18, y: (start.y + end.y) / 2 + dx / d * d * 0.18)
            path.move(to: start)
            path.addQuadCurve(to: end, control: control)
            let a = atan2(end.y - control.y, end.x - control.x)
            path.move(to: CGPoint(x: end.x - 13 * cos(a - 0.5), y: end.y - 13 * sin(a - 0.5)))
            path.addLine(to: end)
            path.addLine(to: CGPoint(x: end.x - 13 * cos(a + 0.5), y: end.y - 13 * sin(a + 0.5)))
        default:
            path.addRoundedRect(in: around, cornerWidth: min(10, around.height / 2), cornerHeight: min(10, around.height / 2))
        }
        let group = CALayer()
        for (width, color) in [(CGFloat(7), NSColor.white.withAlphaComponent(0.9)), (CGFloat(4), look.bottom)] {
            let line = CAShapeLayer()
            line.path = path
            line.fillColor = kind == .highlight && width == 4 ? look.top.withAlphaComponent(0.28).cgColor : nil
            line.strokeColor = kind == .highlight ? nil : color.cgColor
            line.lineWidth = width
            line.lineCap = .round
            line.lineJoin = .round
            if let delay {
                let draw = CABasicAnimation(keyPath: kind == .highlight ? "opacity" : "strokeEnd")
                draw.fromValue = 0
                draw.duration = 0.38
                draw.beginTime = CACurrentMediaTime() + delay
                draw.fillMode = .backwards
                draw.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                line.add(draw, forKey: "draw")
            }
            group.addSublayer(line)
        }
        return group
    }
}

func markUp(pid: pid_t, _ specs: [[String: Any]], seconds: Double) throws -> [String: Any] {
    guard !specs.isEmpty else { Board.shared.clear(); return ["marks": 0] }
    var marks: [Mark] = []
    var over: EventWindow?
    for spec in specs.prefix(8) {
        let name = spec["kind"] as? String ?? ""
        let (at, w) = try resolvePoint(spec, pid: pid, map: map)
        guard let w, windowOnScreen(w.id) != nil else { throw ActError.message("NOT_VISIBLE", "this window is not on the user's screen, so they would not see it") }
        over = w
        let el = (spec["ref"] as? String).flatMap { map.element($0) }
        var area = el.flatMap { visibleFrame(of: $0, within: w.frame) ?? axFrame($0) } ?? CGRect(x: at.x - 14, y: at.y - 14, width: 28, height: 28)
        if el == nil, let look = lastLook[pid], let dx = (spec["width"] as? NSNumber)?.doubleValue, let dy = (spec["height"] as? NSNumber)?.doubleValue {
            area = CGRect(x: at.x, y: at.y, width: dx * look.frame.width / Double(max(1, look.width)), height: dy * look.frame.height / Double(max(1, look.height)))
        }
        let text = String((spec["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(160))
        if name == "point" {
            VirtualCursor.shared.show(at: CGPoint(x: area.midX, y: area.midY), window: w, click: true)
            if !text.isEmpty { marks.append(Mark(kind: .note, area: area, text: text, element: el)) }
            continue
        }
        guard let kind = Mark.Kind(rawValue: name) else { throw ActError.message("BAD_MARK", "kind is point, circle, box, underline, highlight, arrow or note") }
        marks.append(Mark(kind: kind, area: area, text: text, element: el))
    }
    if let over, !marks.isEmpty { Board.shared.show(marks, over: over, seconds: min(60, max(2, seconds))) }
    return ["marks": specs.prefix(8).count]
}

func makeRoom(_ pid: pid_t, beside others: Set<pid_t>) {
    guard !others.isEmpty, let window = keyWindowElement(forPid: pid), let mine = axFrame(window) else { return }
    let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    let theirs = list.compactMap { d -> CGRect? in
        guard (d[kCGWindowLayer as String] as? Int) == 0, let p = d[kCGWindowOwnerPID as String] as? Int32, others.contains(p),
              let b = d[kCGWindowBounds as String] as? NSDictionary else { return nil }
        return CGRect(dictionaryRepresentation: b)
    }
    let covered = { (r: CGRect) in theirs.reduce(CGFloat(0)) { let o = $1.intersection(r); return $0 + (o.isNull ? 0 : o.width * o.height) } }
    guard covered(mine) > 0 else { return }
    let primary = NSScreen.screens.first?.frame.height ?? 0
    var best = (mine.origin, covered(mine))
    for s in NSScreen.screens where !s.localizedName.hasPrefix("Ondra") {
        let v = CGRect(x: s.visibleFrame.minX, y: primary - s.visibleFrame.maxY, width: s.visibleFrame.width, height: s.visibleFrame.height)
        guard mine.width <= v.width, mine.height <= v.height else { continue }
        for x in [v.minX + 12, v.midX - mine.width / 2, v.maxX - mine.width - 12] {
            for y in [v.minY + 12, v.midY - mine.height / 2, v.maxY - mine.height - 12] {
                let c = covered(CGRect(origin: CGPoint(x: x, y: y), size: mine.size))
                if c < best.1 - 1 { best = (CGPoint(x: x, y: y), c) }
            }
        }
    }
    guard best.0 != mine.origin else { return }
    var to = best.0
    if let v = AXValueCreate(.cgPoint, &to) { AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, v) }
    usleep(60_000)
}

var axNotifications = 0
var axFeedback = 0
var axTransition = 0
var settleObserver: (pid: pid_t, observer: AXObserver)?

func observer(for pid: pid_t) -> AXObserver? {
    if let s = settleObserver, s.pid == pid { return s.observer }
    if let s = settleObserver {
        CFRunLoopRemoveSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(s.observer), .defaultMode)
        settleObserver = nil
    }
    var obs: AXObserver?
    guard AXObserverCreate(pid, { _, _, name, _ in
        axNotifications += 1
        switch name as String {
        case kAXValueChangedNotification, kAXTitleChangedNotification, kAXSelectedTextChangedNotification,
             kAXSelectedChildrenChangedNotification, kAXSelectedRowsChangedNotification:
            axFeedback += 1
        default:
            axTransition += 1
        }
    }, &obs) == .success, let o = obs else { return nil }
    let app = AXUIElementCreateApplication(pid)
    for n in [kAXValueChangedNotification, kAXFocusedUIElementChangedNotification, kAXUIElementDestroyedNotification,
              kAXCreatedNotification, kAXSelectedTextChangedNotification, kAXTitleChangedNotification,
              kAXWindowCreatedNotification, kAXSelectedChildrenChangedNotification, kAXSelectedRowsChangedNotification,
              kAXRowCountChangedNotification, kAXMenuOpenedNotification, kAXLayoutChangedNotification,
              kAXFocusedWindowChangedNotification, kAXSheetCreatedNotification, kAXMenuClosedNotification,
              "AXLiveRegionChanged", "AXExpandedChanged", "AXLoadComplete", "AXElementBusyChanged"] {
        _ = AXObserverAddNotification(o, app, n as CFString, nil)
    }
    CFRunLoopAddSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(o), .defaultMode)
    settleObserver = (pid, o)
    return o
}

func settleFingerprint(_ pid: pid_t) -> [String] {
    let app = AXUIElementCreateApplication(pid)
    guard let v = axMany(app, [kAXFocusedWindowAttribute, kAXFocusedUIElementAttribute, kAXWindowsAttribute]) else { return [] }
    let win = v[0].value.flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
    let focus = v[1].value.flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
    var out = [win.map { String(CFHash($0)) } ?? "-", focus.map { String(CFHash($0)) } ?? "-", String((v[2].value as? [AnyObject])?.count ?? -1)]
    if let w = win, let wv = axMany(w, [kAXTitleAttribute, kAXChildrenAttribute]) {
        out.append(wv[0].value as? String ?? ""); out.append(String((wv[1].value as? [AnyObject])?.count ?? -1))
    }
    if let f = focus, !elementIsSecure(f) { out.append(String((axString(f, kAXValueAttribute) ?? "").prefix(200))) }
    return out
}

struct ControlFeedback {
    let element: AXUIElement
    let before: [String]

    static func state(_ element: AXUIElement) -> [String]? {
        guard let attrs = axMany(element, [kAXRoleAttribute, kAXTitleAttribute, kAXEnabledAttribute, kAXSelectedAttribute]),
              let role = attrs[0].value as? String,
              ["AXButton", "AXCheckBox", "AXRadioButton", "AXTab", "AXRow", "AXCell"].contains(role) else { return nil }
        return [role, attrs[1].value as? String ?? "", (attrs[2].value as? NSNumber)?.stringValue ?? "", (attrs[3].value as? NSNumber)?.stringValue ?? ""]
    }

    init?(_ action: [String: Any], map: AXMap) {
        guard action["kind"] as? String == "press-action", let ref = action["ref"] as? String,
              let el = map.element(ref), let state = Self.state(el) else { return nil }
        element = el
        before = state
    }

    func changed() -> [String]? {
        guard let now = Self.state(element), now.first == before.first, now != before else { return nil }
        return now
    }
}

func settle(pid: pid_t, long: Bool = false, control: ControlFeedback? = nil) -> Double {
    let t0 = nowMs()
    guard observer(for: pid) != nil else { usleep(long ? 300_000 : 60_000); return nowMs() - t0 }
    let start = axNotifications
    let update = long ? nil : control?.changed()
    var seen = start, last = t0
    var looks = settleFingerprint(pid), looksAt = t0, readAt = t0
    while !callerGone() {
        CFRunLoopRunInMode(.defaultMode, 0.005, true)
        var now = nowMs()
        if axNotifications != seen { seen = axNotifications; last = now }
        if now - readAt >= 30 {
            let p = settleFingerprint(pid)
            now = nowMs(); readAt = now
            if p != looks { looks = p; looksAt = now }
        }
        if !long, (update != nil || axFeedback > 0), axTransition == 0, !looks.isEmpty,
           now - last >= 20, now - looksAt >= 25, now - t0 < 60 {
            let revision = axNotifications
            let stable = settleFingerprint(pid) == looks && (update == nil || control?.changed() == update)
            CFRunLoopRunInMode(.defaultMode, 0, true)
            if stable && revision == axNotifications { break }
            last = nowMs()
        }
        let floor = long && axNotifications == start ? 300.0 : 30.0
        if now - t0 >= floor && now - last >= 30 && now - looksAt >= 60 { break }
        if now - t0 >= (long ? 2000 : 800) { break }
    }
    return nowMs() - t0
}

func windowsAndSheets(_ pid: pid_t) -> [AXUIElement] {
    appWindows(pid).flatMap { w in [w] + axChildren(w).filter { axString($0, kAXRoleAttribute) == "AXSheet" } }
}

func buttonNames(_ root: AXUIElement, limit: Int = 8) -> [String] {
    var out: [String] = []
    var stack = [(root, 0)], seen = 0
    while let (el, depth) = stack.popLast(), out.count < limit, seen < 400 {
        seen += 1
        guard let v = axMany(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXChildrenAttribute]) else { continue }
        let role = v[0].value as? String ?? ""
        if role == kAXButtonRole, !["AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"].contains(v[1].value as? String ?? ""),
           let name = [v[2].value as? String, v[3].value as? String].compactMap({ $0 }).first(where: { !$0.isEmpty }) {
            out.append(redacted(name))
        }
        if depth < 8 { stack.append(contentsOf: ((v[4].value as? [AXUIElement]) ?? []).reversed().map { ($0, depth + 1) }) }
    }
    return out
}

func openedWindows(_ pid: pid_t, before: [AXUIElement]) -> [[String: Any]] {
    windowsAndSheets(pid).filter { w in !before.contains { CFEqual($0, w) } }.prefix(4).compactMap { w in
        let role = axString(w, kAXRoleAttribute) ?? ""
        let sub = axString(w, kAXSubroleAttribute) ?? ""
        let title = redacted(axString(w, kAXTitleAttribute) ?? "")
        let buttons = buttonNames(w)
        guard !title.isEmpty || !buttons.isEmpty else { return nil }
        let kind = role == "AXSheet" ? "sheet" : ["AXDialog", "AXSystemDialog"].contains(sub) ? "dialog" : sub == "AXFloatingWindow" ? "panel" : "window"
        var out: [String: Any] = ["kind": kind, "buttons": buttons]
        if !title.isEmpty { out["title"] = title }
        return out
    }
}

func awaitChange(pid: pid_t, ms: Double) -> Bool {
    let t0 = nowMs()
    guard observer(for: pid) != nil else { usleep(UInt32(min(ms, 120) * 1000)); return false }
    let seen = axNotifications
    while axNotifications == seen && nowMs() - t0 < ms && !callerGone() { CFRunLoopRunInMode(.defaultMode, 0.01, true) }
    if axNotifications == seen { return false }
    axFeedback = 0
    _ = settle(pid: pid)
    return true
}

func appURL(_ name: String) -> URL? {
    let ws = NSWorkspace.shared
    if name.contains("/") || name.hasSuffix(".app") {
        let url = URL(fileURLWithPath: (name as NSString).expandingTildeInPath).standardizedFileURL
        if name.contains("/") || FileManager.default.fileExists(atPath: url.path) {
            return FileManager.default.fileExists(atPath: url.appendingPathComponent("Contents/Info.plist").path) ? url : nil
        }
    }
    if let u = ws.urlForApplication(withBundleIdentifier: name) { return u }
    if let u = runningAppByName(name) { return u }
    return findAppByName(name)
}

func runningAppByName(_ name: String) -> URL? {
    let want = name.lowercased().replacingOccurrences(of: ".app", with: "")
    return NSWorkspace.shared.runningApplications.first { app in
        guard app.activationPolicy == .regular, let url = app.bundleURL else { return false }
        return [app.localizedName, app.bundleIdentifier, url.deletingPathExtension().lastPathComponent]
            .contains { $0?.lowercased() == want }
    }?.bundleURL
}

func launchHidden(_ name: String, hide: Bool, completion: @escaping (pid_t?, String?) -> Void) {
    let ws = NSWorkspace.shared
    guard let appURL = appURL(name) else { completion(nil, "app not found"); return }
    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = false
    cfg.addsToRecentItems = false
    cfg.hides = hide
    ws.openApplication(at: appURL, configuration: cfg) { app, err in
        if let app = app { completion(app.processIdentifier, nil) }
        else { completion(nil, err?.localizedDescription ?? "launch failed") }
    }
}

struct HeldFrame { let window: AXUIElement; let origin: CGPoint; let size: CGSize; let id: CGWindowID }

func axPoint(_ el: AXUIElement, _ attr: String) -> CGPoint? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let val = v, CFGetTypeID(val) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    return AXValueGetValue(val as! AXValue, .cgPoint, &p) ? p : nil
}
func axSize(_ el: AXUIElement) -> CGSize? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &v) == .success, let val = v, CFGetTypeID(val) == AXValueGetTypeID() else { return nil }
    var s = CGSize.zero
    return AXValueGetValue(val as! AXValue, .cgSize, &s) ? s : nil
}

func cgBounds(_ id: CGWindowID) -> CGRect? {
    guard let info = (CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]])?.first,
          let b = info[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: b)
}

func frontWindowFrame() -> HeldFrame? {
    guard let front = NSWorkspace.shared.frontmostApplication else { return nil }
    let app = AXUIElementCreateApplication(front.processIdentifier)
    var w: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &w) == .success, let win = w, CFGetTypeID(win) == AXUIElementGetTypeID() else { return nil }
    let el = win as! AXUIElement
    guard let o = axPoint(el, kAXPositionAttribute), let s = axSize(el),
          let id = cgWindowID(pid: front.processIdentifier, frame: CGRect(origin: o, size: s), title: nil) else { return nil }
    return HeldFrame(window: el, origin: o, size: s, id: id)
}

func keepFrame(_ h: HeldFrame) {
    let moved = { () -> Bool in
        guard let o = axPoint(h.window, kAXPositionAttribute), let s = axSize(h.window) else { return false }
        return abs(o.x - h.origin.x) > 1 || abs(o.y - h.origin.y) > 1 || abs(s.width - h.size.width) > 1 || abs(s.height - h.size.height) > 1
    }
    let staged = { () -> Bool in
        guard let b = cgBounds(h.id) else { return true }
        return b.width < h.size.width * 0.6 && b.height < h.size.height * 0.6
    }
    for _ in 0..<15 {
        usleep(100_000)
        if staged() { return }
        if moved() {
            usleep(250_000)
            if staged() { return }
            var size = h.size, origin = h.origin
            if let sv = AXValueCreate(.cgSize, &size) { AXUIElementSetAttributeValue(h.window, kAXSizeAttribute as CFString, sv) }
            if let pv = AXValueCreate(.cgPoint, &origin) { AXUIElementSetAttributeValue(h.window, kAXPositionAttribute as CFString, pv) }
            if let sv = AXValueCreate(.cgSize, &size) { AXUIElementSetAttributeValue(h.window, kAXSizeAttribute as CFString, sv) }
            return
        }
    }
}

func findAppByName(_ name: String) -> URL? {
    let fm = FileManager.default
    let want = name.lowercased().replacingOccurrences(of: ".app", with: "")
    let home = fm.homeDirectoryForCurrentUser.path
    var dirs = ["/System/Applications", "/Applications", "/System/Applications/Utilities", "/Applications/Utilities",
                "\(home)/Applications"]
    for base in ["/Applications", "\(home)/Applications"] {
        for sub in (try? fm.contentsOfDirectory(atPath: base)) ?? [] where !sub.hasSuffix(".app") && !sub.hasPrefix(".") {
            var isDir: ObjCBool = false
            if fm.fileExists(atPath: "\(base)/\(sub)", isDirectory: &isDir), isDir.boolValue { dirs.append("\(base)/\(sub)") }
        }
    }
    let apps = dirs.flatMap { dir in ((try? fm.contentsOfDirectory(atPath: dir)) ?? []).filter { $0.hasSuffix(".app") }
        .map { URL(fileURLWithPath: dir).appendingPathComponent($0) } }
    if let hit = apps.first(where: { $0.deletingPathExtension().lastPathComponent.lowercased() == want }) { return hit }
    return apps.first { url in
        let info = infoPlist(url)
        return ([info["CFBundleName"] as? String, info["CFBundleDisplayName"] as? String] + localizedAppNames(url))
            .contains { $0?.lowercased() == want }
    }
}

func localizedAppNames(_ app: URL) -> [String?] {
    let res = app.appendingPathComponent("Contents/Resources")
    var langs: [String] = []
    for l in Locale.preferredLanguages {
        langs.append(l); langs.append(l.replacingOccurrences(of: "-", with: "_"))
        if let short = l.split(separator: "-").first { langs.append(String(short)) }
    }
    var tables: [[String: Any]] = langs.compactMap { NSDictionary(contentsOf: res.appendingPathComponent("\($0).lproj/InfoPlist.strings")) as? [String: Any] }
    if let loc = NSDictionary(contentsOf: res.appendingPathComponent("InfoPlist.loctable")) as? [String: Any] {
        tables += langs.compactMap { loc[$0] as? [String: Any] }
    }
    return tables.flatMap { [$0["CFBundleDisplayName"] as? String, $0["CFBundleName"] as? String] }
}

func dbgLog(_ m: String) {
    if ProcessInfo.processInfo.environment["ONDRA_CU_DEBUG"] != nil { FileHandle.standardError.write(redacted("cu: \(m)\n").data(using: .utf8)!) }
}

enum AppKind: String { case native, chromium, sandboxed, fallback }

func onlineDisplays() -> [CGDirectDisplayID] {
    var ids = [CGDirectDisplayID](repeating: 0, count: 32); var n: UInt32 = 0
    CGGetOnlineDisplayList(32, &ids, &n)
    return Array(ids.prefix(Int(n)))
}

final class Backdrop {
    static let shared = Backdrop()
    static let queue = DispatchQueue(label: "ondra.backdrop")
    static let serialBase: UInt32 = 0x4f440000
    static let heldSerial: UInt32 = serialBase + 0xff
    private var display: CGVirtualDisplay?
    private(set) var displayID: CGDirectDisplayID = 0
    private let conn: Int32
    private let copySpaces: (@convention(c) (Int32) -> Unmanaged<CFArray>)
    private let assignFn: (@convention(c) (Int32, pid_t, UInt64) -> Int32)

    private init() {
        let sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW)
        conn = unsafeBitCast(dlsym(sky, "SLSMainConnectionID"), to: (@convention(c) () -> Int32).self)()
        copySpaces = unsafeBitCast(dlsym(sky, "SLSCopyManagedDisplaySpaces"), to: (@convention(c) (Int32) -> Unmanaged<CFArray>).self)
        assignFn = unsafeBitCast(dlsym(sky, "SLSProcessAssignToSpace"), to: (@convention(c) (Int32, pid_t, UInt64) -> Int32).self)
    }

    func useHeldDisplay() -> Bool {
        guard let held = onlineDisplays().first(where: { Backdrop.isOurs($0) && CGDisplaySerialNumber($0) == Backdrop.heldSerial }),
              CGDisplayIsInMirrorSet(held) == 0, CGDisplayIsOnline(held) != 0 else { return false }
        displayID = held
        return spaceID != 0
    }

    @discardableResult func ensure(hold: Bool = false) -> Bool {
        if display != nil { return true }
        if !hold {
            if displayID != 0, onlineDisplays().contains(displayID) { return true }
            displayID = 0
            if let held = onlineDisplays().first(where: { Backdrop.isOurs($0) && CGDisplaySerialNumber($0) == Backdrop.heldSerial }) {
                displayID = held
                let t0 = nowMs()
                while spaceID == 0, nowMs() - t0 < 3000 { usleep(20_000) }
                dbgLog("display \(displayID) (the app's) shared, space \(spaceID)")
                return true
            }
        }
        let userModes = onlineDisplays().filter { !Backdrop.isOurs($0) }.compactMap { d in CGDisplayCopyDisplayMode(d).map { (d, $0) } }
        let taken = Set(onlineDisplays().filter(Backdrop.isOurs).map { CGDisplaySerialNumber($0) })
        var made: CGVirtualDisplay?
        let serials = hold ? [Backdrop.heldSerial] : (UInt32(0)..<8).map { Backdrop.serialBase + $0 }
        for serial in serials where !taken.contains(serial) {
            let d = CGVirtualDisplayDescriptor()
            d.queue = Backdrop.queue; d.name = "Ondra"
            d.maxPixelsWide = 1920; d.maxPixelsHigh = 1200
            d.sizeInMillimeters = CGSize(width: 480, height: 300)
            d.productID = 0x4f44; d.vendorID = 0x1234; d.serialNum = serial
            guard let v = CGVirtualDisplay(descriptor: d) else { continue }
            let st = CGVirtualDisplaySettings(); st.hiDPI = 0
            st.modes = [CGVirtualDisplayMode(width: 1920, height: 1200, refreshRate: 30)]
            if v.apply(st) { made = v; break }
        }
        guard let v = made else { dbgLog("display: create failed"); return false }
        let t1 = nowMs()
        while !onlineDisplays().contains(v.displayID), nowMs() - t1 < 2000 { usleep(10_000) }
        let changed = userModes.filter { CGDisplayCopyDisplayMode($0.0)?.ioDisplayModeID != $0.1.ioDisplayModeID }
        if CGDisplayIsInMirrorSet(v.displayID) != 0 || !changed.isEmpty {
            var cfg: CGDisplayConfigRef?
            CGBeginDisplayConfiguration(&cfg)
            for d in onlineDisplays() where d == v.displayID || CGDisplayMirrorsDisplay(d) == v.displayID {
                CGConfigureDisplayMirrorOfDisplay(cfg, d, kCGNullDirectDisplay)
            }
            for (d, mode) in changed { CGConfigureDisplayWithDisplayMode(cfg, d, mode, nil) }
            CGCompleteDisplayConfiguration(cfg, .permanently)
            dbgLog("display \(v.displayID) came up mirrored or changed a screen's mode; put back")
        }
        let screens = userDisplayBounds()
        var corner = CGPoint(x: screens.map(\.maxX).max()!, y: screens.map(\.minY).min()! - CGDisplayBounds(v.displayID).height)
        for other in onlineDisplays() where other != v.displayID && Backdrop.isOurs(other) && CGDisplayBounds(other).maxY <= corner.y + CGDisplayBounds(v.displayID).height {
            corner.x = max(corner.x, CGDisplayBounds(other).maxX)
        }
        if CGDisplayBounds(v.displayID).origin != corner {
            var cfg: CGDisplayConfigRef?
            CGBeginDisplayConfiguration(&cfg)
            CGConfigureDisplayOrigin(cfg, v.displayID, Int32(corner.x), Int32(corner.y))
            CGCompleteDisplayConfiguration(cfg, .permanently)
        }
        display = v; displayID = v.displayID
        let t0 = nowMs()
        while spaceID == 0, nowMs() - t0 < 3000 { usleep(20_000) }
        dbgLog("display \(displayID) up, space \(spaceID) after \(Int(nowMs() - t0))ms")
        return true
    }

    var spaceID: UInt64 {
        guard displayID != 0, let uuidRef = CGDisplayCreateUUIDFromDisplayID(displayID)?.takeRetainedValue(),
              let uuid = CFUUIDCreateString(nil, uuidRef) as String? else { return 0 }
        for s in copySpaces(conn).takeRetainedValue() as! [[String: Any]] where (s["Display Identifier"] as? String) == uuid {
            if let c = s["Current Space"] as? [String: Any], let id = c["id64"] as? UInt64 { return id }
        }
        return 0
    }

    @discardableResult func assign(_ pid: pid_t, to space: UInt64) -> Bool { assignFn(conn, pid, space) == 0 }

    static func isOurs(_ id: CGDirectDisplayID) -> Bool { CGDisplayVendorNumber(id) == 0x1234 && CGDisplayModelNumber(id) == 0x4f44 }

    func contains(_ frame: CGRect) -> Bool {
        guard displayID != 0 else { return false }
        return CGDisplayBounds(displayID).intersects(frame)
    }
}

func infoPlist(_ app: URL) -> [String: Any] {
    guard let d = try? Data(contentsOf: app.appendingPathComponent("Contents/Info.plist")),
          let p = try? PropertyListSerialization.propertyList(from: d, options: [], format: nil) as? [String: Any] else { return [:] }
    return p
}

func runCapturing(_ path: String, _ args: [String]) -> (out: Data, err: Data, status: Int32) {
    let p = Process(); p.executableURL = URL(fileURLWithPath: path); p.arguments = args
    let o = Pipe(), e = Pipe(); p.standardOutput = o; p.standardError = e
    do { try p.run() } catch { return (Data(), Data(), -1) }
    let od = o.fileHandleForReading.readDataToEndOfFile()
    let ed = e.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return (od, ed, p.terminationStatus)
}

struct SignFacts { var hardened = false, sandbox = false, disableLibVal = false, allowDyldEnv = false }

func signFacts(_ app: URL) -> SignFacts {
    var f = SignFacts()
    let flags = runCapturing("/usr/bin/codesign", ["--display", "--verbose=2", app.path])
    if let s = String(data: flags.err, encoding: .utf8), let r = s.range(of: "flags=0x") {
        let after = s[r.upperBound...]
        if let open = after.firstIndex(of: "("), let close = after[open...].firstIndex(of: ")") {
            f.hardened = after[after.index(after: open)..<close].contains("runtime")
        }
    }
    let ents = runCapturing("/usr/bin/codesign", ["-d", "--entitlements", "-", "--xml", app.path])
    if let p = try? PropertyListSerialization.propertyList(from: ents.out, options: [], format: nil) as? [String: Any] {
        f.sandbox = (p["com.apple.security.app-sandbox"] as? Bool) == true
        f.disableLibVal = (p["com.apple.security.cs.disable-library-validation"] as? Bool) == true
        f.allowDyldEnv = (p["com.apple.security.cs.allow-dyld-environment-variables"] as? Bool) == true
    }
    return f
}

func hasRendererHelper(_ app: URL) -> Bool {
    let fw = app.appendingPathComponent("Contents/Frameworks")
    guard let it = FileManager.default.enumerator(at: fw, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else { return false }
    for case let u as URL in it where u.pathExtension == "app" && u.lastPathComponent.contains("(Renderer)") { return true }
    return false
}

func templateApp(_ app: URL) -> URL? {
    guard let params = infoPlist(app)["LSTemplateApplicationParameters"] as? [String: Any],
          let bid = params["CFBundleIdentifier"] as? String,
          let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bid),
          Bundle(url: url)?.executablePath != nil else { return nil }
    return url
}

func detectKind(_ app: URL) -> AppKind {
    if app.path.hasPrefix("/System/") { return .fallback }
    let info = infoPlist(app)
    if info["UIDeviceFamily"] != nil || (info["LSRequiresIPhoneOS"] as? Bool) == true { return .fallback }
    if (info["LSTemplateApplication"] as? Bool) == true { return .fallback }
    let s = signFacts(app)
    if s.sandbox { return .sandboxed }
    if hasRendererHelper(app) { return .chromium }
    return .native
}

func guardEligible(_ app: URL) -> Bool {
    let f = signFacts(app)
    return f.hardened ? (f.allowDyldEnv && f.disableLibVal) : true
}

func guardDylibPath() -> String? {
    if let p = ProcessInfo.processInfo.environment["ONDRA_COMPUTER_HOST_GUARD"], FileManager.default.fileExists(atPath: p) { return p }
    let beside = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("ondra-bgguard.dylib")
    return FileManager.default.fileExists(atPath: beside.path) ? beside.path : nil
}

struct Copy { let url: URL; let exe: String; let plist: String; let origPlist: String }

func cacheAppsDir() -> URL {
    let override = ProcessInfo.processInfo.environment["ONDRA_CU_CACHE_DIR"].flatMap { $0.hasPrefix("/") ? $0 : nil }
    let base = override.map { URL(fileURLWithPath: $0, isDirectory: true) } ?? URL(fileURLWithPath: NSHomeDirectory())
        .appendingPathComponent("Library/Caches/dev.3xhaust.ondra/Applications", isDirectory: true)
    try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
    return base
}

func setBackgroundOnly(_ plist: String) {
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: plist)),
          var p = try? PropertyListSerialization.propertyList(from: d, options: [], format: nil) as? [String: Any] else { return }
    p.removeValue(forKey: "LSUIElement")
    p["LSBackgroundOnly"] = true
    if let out = try? PropertyListSerialization.data(fromPropertyList: p, format: .xml, options: 0) {
        try? out.write(to: URL(fileURLWithPath: plist))
    }
}

func buildCopy(_ app: URL, kind: AppKind) throws -> Copy {
    let fm = FileManager.default
    let copy = cacheAppsDir().appendingPathComponent(app.lastPathComponent)
    try? fm.removeItem(at: copy)
    let source = app
    let exeName = (infoPlist(source)["CFBundleExecutable"] as? String) ?? source.deletingPathExtension().lastPathComponent
    let contents = source.appendingPathComponent("Contents")
    let copyContents = copy.appendingPathComponent("Contents")
    if kind == .native {
        try fm.createDirectory(at: copyContents, withIntermediateDirectories: true)
        for entry in try fm.contentsOfDirectory(at: contents, includingPropertiesForKeys: nil, options: []) {
            if entry.lastPathComponent == "Info.plist" { continue }
            try fm.createSymbolicLink(at: copyContents.appendingPathComponent(entry.lastPathComponent), withDestinationURL: entry)
        }
        try fm.copyItem(at: contents.appendingPathComponent("Info.plist"), to: copyContents.appendingPathComponent("Info.plist"))
    } else {
        let cp = runCapturing("/bin/cp", ["-c", "-R", app.path, cacheAppsDir().path])
        if cp.status != 0 { throw ActError.message("COPY_FAILED", "could not clone the app") }
        let realExe = contents.appendingPathComponent("MacOS/\(exeName)").path
        let copyExe = copyContents.appendingPathComponent("MacOS/\(exeName)").path
        try? fm.removeItem(atPath: copyExe)
        if link(realExe, copyExe) != 0 { throw ActError.message("LINK_FAILED", "could not hard-link the executable") }
    }
    let plist = copyContents.appendingPathComponent("Info.plist").path
    let origPlist = contents.appendingPathComponent("Info.plist").path
    if kind == .native || kind == .chromium { setBackgroundOnly(plist) }
    return Copy(url: copy, exe: copyContents.appendingPathComponent("MacOS/\(exeName)").path, plist: plist, origPlist: origPlist)
}

private let csLib = dlopen("/System/Library/Frameworks/CoreServices.framework/CoreServices", RTLD_NOW)
private let asnForPid = unsafeBitCast(dlsym(csLib, "_LSASNCreateWithPid"), to: (@convention(c) (CFAllocator?, pid_t) -> Unmanaged<CFTypeRef>?).self)
private let lsInfoItem = unsafeBitCast(dlsym(csLib, "_LSCopyApplicationInformationItem"), to: (@convention(c) (Int32, CFTypeRef, CFString) -> Unmanaged<CFTypeRef>?).self)
private let sbCheck = unsafeBitCast(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "sandbox_check"), to: (@convention(c) (pid_t, UnsafePointer<CChar>?, Int32) -> Int32).self)

func checkedInType(_ pid: pid_t) -> String? {
    guard let asn = asnForPid(nil, pid)?.takeRetainedValue() else { return nil }
    return lsInfoItem(-2, asn, "ApplicationType" as CFString)?.takeRetainedValue() as? String
}

final class BgApp {
    let pid: pid_t
    let realURL: URL
    let copyURL: URL
    let kind: AppKind
    let guarded: Bool
    var cdpIn: Int32 = -1
    var cdpOut: Int32 = -1
    var cdpSeq = 0
    var cdpSession: String?
    var cdpFocusEmulated = false
    var cdpBuf = Data()
    init(pid: pid_t, realURL: URL, copyURL: URL, kind: AppKind, guarded: Bool) {
        self.pid = pid; self.realURL = realURL; self.copyURL = copyURL; self.kind = kind; self.guarded = guarded
    }
}

var bgApps: [pid_t: BgApp] = [:]
let bgLock = NSLock()
func isLaunchedReal(_ pid: pid_t) -> Bool { bgLock.lock(); defer { bgLock.unlock() }; return launchedApps.contains(pid) || offscreenApps.contains(pid) }
func isOffscreenApp(_ pid: pid_t) -> Bool { bgLock.lock(); defer { bgLock.unlock() }; return offscreenApps.contains(pid) }
func bgApp(_ pid: pid_t) -> BgApp? { bgLock.lock(); defer { bgLock.unlock() }; return bgApps[pid] }

func launchBackground(real: URL, copy: Copy, kind: AppKind, guardDylib: String?, isolated: Bool) -> BgApp? {
    let bd = Backdrop.shared
    if isolated {
        guard !callerGone(), bd.useHeldDisplay() else { return nil }
    } else {
        guard bd.ensure() else { return nil }
        reapOrphanCopies()
    }
    let initialDisplay = bd.displayID
    var env = ["HOME=\(NSHomeDirectory())", "USER=\(NSUserName())", "PATH=/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR=\(NSTemporaryDirectory())"]
    let guarded = guardDylib != nil
    if let g = guardDylib { env.append("DYLD_INSERT_LIBRARIES=\(g)"); env.append("ONDRA_CU_BACKDROP=\(bd.displayID)") }

    let disclaim = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim").map {
        unsafeBitCast($0, to: (@convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32).self)
    }
    var attr: posix_spawnattr_t?; posix_spawnattr_init(&attr)
    posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETSID | POSIX_SPAWN_START_SUSPENDED))
    _ = disclaim?(&attr, 1)
    let dbg = ProcessInfo.processInfo.environment["ONDRA_CU_DEBUG"] != nil
    let appErr = dbg ? NSTemporaryDirectory() + "cu-app.err" : "/dev/null"
    var fa: posix_spawn_file_actions_t?; posix_spawn_file_actions_init(&fa)
    posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0)
    posix_spawn_file_actions_addopen(&fa, 1, appErr, O_WRONLY | O_CREAT | O_TRUNC, 0o644)
    posix_spawn_file_actions_adddup2(&fa, 1, 2)

    var toApp: [Int32] = [-1, -1], fromApp: [Int32] = [-1, -1]
    var argv: [UnsafeMutablePointer<CChar>?] = [strdup(copy.exe)]
    if kind == .chromium {
        pipe(&toApp); pipe(&fromApp)
        posix_spawn_file_actions_adddup2(&fa, toApp[0], 3)
        posix_spawn_file_actions_adddup2(&fa, fromApp[1], 4)
        argv.append(strdup("--remote-debugging-pipe"))
    }
    argv.append(nil)
    let envp: [UnsafeMutablePointer<CChar>?] = env.map { strdup($0) } + [nil]

    let bgStage = copy.plist + ".bg", origStage = copy.plist + ".orig"
    let reverseSwap = kind == .sandboxed
    if reverseSwap {
        unlink(bgStage); try? FileManager.default.copyItem(atPath: copy.plist, toPath: bgStage); setBackgroundOnly(bgStage)
    }
    if kind != .native {
        unlink(origStage); try? FileManager.default.copyItem(atPath: copy.origPlist, toPath: origStage)
    }

    var pid: pid_t = 0
    let rc = posix_spawn(&pid, copy.exe, &fa, &attr, argv, envp)
    posix_spawn_file_actions_destroy(&fa); posix_spawnattr_destroy(&attr)
    if kind == .chromium { close(toApp[0]); close(fromApp[1]) }
    if dbg { FileHandle.standardError.write("cu: spawn rc=\(rc) pid=\(pid) exe=\(copy.exe)\n".data(using: .utf8)!) }
    guard rc == 0, pid > 0 else {
        if kind == .chromium { close(toApp[1]); close(fromApp[0]) }
        return nil
    }
    let space = bd.spaceID
    if isolated {
        guard !callerGone(), space != 0, bd.useHeldDisplay(), bd.displayID == initialDisplay, bd.spaceID == space,
              bd.assign(pid, to: space), !callerGone() else {
            kill(pid, SIGKILL)
            if kind == .chromium { close(toApp[1]); close(fromApp[0]) }
            return nil
        }
    } else { bd.assign(pid, to: space) }
    kill(pid, SIGCONT)

    let t0 = nowMs(); var swappedIn = !reverseSwap; var restored = kind == .native
    var checkinMs = 0.0
    while nowMs() - t0 < 8000 {
        if !swappedIn, sbCheck(pid, nil, 0) != 0 {
            kill(pid, SIGSTOP); _ = rename(bgStage, copy.plist); kill(pid, SIGCONT); swappedIn = true; dbgLog("swap: background plist in after \(Int(nowMs() - t0))ms")
        }
        if swappedIn, !restored, checkedInType(pid) != nil {
            kill(pid, SIGSTOP); _ = rename(origStage, copy.plist); kill(pid, SIGCONT); restored = true; checkinMs = nowMs() - t0; dbgLog("swap: checked in after \(Int(checkinMs))ms, real plist back")
        }
        var st: Int32 = 0
        if waitpid(pid, &st, WNOHANG) == pid {
            if dbg { FileHandle.standardError.write("cu: app exited early after \(Int(nowMs()-t0))ms exit=\((st>>8)&0xff) sig=\(st&0x7f) swappedIn=\(swappedIn) restored=\(restored)\n".data(using: .utf8)!) }
            if !restored, kind != .native { _ = rename(origStage, copy.plist) }
            if kind == .chromium { close(toApp[1]); close(fromApp[0]) }
            return nil
        }
        bd.assign(pid, to: space)
        if restored, onScreenWindows(pid) > 0, nowMs() - t0 - checkinMs > 400 { break }
        usleep(restored ? 20_000 : (swappedIn ? 200 : 20))
    }
    if !restored, kind != .native { _ = rename(origStage, copy.plist) }

    let app = BgApp(pid: pid, realURL: real, copyURL: copy.url, kind: kind, guarded: guarded)
    if kind == .chromium { app.cdpIn = toApp[1]; app.cdpOut = fromApp[0]; _ = fcntl(app.cdpOut, F_SETFL, O_NONBLOCK) }
    bgLock.lock(); bgApps[pid] = app; bgLock.unlock()
    return app
}

func cdpSend(_ app: BgApp, _ method: String, _ params: [String: Any], session: Bool = true) -> [String: Any]? {
    guard app.cdpIn >= 0 else { return nil }
    app.cdpSeq += 1
    let id = app.cdpSeq
    var msg: [String: Any] = ["id": id, "method": method, "params": params]
    if session, let s = app.cdpSession { msg["sessionId"] = s }
    guard var data = try? JSONSerialization.data(withJSONObject: msg) else { return nil }
    data.append(0)
    _ = data.withUnsafeBytes { write(app.cdpIn, $0.baseAddress, data.count) }
    let deadline = nowMs() + 3000
    var tmp = [UInt8](repeating: 0, count: 65536)
    while nowMs() < deadline {
        let n = read(app.cdpOut, &tmp, tmp.count)
        if n > 0 {
            app.cdpBuf.append(contentsOf: tmp[0..<n])
            while let i = app.cdpBuf.firstIndex(of: 0) {
                let chunk = app.cdpBuf[app.cdpBuf.startIndex..<i]
                app.cdpBuf.removeSubrange(app.cdpBuf.startIndex...i)
                if let obj = (try? JSONSerialization.jsonObject(with: chunk)) as? [String: Any], (obj["id"] as? Int) == id {
                    return obj
                }
            }
        } else { usleep(2000) }
    }
    return nil
}

func cdpEnsureAttached(_ app: BgApp) -> Bool {
    if app.cdpSession != nil { return true }
    guard let targets = cdpSend(app, "Target.getTargets", [:], session: false),
          let result = targets["result"] as? [String: Any],
          let infos = result["targetInfos"] as? [[String: Any]] else { return false }
    guard let page = infos.first(where: { ($0["type"] as? String) == "page" }),
          let tid = page["targetId"] as? String else { return false }
    guard let att = cdpSend(app, "Target.attachToTarget", ["targetId": tid, "flatten": true], session: false),
          let ar = att["result"] as? [String: Any], let sid = ar["sessionId"] as? String else { return false }
    app.cdpSession = sid
    _ = cdpSend(app, "Emulation.setFocusEmulationEnabled", ["enabled": true])
    app.cdpFocusEmulated = true
    return true
}

func cdpInsertText(_ app: BgApp, _ text: String) -> Bool {
    guard cdpEnsureAttached(app) else { return false }
    return cdpSend(app, "Input.insertText", ["text": text]) != nil
}

func cdpEnter(_ app: BgApp) -> Bool {
    guard cdpEnsureAttached(app) else { return false }
    let down: [String: Any] = ["type": "keyDown", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 36, "text": "\r"]
    let up: [String: Any] = ["type": "keyUp", "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 36]
    return cdpSend(app, "Input.dispatchKeyEvent", down) != nil && cdpSend(app, "Input.dispatchKeyEvent", up) != nil
}

func teardownCopy(_ copy: URL) {
    let lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
    var bundles = [copy]
    if let it = FileManager.default.enumerator(at: copy, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) {
        for case let u as URL in it where u.pathExtension == "app" { bundles.append(u) }
    }
    for b in bundles { _ = runCapturing(lsregister, ["-u", b.path]) }
    try? FileManager.default.removeItem(at: copy)
}

let quitGraceMs = 1200.0

func endProcesses(_ pids: [pid_t], alive: (pid_t) -> Bool) {
    var left = pids.filter(alive)
    guard !left.isEmpty else { return }
    for p in left { NSRunningApplication(processIdentifier: p)?.terminate(); kill(p, SIGTERM) }
    let t0 = nowMs()
    while !left.isEmpty, nowMs() - t0 < quitGraceMs { usleep(50_000); left = left.filter(alive) }
    guard !left.isEmpty else { return }
    dbgLog("end: \(left) did not quit in \(Int(quitGraceMs))ms, killing")
    for p in left { kill(p, SIGKILL) }
    let t1 = nowMs()
    while !left.isEmpty, nowMs() - t1 < 2000 { usleep(20_000); left = left.filter(alive) }
}

func childAlive(_ pid: pid_t) -> Bool {
    var st: Int32 = 0
    return waitpid(pid, &st, WNOHANG) == 0
}

func releaseBackground(_ pid: pid_t) { releaseBackgrounds([pid]) }

func releaseBackgrounds(_ pids: [pid_t]) {
    bgLock.lock()
    let apps = pids.compactMap { bgApps[$0] }
    var fds: [Int32] = []
    for app in apps {
        fds += [app.cdpIn, app.cdpOut].filter { $0 >= 0 }
        app.cdpIn = -1; app.cdpOut = -1
    }
    bgLock.unlock()
    guard !apps.isEmpty else { return }
    for fd in fds { close(fd) }
    let t0 = nowMs()
    endProcesses(apps.map(\.pid), alive: childAlive)
    bgLock.lock(); let gone = apps.filter { bgApps.removeValue(forKey: $0.pid) != nil }; bgLock.unlock()
    dbgLog("release: \(apps.map(\.pid)) ended after \(Int(nowMs() - t0))ms")
    for app in gone { teardownCopy(app.copyURL) }
    if !gone.isEmpty { dbgLog("release: copies cleaned up after \(Int(nowMs() - t0))ms") }
}

func releaseAllBackground() {
    bgLock.lock(); let pids = Array(bgApps.keys); let real = Array(launchedApps.union(offscreenApps)); bgLock.unlock()
    releaseBackgrounds(pids)
    DispatchQueue.concurrentPerform(iterations: real.count) { releaseReal(real[$0]) }
}

func execPath(_ pid: pid_t) -> String? {
    var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4 else { return nil }
    var buf = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, 3, &buf, &size, nil, 0) == 0, size > 4 else { return nil }
    var i = 4
    while i < size, buf[i] != 0 { i += 1 }
    return i > 4 ? String(decoding: buf[4..<i], as: UTF8.self) : nil
}

func copyDirs() -> [String] {
    let dir = cacheAppsDir()
    return Array(Set([dir.path, dir.resolvingSymlinksInPath().path].map { $0.hasSuffix("/") ? $0 : $0 + "/" }))
}

func isJobCopy(_ pid: pid_t) -> Bool {
    guard let exe = execPath(pid) else { return false }
    return copyDirs().contains { exe.hasPrefix($0) }
}

func isOrphanCopy(_ pid: pid_t, under dirs: [String]) -> Bool {
    var info = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
          info.pbi_ppid == 1, info.pbi_uid == getuid(), let exe = execPath(pid) else { return false }
    return dirs.contains { exe.hasPrefix($0) }
}

@discardableResult func reapOrphanCopies() -> Int {
    let dirs = copyDirs()
    let me = getpid()
    let orphans = allPids().filter { $0 != me && $0 > 1 && isOrphanCopy($0, under: dirs) }
    guard !orphans.isEmpty else { return 0 }
    dbgLog("orphans: \(orphans)")
    endProcesses(orphans) { isOrphanCopy($0, under: dirs) }
    return orphans.count
}

func releaseReal(_ pid: pid_t) {
    bgLock.lock(); let launched = launchedApps.remove(pid) != nil; offscreenApps.remove(pid); bgLock.unlock()
    guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return }
    if app.isActive { return }
    if launched {
        app.terminate()
        let t0 = nowMs()
        while !app.isTerminated, nowMs() - t0 < 3000 { usleep(50_000) }
        if app.isTerminated { return }
    }
    app.hide()
}

var offscreenApps: Set<pid_t> = []
var launchedApps: Set<pid_t> = []

func allPids() -> [pid_t] {
    let n = proc_listallpids(nil, 0)
    var buf = [pid_t](repeating: 0, count: Int(max(0, n)) + 128)
    let got = proc_listallpids(&buf, Int32(buf.count * MemoryLayout<pid_t>.size))
    return Array(buf.prefix(Int(max(0, got))))
}

func pidPath(_ pid: pid_t) -> String? {
    var b = [CChar](repeating: 0, count: 4096)
    return proc_pidpath(pid, &b, UInt32(b.count)) > 0 ? String(cString: b) : nil
}

func processArgs(_ pid: pid_t) -> [String] {
    var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4 else { return [] }
    var buf = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, 3, &buf, &size, nil, 0) == 0 else { return [] }
    let argc = Int(buf.withUnsafeBytes { $0.load(as: Int32.self) })
    var i = 4
    while i < size, buf[i] != 0 { i += 1 }
    while i < size, buf[i] == 0 { i += 1 }
    var args: [String] = []
    while args.count < argc, i < size {
        let start = i
        while i < size, buf[i] != 0 { i += 1 }
        args.append(String(decoding: buf[start..<i], as: UTF8.self)); i += 1
    }
    return args
}

func runningExecutable(_ app: URL) -> String? {
    let exe = (infoPlist(app)["LSTemplateApplication"] as? Bool) == true
        ? templateApp(app).flatMap { Bundle(url: $0)?.executablePath }
        : Bundle(url: app)?.executablePath
    return exe.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path }
}

final class LaunchCatcher {
    private let lock = NSLock()
    private var _caught: pid_t = 0
    private var stopped = false
    var caught: pid_t { lock.lock(); defer { lock.unlock() }; return _caught }

    init(exe: String, mentioning: String?, space: UInt64) {
        let known = Set(allPids())
        Thread.detachNewThread { [self] in
            var seen = known
            let t0 = nowMs()
            while nowMs() - t0 < 8000 {
                lock.lock(); let stop = stopped; lock.unlock()
                if stop { return }
                for p in allPids() where !seen.contains(p) {
                    guard let path = pidPath(p) else { continue }
                    if path == "/sbin/launchd" || path == "/usr/libexec/xpcproxy" { continue }
                    seen.insert(p)
                    guard URL(fileURLWithPath: path).resolvingSymlinksInPath().path == exe else { continue }
                    if let m = mentioning, !processArgs(p).contains(m) { continue }
                    kill(p, SIGSTOP); Backdrop.shared.assign(p, to: space); kill(p, SIGCONT)
                    lock.lock(); _caught = p; lock.unlock()
                    dbgLog("catcher: \(p) after \(Int(nowMs() - t0))ms, space \(space), windows \(layer0Windows(p).count)")
                    let c0 = nowMs()
                    while nowMs() - c0 < 3000, kill(p, 0) == 0 {
                        Backdrop.shared.assign(p, to: space)
                        if nowMs() - c0 > 600, layer0Windows(p).count > 0 { break }
                        usleep(20_000)
                    }
                    return
                }
                usleep(300)
            }
        }
    }
    func stop() { lock.lock(); stopped = true; lock.unlock() }
}

func layer0Windows(_ pid: pid_t) -> [CGRect] {
    ((CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? []).compactMap { w in
        guard (w[kCGWindowOwnerPID as String] as? Int32) == pid, (w[kCGWindowLayer as String] as? Int) == 0,
              let b = w[kCGWindowBounds as String] as? [String: CGFloat], let wd = b["Width"], let ht = b["Height"],
              wd > 1, ht > 1 else { return nil }
        return CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: wd, height: ht)
    }
}

func showOffscreen(_ pid: pid_t) -> Bool {
    let t0 = nowMs()
    var wins = layer0Windows(pid)
    while wins.isEmpty || !wins.allSatisfy({ Backdrop.shared.contains($0) }), nowMs() - t0 < 3000 {
        usleep(50_000); wins = layer0Windows(pid)
    }
    dbgLog("offscreen check \(pid) after \(Int(nowMs() - t0))ms: \(wins)")
    guard !wins.isEmpty, wins.allSatisfy({ Backdrop.shared.contains($0) }),
          let app = NSRunningApplication(processIdentifier: pid) else { return false }
    app.unhide()
    bgLock.lock(); offscreenApps.insert(pid); bgLock.unlock()
    return true
}

func rescueStrayWindows() {
    let main = CGDisplayBounds(CGMainDisplayID())
    let infos = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    var seen = Set<pid_t>()
    for w in infos {
        guard (w[kCGWindowLayer as String] as? Int) == 0,
              let owner = w[kCGWindowOwnerPID as String] as? pid_t, !seen.contains(owner),
              owner != getpid(),
              bgApp(owner) == nil, !isOffscreenApp(owner),
              let b = w[kCGWindowBounds as String] as? [String: CGFloat],
              let x = b["X"], let y = b["Y"], let wd = b["Width"], let ht = b["Height"] else { continue }
        let frame = CGRect(x: x, y: y, width: wd, height: ht)
        guard Backdrop.shared.contains(frame) else { continue }
        seen.insert(owner)
        let appEl = AXUIElementCreateApplication(owner)
        var winsRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &winsRef) == .success,
              let wins = winsRef as? [AXUIElement] else { continue }
        for win in wins {
            guard let f = axFrame(win), Backdrop.shared.contains(f) else { continue }
            var origin = CGPoint(x: main.midX - f.width / 2, y: main.midY - f.height / 2)
            if let pv = AXValueCreate(.cgPoint, &origin) { AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, pv) }
        }
    }
}

var shownFor: Set<pid_t> = []
let shownLock = NSLock()

func onScreenWindows(_ pid: pid_t) -> Int {
    ((CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? [])
        .filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }.count
}

func ensureDrawn(_ pid: pid_t) {
    guard let app = NSRunningApplication(processIdentifier: pid), app.isHidden else { return }
    shownLock.lock(); shownFor.insert(pid); shownLock.unlock()
    app.unhide()
    for _ in 0..<40 where onScreenWindows(pid) == 0 { usleep(25_000) }
    usleep(120_000)
}

func hideAgain(_ pid: pid_t) {
    shownLock.lock(); let was = shownFor.remove(pid) != nil; shownLock.unlock()
    guard was, let app = NSRunningApplication(processIdentifier: pid), !app.isActive else { return }
    app.hide()
}

func hideAllAgain() {
    shownLock.lock(); let pids = shownFor; shownLock.unlock()
    for pid in pids { hideAgain(pid) }
}

let map = AXMap()

struct ApprovalTarget {
    let pid: pid_t
    let window: AXUIElement
    let root: AXUIElement
}
struct PendingApproval {
    let id: String
    let target: ApprovalTarget
    let element: AXUIElement
    let action: [String: Any]
    let snapshot: String
}
var selectedTarget: ApprovalTarget?
var targetChoices: [String: ApprovalTarget] = [:]
var pendingApproval: PendingApproval?
var capturesRestricted = false

func appWindows(_ pid: pid_t) -> [AXUIElement] {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute as CFString, &value) == .success else { return [] }
    return value as? [AXUIElement] ?? []
}
func containsElement(_ root: AXUIElement, _ el: AXUIElement, depth: Int = 0) -> Bool {
    if CFEqual(root, el) { return true }
    return depth < 60 && axChildren(root).contains { containsElement($0, el, depth: depth + 1) }
}
func targetIsLive(_ target: ApprovalTarget) -> Bool {
    appWindows(target.pid).contains { CFEqual($0, target.window) } && containsElement(target.window, target.root)
}
func securityProcess(_ pid: pid_t) -> Bool {
    if bgApp(pid) != nil { return false }
    return NSRunningApplication(processIdentifier: pid)?.activationPolicy != .regular
}
func isDialogElement(_ el: AXUIElement) -> Bool {
    ["AXSheet", "AXDialog", "AXSystemDialog"].contains(axString(el, kAXRoleAttribute) ?? "") ||
        ["AXDialog", "AXSystemDialog"].contains(axString(el, kAXSubroleAttribute) ?? "") || axBool(el, kAXModalAttribute) == true
}
enum WindowSensitivity: Int { case ordinary, dialog, secure, unknown }
var secureWindows: [ApprovalTarget] = []
var secureFields: [(target: ApprovalTarget, element: AXUIElement, path: [Int])] = []

func elementPath(_ el: AXUIElement, in window: AXUIElement) -> [Int]? {
    var current = el
    var path: [Int] = []
    for _ in 0..<200 {
        if CFEqual(current, window) { return path.reversed() }
        guard let parent = axParent(current), let index = axChildren(parent).firstIndex(where: { CFEqual($0, current) }) else { return nil }
        path.append(index)
        current = parent
    }
    return nil
}
func wasSecureField(_ el: AXUIElement, pid: pid_t? = nil) -> Bool {
    var owner: pid_t = pid ?? 0
    if pid == nil, AXUIElementGetPid(el, &owner) != .success { return true }
    return secureFields.contains { field in
        field.target.pid == owner && (CFEqual(field.element, el) || elementPath(el, in: field.target.window) == field.path)
    }
}

func plainMainWindow(subrole: String?, modal: Bool?, minimizes: Bool, answers: Bool) -> Bool {
    subrole == "AXDialog" && modal == false && minimizes && !answers
}

func isPlainMainWindow(_ window: AXUIElement) -> Bool {
    func has(_ attr: String) -> Bool {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(window, attr as CFString, &value) == .success && value != nil
    }
    return plainMainWindow(subrole: axString(window, kAXSubroleAttribute), modal: axBool(window, kAXModalAttribute),
                           minimizes: has(kAXMinimizeButtonAttribute),
                           answers: has(kAXDefaultButtonAttribute) || has(kAXCancelButtonAttribute))
}

func windowSensitivity(pid: pid_t, window: AXUIElement) -> WindowSensitivity {
    secureWindows.removeAll { !targetIsLive($0) }
    secureFields.removeAll { !targetIsLive($0.target) }
    let remembered = secureWindows.contains(where: { $0.pid == pid && CFEqual($0.window, window) })
    var remaining = 20000
    func scan(_ el: AXUIElement, depth: Int) -> WindowSensitivity {
        let many = axMany(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXModalAttribute, kAXChildrenAttribute])
        guard remaining > 0, depth < 200, let role = many.map({ $0[0].value as? String }) ?? axString(el, kAXRoleAttribute) else { return .unknown }
        remaining -= 1
        let subrole = many.map { $0[1].value as? String } ?? axString(el, kAXSubroleAttribute)
        if isSecure(role: role, subrole: subrole) {
            if !secureWindows.contains(where: { $0.pid == pid && CFEqual($0.window, window) }) {
                secureWindows.append(ApprovalTarget(pid: pid, window: window, root: window))
            }
            capturesRestricted = true
            lastLook.removeAll()
            guard let path = elementPath(el, in: window) else { return .unknown }
            if !secureFields.contains(where: { $0.target.pid == pid && CFEqual($0.element, el) }) {
                secureFields.append((ApprovalTarget(pid: pid, window: window, root: window), el, path))
            }
            return .secure
        }
        let modal = many.map { ($0[2].value as? NSNumber)?.boolValue } ?? axBool(el, kAXModalAttribute)
        var result: WindowSensitivity = ["AXSheet", "AXDialog", "AXSystemDialog"].contains(role) ||
            ["AXDialog", "AXSystemDialog"].contains(subrole ?? "") || modal == true ? .dialog : .ordinary
        if depth == 0, result == .dialog, role == kAXWindowRole, isPlainMainWindow(el) { result = .ordinary }
        var children: CFTypeRef?
        var error: AXError
        if let m = many { children = m[3].value; error = m[3].error } else { error = AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &children) }
        guard error == .success || error == .noValue || error == .attributeUnsupported else { return .unknown }
        if error == .success, children != nil, !(children is [AXUIElement]) { return .unknown }
        for (_, child) in visibleChildren(el, role: role, children: (children as? [AXUIElement]) ?? []).kids {
            let next = scan(child, depth: depth + 1)
            if next.rawValue > result.rawValue { result = next }
        }
        return result
    }
    let result = scan(window, depth: 0)
    return result == .unknown ? .unknown : remembered ? .secure : result
}

func confirmationTree(_ tree: [String: Any]) -> [String: Any] {
    var result = tree
    result.removeValue(forKey: "focused")
    if let kids = tree["children"] as? [[String: Any]] { result["children"] = kids.map(confirmationTree) }
    return result
}
func approvalRoot(_ element: AXUIElement, window: AXUIElement) -> AXUIElement {
    var current: AXUIElement? = element
    for _ in 0..<200 {
        guard let el = current else { break }
        if CFEqual(el, window) || isDialogElement(el) { return el }
        current = axParent(el)
    }
    return window
}
func approvalSnapshot(_ target: ApprovalTarget, _ element: AXUIElement, _ action: [String: Any], _ tree: [String: Any]) -> String {
    if action["kind"] as? String != "fill-secret" {
        func subtree(_ node: [String: Any]) -> [String: Any]? {
            if let id = node["id"] as? String, let el = map.element(id), CFEqual(el, target.root) { return node }
            for child in node["children"] as? [[String: Any]] ?? [] { if let found = subtree(child) { return found } }
            return nil
        }
        return jsonLine(confirmationTree(subtree(tree) ?? tree))
    }
    var path: [[String: Any]] = []
    var current: AXUIElement? = element
    for _ in 0..<200 {
        guard let el = current else { break }
        path.append(["role": axString(el, kAXRoleAttribute) ?? "", "subrole": axString(el, kAXSubroleAttribute) ?? "",
                     "title": axString(el, kAXTitleAttribute) ?? "", "desc": axString(el, kAXDescriptionAttribute) ?? "",
                     "enabled": axBool(el, kAXEnabledAttribute) ?? true])
        if CFEqual(el, target.root) { break }
        current = axParent(el)
    }
    return jsonLine(["path": path])
}

func isolatedLiveTarget(_ pid: pid_t, _ frame: CGRect) -> Bool {
    let display = Backdrop.shared.displayID
    guard display != 0, bgApp(pid) != nil, Backdrop.isOurs(display), CGDisplayIsOnline(display) != 0,
          CGDisplayIsInMirrorSet(display) == 0, CGDisplayBounds(display).contains(frame),
          NSWorkspace.shared.frontmostApplication?.processIdentifier != pid else { return false }
    return !userDisplayBounds().contains { $0.intersects(frame) }
}

func drawnInPlace(_ pid: pid_t, _ frame: CGRect) -> Bool {
    let infos = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    return infos.contains { d in
        guard (d[kCGWindowOwnerPID as String] as? Int32) == pid, (d[kCGWindowLayer as String] as? Int) == 0,
              let b = d[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { return false }
        return nearlySame(r, frame)
    }
}

func awaitInPlace(_ pid: pid_t) {
    guard shownApps.contains(pid) else { return }
    let t0 = nowMs()
    while nowMs() - t0 < 1500, !callerGone() {
        if let f = keyWindowElement(forPid: pid).flatMap(axFrame), drawnInPlace(pid, f) { return }
        usleep(30_000)
    }
}

func liveTargetInPlace(_ pid: pid_t, _ frame: CGRect) -> Bool {
    if shownApps.contains(pid) { return userDisplayBounds().contains { $0.contains(frame) } && drawnInPlace(pid, frame) }
    return isolatedLiveTarget(pid, frame)
}

func showLivePress(_ pid: pid_t, _ ref: String) {
    guard shownApps.contains(pid), let (p, w) = try? resolvePoint(["ref": ref], pid: pid, map: map) else { return }
    VirtualCursor.shared.show(at: p, window: w, click: true)
}

final class LiveControl {
    let window: AXUIElement
    let pid: pid_t
    let frame: CGRect
    let feed: WindowFeed?
    var version = 0
    var vision = false
    var cue = -1
    var cueText: (AXUIElement, String)?
    var numberedTarget: (AXUIElement, CGRect)?
    var reading: NumberedReading?
    var nextReading: NextReading?
    var reused = false
    var ticket = ""
    var consumed = ""
    var inspectedAt = 0.0

    @available(macOS 14.0, *)
    init(pid: pid_t, window: AXUIElement, frame: CGRect, crop: CGRect, buttonOnly: Bool = false) {
        self.window = window
        self.pid = pid
        self.frame = frame
        feed = buttonOnly ? nil : WindowFeed(pid: pid, frame: frame, duration: 15, compareFrames: true, crop: crop)
    }

    func matches(_ pid: pid_t, _ current: AXUIElement) -> Bool {
        guard self.pid == pid, CFEqual(current, window), let f = axFrame(current),
              nearlySame(frame, f), liveTargetInPlace(pid, f), selectedTarget == nil, !capturesRestricted,
              NSRunningApplication(processIdentifier: pid)?.isHidden == false, !securityProcess(pid) else { return false }
        return true
    }

    func ready(_ pid: pid_t, _ token: String) -> Bool {
        guard !ticket.isEmpty, ticket == token, consumed != token, let current = keyWindowElement(forPid: pid), matches(pid, current),
              !callerGone(), nowMs() - inspectedAt < 650 else { return false }
        if let (label, text) = cueText {
            guard containsElement(window, label),
                  let values = axMany(label, [kAXRoleAttribute, kAXValueAttribute, kAXPositionAttribute, kAXSizeAttribute]),
                  values[0].value as? String == kAXStaticTextRole, values[1].value as? String == text,
                  let rect = frameFrom(values[2].value, values[3].value), !rect.isEmpty, frame.contains(rect) else { return false }
        }
        guard let feed else { return !vision }
        return feed.version > 0 && (!vision || feed.version == version)
    }
}

var liveControl: LiveControl?
var liveOnlyPID: pid_t?

func stopControl() {
    liveControl?.feed?.stop()
    liveControl = nil
}

final class NextReading: @unchecked Sendable {
    let rule: LiveReading
    let boxes: [CGRect]?
    private let lock = NSLock()
    private var result: (version: Int, choice: Int, reading: NumberedReading?)?

    init(_ rule: LiveReading, boxes: [CGRect]?) {
        self.rule = rule
        self.boxes = boxes
    }

    func start(_ feed: WindowFeed, version: Int, previous: NumberedReading?) {
        _ = feed.watch(version: version) { [weak self, weak feed] in
            guard let self, let feed else { return }
            DispatchQueue.global(qos: .userInitiated).async {
                autoreleasepool {
                    let next = feed.version
                    guard next > version, let (_, buffer, _) = feed.current(after: 0), next == feed.version else { return }
                    let reader = CueReader(buffer, crop: feed.crop, rule: self.rule, boxes: self.boxes)
                    reader.previous = previous
                    guard let choice = reader.run(timeout: 0.4, cancelled: { next != feed.version || callerGone() }),
                          next == feed.version else { return }
                    self.lock.withLock { self.result = (next, choice, reader.reading) }
                }
            }
        }
    }

    func take(_ version: Int) -> (choice: Int, reading: NumberedReading?)? {
        lock.withLock {
            guard let result, result.version == version else { return nil }
            return (result.choice, result.reading)
        }
    }
}

struct RegionMarks {
    let boxes: [CGRect]
    let background: Int
    let values: [Int]

    init?(_ buffer: CVPixelBuffer, crop: CGRect, boxes: [CGRect]) {
        guard crop == crop.integral, !boxes.isEmpty, boxes.count <= 24,
              boxes.allSatisfy({ !$0.isEmpty && crop.contains($0.integral) }),
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
              crop.minX >= 0, crop.minY >= 0, Int(crop.maxX) <= CVPixelBufferGetWidth(buffer),
              Int(crop.maxY) <= CVPixelBufferGetHeight(buffer),
              CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return nil }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        guard stride >= Int(crop.maxX) * 4 else { return nil }
        let areas = boxes.map(\.integral)
        let order = areas.indices.sorted { areas[$0].minX < areas[$1].minX }
        var signatures = areas.map { _ in Hasher() }, rest = Hasher()
        for y in Int(crop.minY)..<Int(crop.maxY) {
            let line = base + y * stride
            var x = Int(crop.minX)
            for i in order where Int(areas[i].minY) <= y && y < Int(areas[i].maxY) {
                let left = Int(areas[i].minX), right = Int(areas[i].maxX)
                guard left >= x else { return nil }
                if left > x { rest.combine(bytes: UnsafeRawBufferPointer(start: line + x * 4, count: (left - x) * 4)) }
                signatures[i].combine(bytes: UnsafeRawBufferPointer(start: line + left * 4, count: (right - left) * 4))
                x = right
            }
            if x < Int(crop.maxX) {
                rest.combine(bytes: UnsafeRawBufferPointer(start: line + x * 4, count: (Int(crop.maxX) - x) * 4))
            }
        }
        self.boxes = boxes
        background = rest.finalize()
        values = signatures.map { $0.finalize() }
    }

    func region(since old: RegionMarks) -> CGRect? {
        guard boxes == old.boxes, background == old.background else { return nil }
        var area = CGRect.null
        for i in boxes.indices where values[i] != old.values[i] { area = area.union(boxes[i].integral) }
        guard !area.isNull, boxes.allSatisfy({ area.intersection($0).isEmpty || area.contains($0) }) else { return nil }
        return area
    }
}

struct NumberedReading {
    let rule: LiveReading
    let marks: RegionMarks
    let statuses: [Int]
}

enum LiveReading: Equatable {
    case labels([String])
    case meter([Double], String)
    case row([String], [String], String?)
    case numbered([String], [String])

    init?(labels: [String]?, meter: [String: Any]?, row: [String: Any]? = nil) {
        if let row {
            guard labels == nil, meter == nil, let names = row["labels"] as? [String], (2...24).contains(names.count),
                  Set(names).count == names.count else { return nil }
            if row["numbered"] as? Bool == true {
                guard row.count == 4, let match = row["match"] as? String, let others = row["others"] as? [String],
                      (1...11).contains(others.count), names.allSatisfy({ $0.range(of: #"^[0-9]{1,6}$"#, options: .regularExpression) != nil }) else { return nil }
                let words = [match] + others
                guard Set(words).count == words.count, words.allSatisfy({ $0.range(of: #"^[A-Za-z]{1,24}$"#, options: .regularExpression) != nil }) else { return nil }
                self = .numbered(names, words)
            } else if let color = row["highlight"] as? String {
                guard row.count == 2, ["blue", "red", "green", "yellow"].contains(color) else { return nil }
                self = .row(names, [], color)
            } else {
                guard let match = row["match"] as? String, let others = row["others"] as? [String], (1...11).contains(others.count) else { return nil }
                let states = [match] + others
                guard Set(states).count == states.count, Set(states).isDisjoint(with: names) else { return nil }
                self = .row(names, states, nil)
            }
        } else if let labels {
            guard meter == nil, !labels.isEmpty, labels.count <= 24, Set(labels).count == labels.count else { return nil }
            self = .labels(labels)
        } else {
            guard let cuts = meter?["cuts"] as? [Double], !cuts.isEmpty, cuts.count < 24,
                  cuts.allSatisfy({ $0.isFinite }), zip(cuts, cuts.dropFirst()).allSatisfy({ $0 < $1 }) else { return nil }
            var boundaries = cuts
            if let values = meter?["equalBelow"] {
                guard let flags = values as? [Bool], flags.count == cuts.count else { return nil }
                boundaries = zip(cuts, flags).map { $1 ? $0.nextUp : $0 }
                guard boundaries.allSatisfy({ $0.isFinite }), zip(boundaries, boundaries.dropFirst()).allSatisfy({ $0 < $1 }) else { return nil }
            }
            self = .meter(boundaries, meter?["unit"] as? String ?? "")
        }
    }

    var korean: Bool {
        let words: [String]
        switch self {
        case .numbered: return false
        case .labels(let labels): words = labels
        case .meter(_, let unit): words = [unit]
        case .row(let labels, let states, _): words = labels + states
        }
        return words.contains { text in text.unicodeScalars.contains { (0xac00...0xd7a3).contains($0.value) } }
    }

    func numberedStatuses(_ lines: [(String, Float, CGRect)], boxes: [CGRect]?, crop: CGRect, known: [Int]? = nil) -> [Int]? {
        guard case .numbered(let labels, let states) = self else { return nil }
        var statuses = known ?? Array(repeating: -1, count: labels.count)
        for (text, confidence, rect) in lines {
            let prefix = text.prefix { $0.isASCII && $0.isNumber }
            let index: Int
            let body: String
            if let boxes {
                let bounds = CueReader.imageBox(rect, in: crop)
                let hits = boxes.indices.filter { boxes[$0].contains(CGPoint(x: bounds.midX, y: bounds.midY)) }
                if hits.isEmpty, !states.contains(where: { text.contains($0) }) { continue }
                guard hits.count == 1, let target = hits.first else { return nil }
                index = target
                let label = labels[index]
                let raw = text.prefix(label.count)
                let corrected = raw.map { ["S": "5", "O": "0", "I": "1", "l": "1"][String($0)] ?? String($0) }.joined()
                guard corrected == label else { return nil }
                body = text.dropFirst(label.count).trimmingCharacters(in: .whitespaces)
            } else {
                guard let target = labels.firstIndex(of: String(prefix)) else { return nil }
                index = target
                body = text.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
            }
            let matches = states.indices.filter { i in
                let word = states[i]
                guard body.hasPrefix(word) else { return false }
                let counter = body.dropFirst(word.count).trimmingCharacters(in: .whitespaces)
                return counter.count <= 6 && counter.allSatisfy { "0123456789OISl".contains($0) }
            }
            guard confidence >= 0.5, statuses[index] == -1, matches.count == 1, let state = matches.first else { return nil }
            statuses[index] = state
        }
        return !statuses.contains(-1) && statuses.filter { $0 == 0 }.count == 1 ? statuses : nil
    }

    func choice(_ lines: [(String, Float)]) -> Int {
        var matches: [Int] = []
        for (line, confidence) in lines {
            let text = line.trimmingCharacters(in: .whitespacesAndNewlines)
            switch self {
            case .labels(let labels):
                guard let index = labels.firstIndex(of: text) else { continue }
                guard confidence >= 0.8 else { return -1 }
                matches.append(index)
            case .meter(let cuts, let unit):
                guard text.rangeOfCharacter(from: .decimalDigits) != nil else { continue }
                guard confidence >= 0.9, unit.isEmpty || text.hasSuffix(unit) else { return -1 }
                let number = text.dropLast(unit.count).trimmingCharacters(in: .whitespaces)
                guard number.range(of: #"^-?[0-9]{1,12}(\.[0-9]{1,6})?$"#, options: .regularExpression) != nil,
                      let value = Double(number), value.isFinite else { return -1 }
                matches.append(cuts.firstIndex { value < $0 } ?? cuts.count)
            case .row, .numbered: return -1
            }
        }
        return matches.count == 1 ? matches[0] : -1
    }
}

final class CueReader: @unchecked Sendable {
    private static let capacity = DispatchSemaphore(value: 1)
    private static var ready = Set<Bool>()
    private static let preparation = DispatchQueue(label: "ondra.reading.prepare", qos: .userInitiated, autoreleaseFrequency: .workItem)

    static func warm(korean: Bool, overlap: Bool = false, cancelled: @escaping @Sendable () -> Bool) -> Bool {
        if overlap {
            preparation.async { _ = prepare(korean: korean, cancelled: cancelled) }
            return true
        }
        return preparation.sync { prepare(korean: korean, cancelled: cancelled) }
    }

    private static func prepare(korean: Bool, cancelled: () -> Bool) -> Bool {
        if ready.contains(korean) { return true }
        let phrase = korean ? "화면 123" : "Display 123"
        let w = 512, h = 128
        var buffer: CVPixelBuffer?
        guard CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_32BGRA, nil, &buffer) == kCVReturnSuccess,
              let buffer, CVPixelBufferLockBaseAddress(buffer, []) == kCVReturnSuccess else { return false }
        let bounds = CGRect(x: 0, y: 0, width: w, height: h)
        let ctx = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: w, height: h, bitsPerComponent: 8,
                            bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        if let ctx {
            ctx.setFillColor(gray: 1, alpha: 1)
            ctx.fill(bounds)
            ctx.setFillColor(gray: 0, alpha: 1)
            ctx.textPosition = CGPoint(x: 40, y: 45)
            let font = CTFontCreateWithName((korean ? "AppleSDGothicNeo-Regular" : "Helvetica") as CFString, 44, nil)
            let sample = NSAttributedString(string: phrase, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
            CTLineDraw(CTLineCreateWithAttributedString(sample), ctx)
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])
        let rule = LiveReading.labels([phrase])
        guard ctx != nil, CueReader(buffer, crop: bounds, rule: rule).run(timeout: 45, cancelled: cancelled) != nil else { return false }
        ready.insert(korean)
        return true
    }

    private let buffer: CVPixelBuffer
    private let crop: CGRect
    private let rule: LiveReading
    private let boxes: [CGRect]?
    var previous: NumberedReading?
    private(set) var reading: NumberedReading?
    private let retry: Bool
    private let finished = DispatchSemaphore(value: 0)
    private let request = VNRecognizeTextRequest()
    private var result: Int?

    init(_ buffer: CVPixelBuffer, crop: CGRect, rule: LiveReading, retry: Bool = false, boxes: [CGRect]? = nil) {
        self.boxes = boxes
        self.retry = retry
        self.buffer = buffer
        self.crop = crop
        self.rule = rule
    }

    func run(timeout: Double = 2.5, cancelled: () -> Bool) -> Int? {
        guard !cancelled() else { return nil }
        let until = DispatchTime.now() + timeout
        if let choice = attempt(until: until, cancelled: cancelled) { return choice }
        guard !cancelled(), DispatchTime.now() < until else { return nil }
        return CueReader(buffer, crop: crop, rule: rule, retry: true, boxes: boxes).attempt(until: until, cancelled: cancelled)
    }

    private func attempt(until: DispatchTime, cancelled: () -> Bool) -> Int? {
        while Self.capacity.wait(timeout: .now() + .milliseconds(8)) == .timedOut {
            if cancelled() || DispatchTime.now() >= until { return nil }
        }
        guard !cancelled(), DispatchTime.now() < until else { Self.capacity.signal(); return nil }
        DispatchQueue.global(qos: .userInitiated).async {
            defer { Self.capacity.signal(); self.finished.signal() }
            self.read()
        }
        while finished.wait(timeout: .now() + .milliseconds(8)) == .timedOut {
            if cancelled() || DispatchTime.now() >= until {
                DispatchQueue.global(qos: .userInitiated).async { self.request.cancel() }
                return nil
            }
        }
        return cancelled() || DispatchTime.now() >= until ? nil : result
    }

    private func readRow(_ lines: [(String, Float, CGRect)], labels: [String], states: [String], color: String?) -> Int {
        let rows = lines.filter { labels.contains($0.0) }
        guard rows.count == labels.count, Set(rows.map { $0.0 }) == Set(labels),
              rows.allSatisfy({ $0.1 >= 0.8 && $0.2.height > 0 }) else { return -1 }
        let sorted = rows.sorted { $0.2.midY < $1.2.midY }
        for (a, b) in zip(sorted, sorted.dropFirst()) {
            guard a.2.maxY < b.2.minY, abs(a.2.minX - b.2.minX) < 2 * max(a.2.height, b.2.height) else { return -1 }
        }
        let keywords = lines.filter { states.contains($0.0) }
        guard color != nil || (keywords.count == labels.count && keywords.allSatisfy { $0.1 >= 0.8 }) else { return -1 }
        var hit: Int?
        for row in rows {
            let match: Bool
            if let color {
                guard let fraction = coverage(color, within: row.2), fraction <= 0.08 || fraction >= 0.5 else { return -1 }
                match = fraction >= 0.5
            } else {
                let cells = keywords.filter { abs($0.2.midY - row.2.midY) <= 0.55 * min($0.2.height, row.2.height) }
                guard cells.count == 1, let cell = cells.first, !cell.2.intersects(row.2) else { return -1 }
                match = cell.0 == states.first
            }
            if match {
                guard hit == nil else { return -1 }
                hit = labels.firstIndex(of: row.0)
            }
        }
        return hit ?? -1
    }

    static func imageBox(_ normalized: CGRect, in crop: CGRect) -> CGRect {
        CGRect(x: crop.minX + normalized.minX * crop.width, y: crop.minY + (1 - normalized.maxY) * crop.height,
               width: normalized.width * crop.width, height: normalized.height * crop.height)
    }

    private func coverage(_ color: String, within normalized: CGRect) -> Double? {
        let w = CGFloat(CVPixelBufferGetWidth(buffer)), h = CGFloat(CVPixelBufferGetHeight(buffer))
        let box = Self.imageBox(normalized, in: crop).integral
        guard crop.contains(box), box.width >= 4, box.height >= 4,
              CGRect(x: 0, y: 0, width: w, height: h).contains(box),
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(buffer, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let ptr = CVPixelBufferGetBaseAddress(buffer)?.assumingMemoryBound(to: UInt8.self) else { return nil }
        let bytes = CVPixelBufferGetBytesPerRow(buffer)
        let step = max(1, Int(max(box.width, box.height) / 160))
        var found = 0, total = 0
        for y in stride(from: Int(box.minY), to: Int(box.maxY), by: step) {
            for x in stride(from: Int(box.minX), to: Int(box.maxX), by: step) {
                let p = ptr + y * bytes + x * 4
                let r = Int(p[2]), g = Int(p[1]), b = Int(p[0])
                let matched: Bool
                switch color {
                case "red": matched = r > max(g, b) + 64
                case "green": matched = g > max(r, b) + 48
                case "blue": matched = b > max(r, g) + 64
                case "yellow": matched = min(r, g) > b + 72 && abs(r - g) < 76
                default: return nil
                }
                if matched { found += 1 }
                total += 1
            }
        }
        return total > 0 ? Double(found) / Double(total) : nil
    }

    private func observations() -> [(String, Float, CGRect)] {
        (request.results ?? []).compactMap { line in
            line.topCandidates(1).first.map { ($0.string.trimmingCharacters(in: .whitespacesAndNewlines), $0.confidence, line.boundingBox) }
        }
    }

    private func reread(_ area: CGRect, width: Int, height: Int) -> [(String, Float, CGRect)] {
        guard width > 0, height > 0, width <= 2048, height <= 2048 else { return [] }
        var image: CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &image) == noErr,
              let line = image?.cropping(to: area) else { return [] }
        guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return [] }
        ctx.interpolationQuality = .high
        ctx.draw(line, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let enlarged = ctx.makeImage() else { return [] }
        request.regionOfInterest = CGRect(x: 0, y: 0, width: 1, height: 1)
        do { try VNImageRequestHandler(cgImage: enlarged, options: [:]).perform([request]) }
        catch { return [] }
        return observations()
    }

    private func readNumbers(in area: CGRect, known: [Int]? = nil) -> [Int]? {
        let base = min(2.75, 1920 / max(crop.width, crop.height))
        var verified: [Int]?
        for factor in [1.5, 1.8, 2.4, 2.75] {
            let scale = base * factor / 2.75
            let lines = autoreleasepool { reread(area, width: Int(area.width * scale), height: Int(area.height * scale)) }
            guard let states = rule.numberedStatuses(lines, boxes: boxes, crop: area, known: known) else { continue }
            if let verified { return verified == states ? states : nil }
            verified = states
        }
        return nil
    }

    private func read() {
        if case .numbered = rule { request.recognitionLevel = .fast }
        else if case .labels = rule, !rule.korean, !retry { request.recognitionLevel = .fast }
        else { request.recognitionLevel = .accurate }
        request.recognitionLanguages = rule.korean ? ["ko-KR", "en-US"] : ["en-US"]
        request.usesLanguageCorrection = false
        if #available(macOS 14.0, *), let stages = try? request.supportedComputeStageDevices {
            for (stage, devices) in stages {
                for case .cpu(let device) in devices {
                    request.setComputeDevice(.cpu(device), for: stage)
                    break
                }
            }
        }
        let w = CGFloat(CVPixelBufferGetWidth(buffer)), h = CGFloat(CVPixelBufferGetHeight(buffer))
        if case .numbered = rule {
            result = -1
            let marks = boxes.flatMap { frames in
                RegionMarks(buffer, crop: crop, boxes: frames) ??
                    RegionMarks(buffer, crop: crop, boxes: frames.map { $0.insetBy(dx: 1, dy: 1) })
            }
            var statuses: [Int]?
            if let previous, previous.rule == rule, let marks, let area = marks.region(since: previous.marks),
               area.width * area.height < crop.width * crop.height * 0.8 {
                let known = marks.boxes.indices.map { area.contains(marks.boxes[$0]) ? -1 : previous.statuses[$0] }
                statuses = readNumbers(in: area, known: known)
            }
            guard let verified = statuses ?? readNumbers(in: crop) else { return }
            result = verified.firstIndex(of: 0)
            if let marks { reading = NumberedReading(rule: rule, marks: marks, statuses: verified) }
            return
        }
        request.regionOfInterest = CGRect(x: crop.minX / w, y: 1 - crop.maxY / h, width: crop.width / w, height: crop.height / h)
        do {
            if retry {
                var image: CGImage?
                guard VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &image) == noErr, let image else { return }
                try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
            } else {
                try VNImageRequestHandler(cvPixelBuffer: buffer, options: [:]).perform([request])
            }
        } catch { return }
        let lines = observations()
        if case .row(let labels, let states, let color) = rule {
            result = readRow(lines, labels: labels, states: states, color: color)
            let names = lines.filter { labels.contains($0.0) }
            let statuses = lines.filter { states.contains($0.0) }
            guard result == -1, !names.isEmpty, names.count <= labels.count, Set(names.map { $0.0 }).count == names.count,
                  statuses.count <= labels.count, statuses.filter({ $0.0 == states.first }).count <= 1,
                  names.count < labels.count || (color == nil && statuses.count < labels.count) else { return }
            let second = reread(crop, width: Int(crop.width * 1.5), height: Int(crop.height * 1.5))
            guard (names + statuses).allSatisfy({ previous in
                second.contains { $0.0 == previous.0 && $0.2.intersects(previous.2) }
            }) else { return }
            result = readRow(second, labels: labels, states: states, color: color)
            return
        }
        result = rule.choice(lines.map { ($0.0, $0.1) })
        guard result == -1, case .labels(let labels) = rule else { return }
        let matches = lines.filter { labels.contains($0.0) }
        guard matches.count == 1, let match = matches.first, match.1 >= 0.5 else { return }
        let box = Self.imageBox(match.2, in: crop)
        let area = box.insetBy(dx: -box.height * 0.5, dy: -box.height * 0.45).integral.intersection(crop)
        guard area.width >= 8, area.height >= 8, area.width < 24 * area.height else { return }
        for height in [128, 96] {
            let width = Int(min(1024, (area.width * CGFloat(height) / area.height).rounded()))
            let enlarged = reread(area, width: width, height: height)
            guard enlarged.count == 1, let check = enlarged.first, check.0 == match.0, check.1 >= 0.5 else { return }
            if check.1 >= 0.8 {
                result = labels.firstIndex(of: match.0)
                return
            }
        }
        if request.recognitionLevel == .fast { result = labels.firstIndex(of: match.0) }
    }
}

func accessibleCue(_ tree: [String: Any], labels: [String], frame: CGRect) -> (Int, AXUIElement, String)? {
    var matches: [(Int, AXUIElement, String)] = []
    var incomplete = false
    func scan(_ node: [String: Any]) {
        if node["truncated"] as? Bool == true { incomplete = true; return }
        if node["role"] as? String == kAXStaticTextRole, let text = node["value"] as? String, let index = labels.firstIndex(of: text) {
            guard let id = node["id"] as? String, let element = map.element(id), let rect = axFrame(element),
                  frame.contains(rect), !rect.isEmpty, axString(element, kAXValueAttribute) == text else { incomplete = true; return }
            matches.append((index, element, text))
        }
        if let children = node["children"] as? [[String: Any]] {
            for child in children where !incomplete && matches.count < 2 { scan(child) }
        }
    }
    scan(tree)
    return incomplete || matches.count != 1 ? nil : matches.first
}

func numberedButtons(_ tree: [String: Any], labels: [String], frame: CGRect) -> [(AXUIElement, CGRect)]? {
    var matches: [Int: (AXUIElement, CGRect)] = [:]
    func scan(_ node: [String: Any]) -> Bool {
        guard node["truncated"] as? Bool != true else { return false }
        if let role = node["role"] as? String, role == kAXButtonRole || role == kAXRadioButtonRole,
           let name = (node["title"] ?? node["desc"]) as? String, let index = labels.firstIndex(of: name) {
            guard matches[index] == nil, node["enabled"] as? Bool != false,
                  let id = node["id"] as? String, let el = map.element(id), let box = map.buttonFrames[id],
                  frame.insetBy(dx: -1.5, dy: -1.5).contains(box), !box.isEmpty else { return false }
            matches[index] = (el, box)
        }
        return (node["children"] as? [[String: Any]] ?? []).allSatisfy(scan)
    }
    guard scan(tree), matches.count == labels.count else { return nil }
    return labels.indices.compactMap { matches[$0] }
}

func cueIndex(_ feed: WindowFeed, _ rule: LiveReading, boxes: [CGRect]? = nil, control: LiveControl, ahead: Bool) -> Int? {
    let version = feed.version
    guard let (window, buffer, _) = feed.current(after: 0, allowIdle: true),
          cgWindowID(pid: feed.pid, frame: feed.frame, title: nil, unique: true) == window.windowID else { return nil }
    let pending = control.nextReading
    control.nextReading = ahead ? NextReading(rule, boxes: boxes) : nil
    if let pending, pending.rule == rule, pending.boxes == boxes, let result = pending.take(version) {
        control.reading = result.reading
        control.reused = true
        return result.choice
    }
    let reader = CueReader(buffer, crop: feed.crop, rule: rule, boxes: boxes)
    reader.previous = control.reading
    guard let choice = reader.run(cancelled: callerGone) else { return nil }
    control.reading = reader.reading
    return choice
}

@available(macOS 14.0, *)
func liveSample(_ id: Any?, pid: pid_t, pixels: Bool, cues: [String]?, meter: [String: Any]?, row: [String: Any]?, previous: String?, region: Any?, compact: Bool, detail: String?, wait: Bool, buttonOnly: Bool, watch: Bool, ahead: Bool) -> [String: Any] {
    var keep = false
    defer { if !keep { stopControl() } }
    guard pid != hostAppPID, !callerGone(), !capturesRestricted, selectedTarget == nil, !securityProcess(pid) else {
        return fail(id, "LIVE_BLOCKED", "live capture is restricted for this target")
    }
    awaitQuiet(pid)
    if liveControl == nil { awaitInPlace(pid) }
    guard NSRunningApplication(processIdentifier: pid)?.isHidden == false,
          let window = keyWindowElement(forPid: pid), let frame = axFrame(window), frame.width >= 1, frame.height >= 1,
          frame.width * frame.height <= 12_000_000, liveTargetInPlace(pid, frame), CGPreflightScreenCaptureAccess() else {
        return fail(id, "LIVE_UNAVAILABLE", "live control requires an isolated Ondra background window, or one shown whole on the user's screen, and Screen Recording access")
    }
    guard let crop = liveCrop(region, frame: frame) else { return fail(id, "BAD_REQUEST", "invalid live region") }
    let rule = LiveReading(labels: cues, meter: meter, row: row)
    if (cues != nil || meter != nil || row != nil) && (rule == nil || pixels || ((meter != nil || (row != nil && row?["numbered"] as? Bool != true)) && region == nil)) {
        return fail(id, "BAD_REQUEST", "invalid live reading rule")
    }
    if buttonOnly {
        guard liveOnlyPID == nil, !pixels, rule == nil, previous == nil, region == nil else {
            return fail(id, "BAD_REQUEST", "unexpected button inspection")
        }
        stopControl()
        let control = LiveControl(pid: pid, window: window, frame: frame, crop: crop, buttonOnly: true)
        control.inspectedAt = nowMs()
        guard windowSensitivity(pid: pid, window: window) == .ordinary,
              let tree = observeTree(pid: pid, map: map, inspecting: window), !capturesRestricted, !callerGone(),
              let current = keyWindowElement(forPid: pid), control.matches(pid, current),
              windowSensitivity(pid: pid, window: current) == .ordinary else {
            return fail(id, "SECURE_CAPTURE_REFUSED", "cannot inspect a safe button")
        }
        lastLook.removeValue(forKey: pid)
        control.ticket = UUID().uuidString
        liveControl = control
        keep = true
        return ok(id, ["tree": tree, "ticket": control.ticket, "revision": 1])
    }
    if liveControl == nil {
        guard previous == nil, windowSensitivity(pid: pid, window: window) == .ordinary,
              observeTree(pid: pid, map: map, inspecting: window) != nil, !capturesRestricted else {
            return fail(id, "LIVE_BLOCKED", "could not inspect an ordinary target window")
        }
        lastLook.removeValue(forKey: pid)
        liveControl = LiveControl(pid: pid, window: window, frame: frame, crop: crop)
    }
    guard let control = liveControl, let feed = control.feed, feed.crop == crop, control.matches(pid, window) else {
        return fail(id, "LIVE_CHANGED", "target window changed")
    }
    if wait, previous == control.ticket, control.version > 0 {
        feed.waitForChange(from: control.version, milliseconds: 60)
    }
    let until = nowMs() + (control.version == 0 ? 2500 : 120)
    while feed.version == 0 && nowMs() < until && !callerGone() { feed.waitForChange(from: 0, milliseconds: 15) }
    guard feed.version > 0, !callerGone() else { return fail(id, "LIVE_UNAVAILABLE", "no complete live frame") }
    if pixels && !compact && (previous == nil || (watch && feed.version != control.version)) {
        let settle = nowMs() + 220
        while !callerGone() {
            let revision = feed.version
            feed.waitForChange(from: revision, milliseconds: watch ? 40 : 90)
            if revision > 0 && feed.version == revision { break }
            if nowMs() >= settle {
                if watch {
                    keep = true
                    return ok(id, ["retry": true])
                }
                break
            }
        }
    }
    if previous == control.ticket, feed.version == control.version, nowMs() - control.inspectedAt < 200 {
        keep = true
        return ok(id, ["unchanged": true, "received": feed.received])
    }
    guard windowSensitivity(pid: pid, window: window) == .ordinary,
          let tree = observeTree(pid: pid, map: map, inspecting: window), !capturesRestricted, !callerGone() else {
        return fail(id, "SECURE_CAPTURE_REFUSED", "the window could not be verified")
    }
    let revision = feed.version
    let needsImage = pixels && (previous != control.ticket || revision != control.version)
    var result: [String: Any] = ["tree": tree, "revision": revision]
    if let rule {
        control.reused = false
        if previous != control.ticket || revision != control.version {
            control.cueText = nil
            control.numberedTarget = nil
            if case .numbered(let labels, _) = rule {
                guard let targets = numberedButtons(tree, labels: labels, frame: frame) else {
                    return fail(id, "LIVE_UNAVAILABLE", "cannot verify numbered buttons")
                }
                let boxes = targets.map { $0.1.offsetBy(dx: -frame.minX, dy: -frame.minY) }
                guard let index = cueIndex(feed, rule, boxes: boxes, control: control, ahead: ahead) else { return fail(id, "LIVE_UNAVAILABLE", "cannot verify button status") }
                control.cue = index
                if targets.indices.contains(index) { control.numberedTarget = targets[index] }
            } else if region == nil, case .labels(let labels) = rule, let (index, label, text) = accessibleCue(tree, labels: labels, frame: frame) {
                control.cue = index
                control.nextReading = nil
                control.cueText = (label, text)
            } else {
                guard let index = cueIndex(feed, rule, control: control, ahead: ahead) else { return fail(id, "LIVE_UNAVAILABLE", "cannot verify live cue") }
                control.cue = index
            }
        }
        result["cue"] = control.cue
        if control.reused { result["readAhead"] = true }
    }
    if needsImage {
        let image: WindowImage?
        if watch {
            guard let (target, _, _) = feed.current(after: 0, allowIdle: true),
                  cgWindowID(pid: pid, frame: frame, title: nil, unique: true) == target.windowID,
                  let still = freshWindowImage(target, frame: frame), let area = still.cropping(to: crop) else {
                return fail(id, "LIVE_UNAVAILABLE", "could not confirm the live window")
            }
            image = windowPNG(area, target, frame, verify: false)
            result["sourceWindow"] = Int(target.windowID)
        } else {
            image = feedImage(feed, frame: frame, after: 0, allowIdle: true, compact: compact, detail: detail)
        }
        guard let capture = image, capture.fields["staged"] as? Bool == false,
              !capturesRestricted, observeTree(pid: pid, map: map, inspecting: window) != nil else {
            return fail(id, "LIVE_CHANGED", "frame unavailable during inspection")
        }
        result["data"] = capture.data.base64EncodedString()
    }
    guard let current = keyWindowElement(forPid: pid), control.matches(pid, current), !callerGone(),
          windowSensitivity(pid: pid, window: current) == .ordinary else {
        return fail(id, "SECURE_CAPTURE_REFUSED", "window changed during inspection")
    }
    keep = true
    if revision < 1 || ((pixels || rule != nil) && revision != feed.version) { return ok(id, ["retry": true]) }
    if revision != control.version || control.ticket.isEmpty { control.ticket = UUID().uuidString }
    control.version = revision
    control.vision = pixels || rule != nil
    control.inspectedAt = nowMs()
    result["received"] = feed.received
    result["ticket"] = control.ticket
    if watch, needsImage, let key = id as? String, UInt64(key) != nil {
        guard feed.watch(version: revision, { writeLine(["event": "live-change", "id": key]) }) else { return ok(id, ["retry": true]) }
        result["watching"] = true
    }
    return ok(id, result)
}

func handle(_ req: [String: Any]) -> [String: Any] {
    let id = req["id"]
    guard let op = req["op"] as? String else { return fail(id, "BAD_REQUEST", "missing op") }
    let liveTicket = (req["action"] as? [String: Any])?["liveTicket"] as? String
    if op != "live-frame" && (liveTicket == nil || !["prepare", "act"].contains(op)) { stopControl() }
    defer { if callerGone() || capturesRestricted { stopControl() } }
    if let pid = liveOnlyPID {
        guard ["live-frame", "warm-reading", "end-feed", "observe", "look", "release"].contains(op)
                || (["prepare", "act"].contains(op) && liveTicket != nil) else {
            return fail(id, "LIVE_ONLY", "only live input is allowed in this session")
        }
        if !["warm-reading", "end-feed"].contains(op) && req["pid"] as? Int != Int(pid) {
            return fail(id, "LIVE_ONLY", "live session target changed")
        }
        if ["observe", "look"].contains(op) {
            guard let window = keyWindowElement(forPid: pid), let frame = axFrame(window),
                  isolatedLiveTarget(pid, frame), NSRunningApplication(processIdentifier: pid)?.isHidden == false else {
                return fail(id, "LIVE_CHANGED", "isolated window unavailable")
            }
        }
    }
    let visual = req["visual"] as? Bool == true && (op == "prepare" || op == "act")
    if op != "look" && !visual { endFeed() }
    var keepFeed = false
    defer { if !keepFeed || capturesRestricted || callerGone() { endFeed() } }
    if !["commit-approval", "prepare"].contains(op) { pendingApproval = nil }
    let envStart = nowMs()
    let before: [String: Any]
    if op == "release" {
        before = ["frontmostPid": NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) } ?? -1]
    } else {
        before = ["prepare", "changes", "cancel-approval", "observe", "look", "say", "mark", "end-feed", "live-frame", "warm-reading"].contains(op) ? [:] : environment(fast: liveTicket != nil)
    }
    let userWindow = liveTicket == nil && ["act", "commit-approval", "launch"].contains(op)
        ? (before["frontmostPid"] as? Int).flatMap { $0 > 0 ? appKeyWindow(pid_t($0)) : nil } : nil

    switch op {
    case "warm-reading":
        let overlap = req["overlap"] as? Bool == true
        guard #available(macOS 14.0, *), let korean = req["korean"] as? Bool,
              CueReader.warm(korean: korean, overlap: overlap, cancelled: { callerGone() }) else {
            return fail(id, "LIVE_UNAVAILABLE", "text recognition could not be prepared")
        }
        return ok(id, ["ready": !overlap])
    case "live-frame":
        guard #available(macOS 14.0, *), let pid = req["pid"] as? Int else {
            return fail(id, "LIVE_UNAVAILABLE", "macOS 14 or later required")
        }
        return liveSample(id, pid: pid_t(pid), pixels: req["pixels"] as? Bool == true, cues: req["cues"] as? [String],
                          meter: req["meter"] as? [String: Any], row: req["row"] as? [String: Any], previous: req["previous"] as? String, region: req["region"], compact: req["compact"] as? Bool == true, detail: req["detail"] as? String, wait: req["wait"] as? Bool == true, buttonOnly: req["buttonOnly"] as? Bool == true, watch: req["watch"] as? Bool == true, ahead: req["ahead"] as? Bool == true)
    case "end-feed":
        return ok(id, [:])
    case "frontmost":
        return ok(id, ["env": before])
    case "apps":
        let apps = NSWorkspace.shared.runningApplications
            .filter { $0.activationPolicy == .regular && $0.bundleIdentifier != nil }
            .map { ["name": $0.localizedName ?? "", "bundleId": $0.bundleIdentifier ?? "", "pid": Int($0.processIdentifier)] }
        return ok(id, ["apps": apps, "env": before])
    case "launch", "launch-live":
        let requireLive = op == "launch-live"
        let show = req["show"] as? Bool == true && !requireLive
        let wantsLive = req["preferLive"] as? Bool == true
        let preferLive = wantsLive && !show
        petHands = req["hands"] as? Bool == true
        if let job = req["job"] as? [String: Any] {
            JobLook.current = JobLook(title: job["title"] as? String ?? "", index: job["color"] as? Int ?? 0)
        }
        guard let name = req["app"] as? String else { return fail(id, "BAD_REQUEST", "missing app") }
        guard let target = appURL(name) else { return fail(id, "LAUNCH_FAILED", "app not found") }
        if let host = hostAppPID, NSRunningApplication(processIdentifier: host)?.bundleURL?.standardizedFileURL == target.standardizedFileURL {
            return fail(id, "HOST_APP_REFUSED", "the app that owns the confirmation cannot be controlled")
        }
        let running = Set(NSWorkspace.shared.runningApplications.compactMap { $0.bundleURL?.standardizedFileURL })
        let alreadyOpen = running.contains(target.standardizedFileURL)
        let kind = alreadyOpen || show ? AppKind.fallback : detectKind(target)
        var isolated = false
        if #available(macOS 14.0, *), requireLive || preferLive, kind != .fallback,
           !alreadyOpen, AXIsProcessTrusted(), CGPreflightScreenCaptureAccess(),
           !callerGone(), Backdrop.shared.useHeldDisplay() {
            isolated = true
        }
        if requireLive && !isolated {
            return fail(id, "LIVE_UNAVAILABLE", "live-only start requires a closed app, permissions and Ondra's existing unmirrored display")
        }
        if callerGone() { return fail(id, "CANCELLED", "cancelled before launch") }
        let aboveAtLaunch = isolated ? [] : pidsAboveFront()
        let held = isolated || show ? nil : frontWindowFrame()
        let t0 = nowMs()
        var pid: pid_t?
        var mode = "hidden"
        var launchErr: String?
        if kind != .fallback {
            do {
                let copy = try buildCopy(target, kind: kind)
                let guardPath = kind != .sandboxed && guardEligible(target) ? guardDylibPath() : nil
                if let app = launchBackground(real: target, copy: copy, kind: kind, guardDylib: guardPath, isolated: isolated) {
                    pid = app.pid; mode = "background:\(kind.rawValue)\(guardPath != nil ? "+guard" : "")"
                } else {
                    teardownCopy(copy.url); launchErr = "background launch failed"
                }
            } catch ActError.message(_, let m) { launchErr = m } catch { launchErr = "\(error)" }
        }
        if isolated {
            guard let pid else { return fail(id, "LIVE_UNAVAILABLE", "cannot start an isolated instance of this app") }
            guard !callerGone(), let window = keyWindowElement(forPid: pid), let frame = axFrame(window),
                  isolatedLiveTarget(pid, frame), NSRunningApplication(processIdentifier: pid)?.isHidden == false,
                  windowSensitivity(pid: pid, window: window) == .ordinary else {
                releaseBackground(pid)
                return fail(id, "LIVE_UNAVAILABLE", "the new window could not be verified on the private display")
            }
            if requireLive { liveOnlyPID = pid }
            let after = environment(fast: true)
            return ok(id, ["pid": Int(pid), "path": target.path, "mode": mode, "liveOnly": requireLive, "liveReady": true,
                           "backgroundPreserved": backgroundPreserved(before, after),
                           "userInput": userInputSince(seconds: (nowMs() - envStart) / 1000)])
        }
        if pid == nil {
            let hide = !alreadyOpen && !show && ((req["hide"] as? Bool) ?? true)
            var catcher: LaunchCatcher?
            if hide, Backdrop.shared.ensure(), let exe = runningExecutable(target) {
                let web = (infoPlist(target)["LSTemplateApplication"] as? Bool) == true
                catcher = LaunchCatcher(exe: exe, mentioning: web ? target.path : nil, space: Backdrop.shared.spaceID)
            }
            if alreadyOpen, let app = NSWorkspace.shared.runningApplications.first(where: {
                $0.bundleURL?.standardizedFileURL == target.standardizedFileURL }) {
                pid = app.processIdentifier
            } else {
                let sem = DispatchSemaphore(value: 0)
                var out: (pid_t?, String?) = (nil, nil)
                launchHidden(name, hide: hide) { p, e in out = (p, e); sem.signal() }
                sem.wait()
                pid = out.0; launchErr = out.1 ?? launchErr
            }
            mode = show ? "shown" : alreadyOpen ? "attached" : "hidden"
            if let c = catcher {
                for _ in 0..<40 where c.caught == 0 { usleep(25_000) }
                c.stop()
                if let p = pid, c.caught == p, showOffscreen(p) { mode = "offscreen" }
            }
            if !alreadyOpen, !show, let p = pid { bgLock.lock(); launchedApps.insert(p); bgLock.unlock() }
        }
        if let held = held { keepFrame(held) }
        if let p = pid {
            askForWebAccessibility(p)
            if show {
                shownApps.insert(p)
                let t1 = nowMs()
                while keyWindowElement(forPid: p) == nil, nowMs() - t1 < 4000, !callerGone() { usleep(50_000) }
                if !alreadyOpen { makeRoom(p, beside: Set((req["beside"] as? [Int] ?? []).map { pid_t($0) })) }
                _ = comeForward(p)
                awaitInPlace(p)
            } else { _ = keepUserWindowOnTop(p, aboveAtLaunch) }
            if bgApp(p) != nil { keepOffUserScreen(p) }
        }
        rescueStrayWindows()
        let stageRestored = show ? nil : restoreUserStage(before["frontmostPid"] as? Int, since: t0, window: userWindow)
        let after = environment()
        if let pid = pid {
            let preserved = backgroundPreserved(before, after)
            var result: [String: Any] = ["pid": Int(pid), "path": target.path, "mode": mode, "kind": kind.rawValue, "env": after, "envBefore": before, "backgroundPreserved": preserved]
            if preferLive { result["liveReady"] = false }
            if show {
                result["shown"] = true
                if #available(macOS 14.0, *), wantsLive, AXIsProcessTrusted(), CGPreflightScreenCaptureAccess(),
                   let frame = keyWindowElement(forPid: pid).flatMap(axFrame), liveTargetInPlace(pid, frame) {
                    result["liveReady"] = true
                } else if wantsLive { result["liveReady"] = false }
            }
            if let r = stageRestored { result["stageRestored"] = r }
            let menus = menuBarTitles(pid)
            if !menus.isEmpty { result["menus"] = menus }
            if mode == "hidden", let e = launchErr { result["backgroundError"] = e }
            if !preserved, userInputSince(seconds: (nowMs() - envStart) / 1000) { result["userInput"] = true }
            return ok(id, result)
        }
        return fail(id, "LAUNCH_FAILED", launchErr ?? "launch failed")
    case "targets":
        targetChoices.removeAll()
        guard let name = req["app"] as? String else { return fail(id, "BAD_REQUEST", "missing app name or bundle ID") }
        let matches = NSWorkspace.shared.runningApplications.filter {
            $0.bundleIdentifier == name || $0.localizedName == name || $0.bundleURL?.path == name
        }
        guard matches.count == 1, let app = matches.first else { return fail(id, "AMBIGUOUS_APP", "name exactly one running app by bundle ID; no app was launched") }
        guard app.processIdentifier != hostAppPID else { return fail(id, "HOST_APP_REFUSED", "the app that owns the confirmation cannot be controlled") }
        var choices: [[String: Any]] = []
        for window in appWindows(app.processIdentifier) {
            let sheets = axChildren(window).filter { axString($0, kAXRoleAttribute) == "AXSheet" }
            for root in sheets.isEmpty ? [window] : sheets {
                let ref = UUID().uuidString
                targetChoices[ref] = ApprovalTarget(pid: app.processIdentifier, window: window, root: root)
                choices.append(["ref": ref, "pid": Int(app.processIdentifier), "app": app.bundleIdentifier ?? name,
                                "title": axString(root, kAXTitleAttribute) ?? axString(window, kAXTitleAttribute) ?? "",
                                "role": axString(root, kAXRoleAttribute) ?? "AXWindow"])
            }
        }
        return ok(id, ["targets": choices])
    case "target":
        guard let ref = req["ref"] as? String, let target = targetChoices[ref], targetIsLive(target) else {
            return fail(id, "STALE_TARGET", "list approval targets again; the chosen window is gone")
        }
        selectedTarget = target
        capturesRestricted = true
        targetChoices.removeAll()
        lastLook.removeAll()
        map.clear()
        guard let tree = observeTree(pid: target.pid, map: map) else { return fail(id, "NO_WINDOW", "approval target is no longer accessible") }
        return ok(id, ["pid": Int(target.pid), "tree": tree, "sensitive": true])
    case "resume":
        selectedTarget = nil
        targetChoices.removeAll()
        lastLook.removeAll()
        map.clear()
        return ok(id, ["resumed": true])
    case "prepare":
        pendingApproval = nil
        guard let pidN = req["pid"] as? Int, let action = req["action"] as? [String: Any], let kind = action["kind"] as? String else {
            return fail(id, "BAD_REQUEST", "missing pid or action")
        }
        let pid = pid_t(pidN)
        let oldElement = (action["ref"] as? String).flatMap { map.element($0) }
        guard let window = keyWindowElement(forPid: pid) else {
            if selectedTarget == nil, !securityProcess(pid), kind == "menu", appWindows(pid).isEmpty { return ok(id, ["required": false]) }
            return fail(id, "NO_WINDOW", "target has no accessible window")
        }
        let sensitivity = windowSensitivity(pid: pid, window: window)
        guard sensitivity != .unknown else { return fail(id, "SECURITY_UNVERIFIED", "the complete window could not be inspected; nothing was sent") }
        let secure = selectedTarget != nil || kind == "fill-secret" || securityProcess(pid) || sensitivity == .secure
        if let token = liveTicket {
            guard !secure, sensitivity == .ordinary, liveControl?.ready(pid, token) == true else {
                return fail(id, "LIVE_CHANGED", "live target changed before preparation")
            }
            if kind == "press-action", action["action"] as? String == kAXPressAction {
                guard let oldElement, containsElement(window, oldElement) else {
                    return fail(id, "LIVE_CHANGED", "live button disappeared before preparation")
                }
                return ok(id, ["required": false])
            }
        }
        if #available(macOS 14.0, *), visual, !secure, sensitivity == .ordinary, !capturesRestricted, !callerGone(),
           let frame = axFrame(window), frame.width >= 1, frame.height >= 1, frame.width * frame.height <= 12_000_000,
           NSRunningApplication(processIdentifier: pid)?.isHidden == false, CGPreflightScreenCaptureAccess() {
            if let live = liveWindow, live.feed.pid != pid || !CFEqual(live.window, window) || !nearlySame(live.feed.frame, frame) {
                endFeed()
            }
            if liveWindow == nil { liveWindow = (window, WindowFeed(pid: pid, frame: frame), UInt64.max) }
            liveWindow?.fence = UInt64.max
        } else { endFeed() }
        if !secure, sensitivity == .ordinary, action["ref"] == nil, ["press", "click-at", "scroll"].contains(kind) {
            keepFeed = visual
            return ok(id, ["required": false])
        }
        guard let tree = observeTree(pid: pid, map: map) else { return fail(id, "NO_WINDOW", "target has no accessible window") }
        guard secure || sensitivity == .dialog else { keepFeed = visual; return ok(id, ["required": false]) }
        if secure { capturesRestricted = true }
        let keyboard = !secure && ["type", "press"].contains(kind)
        let focused = keyboard ? focusedElement(pid: pid) : nil
        let element = (action["ref"] as? String).flatMap { map.element($0) } ?? focused
        guard ["fill-secret", "press-action", "set-value"].contains(kind) || keyboard,
              let el = element, containsElement(window, el),
              action["ref"] == nil ? focused != nil : oldElement.map({ CFEqual($0, el) }) == true else {
            return fail(id, "SECURE_ACTION_UNSUPPORTED", "use a current element ref with click, action, set-value or fill-secret; keys, menus and coordinates are not supported on approval screens")
        }
        if kind == "fill-secret" {
            guard elementIsSecure(el) else { return fail(id, "NOT_SECURE_FIELD", "fill-secret requires a password field") }
            guard let name = action["secret"] as? String, secrets[name] != nil else { return fail(id, "SECRET_UNAVAILABLE", secretMissing) }
        }
        let target = selectedTarget ?? ApprovalTarget(pid: pid, window: window, root: approvalRoot(el, window: window))
        let approval = UUID().uuidString
        pendingApproval = PendingApproval(id: approval, target: target, element: el, action: action, snapshot: approvalSnapshot(target, el, action, tree))
        let app = NSRunningApplication(processIdentifier: pid)
        let summary = [app?.bundleIdentifier ?? app?.localizedName ?? "App", axString(target.root, kAXTitleAttribute) ?? axString(window, kAXTitleAttribute) ?? "",
                       axString(el, kAXTitleAttribute) ?? axString(el, kAXDescriptionAttribute) ?? "", kind,
                       action["action"] as? String ?? "", action["secret"] as? String ?? "", action["value"] as? String ?? "",
                       action["key"] as? String ?? "", action["text"] as? String ?? "",
                       (action["modifiers"] as? [String] ?? []).joined(separator: "+")].filter { !$0.isEmpty }.joined(separator: " · ")
        return ok(id, ["required": true, "approval": approval, "summary": summary, "sensitive": true])
    case "cancel-approval":
        pendingApproval = nil
        return ok(id, ["cancelled": true])
    case "secrets":
        var next = secrets
        for (name, value) in req["values"] as? [String: String] ?? [:] where !value.isEmpty { next[name] = value }
        guard let pattern = secretRegex(Array(next.values)) else { return fail(id, "SECRET_UNAVAILABLE", "the new secret could not be hidden; nothing changed") }
        secrets = next
        secretPattern = pattern
        return ok(id, ["names": secrets.keys.sorted()])
    case "observe":
        guard let pidN = req["pid"] as? Int else { return fail(id, "BAD_REQUEST", "missing pid") }
        guard let tree = observeTree(pid: pid_t(pidN), map: map) else {
            return fail(id, "NO_WINDOW", "target has no accessible key window")
        }
        return ok(id, ["tree": tree, "env": environment()])
    case "changes":
        guard let pidN = req["pid"] as? Int else { return fail(id, "BAD_REQUEST", "missing pid") }
        let ms = min(2000, max(10, (req["ms"] as? NSNumber)?.doubleValue ?? 500))
        return ok(id, ["changed": awaitChange(pid: pid_t(pidN), ms: ms)])
    case "say":
        VirtualCursor.shared.say(req["text"] as? String ?? "")
        return ok(id, [:])
    case "mark":
        guard let pidN = req["pid"] as? Int else { return fail(id, "BAD_REQUEST", "missing pid") }
        do { return ok(id, try markUp(pid: pid_t(pidN), req["marks"] as? [[String: Any]] ?? [], seconds: (req["seconds"] as? NSNumber)?.doubleValue ?? 12)) }
        catch ActError.message(let code, let msg) { return fail(id, code, msg) }
        catch { return fail(id, "MARK_FAILED", "\(error)") }
    case "look":
        guard let pidN = req["pid"] as? Int else { return fail(id, "BAD_REQUEST", "missing pid") }
        lastLook.removeValue(forKey: pid_t(pidN))
        guard let window = keyWindowElement(forPid: pid_t(pidN)),
              observeTree(pid: pid_t(pidN), map: map, inspecting: window) != nil else {
            return fail(id, "SECURE_CAPTURE_REFUSED", "the complete window could not be inspected; no image was returned")
        }
        guard !capturesRestricted, selectedTarget == nil, !securityProcess(pid_t(pidN)) else {
            return fail(id, "SECURE_CAPTURE_REFUSED", "pixels are disabled after a sensitive screen; use the redacted accessibility observation")
        }
        guard #available(macOS 14.0, *) else { return fail(id, "UNSUPPORTED_OS", "window capture needs macOS 14+") }
        var capture: WindowImage?
        if let live = livePNG(pid: pid_t(pidN), window: window) {
            endFeed()
            capture = live
        } else {
            endFeed()
            let sem = DispatchSemaphore(value: 0)
            if liveOnlyPID == nil { ensureDrawn(pid_t(pidN)) }
            captureKeyWindowPNG(pid: pid_t(pidN), window: window) { capture = $0; sem.signal() }
            sem.wait()
            if liveOnlyPID == nil { hideAgain(pid_t(pidN)) }
        }
        guard let capture else { return fail(id, "CAPTURE_FAILED", "window capture failed (Screen Recording permission?)") }
        guard observeTree(pid: pid_t(pidN), map: map, inspecting: window) != nil,
              let current = keyWindowElement(forPid: pid_t(pidN)), CFEqual(current, window),
              !capturesRestricted, !callerGone() else {
            return fail(id, "SECURE_CAPTURE_REFUSED", "the window changed or could not be inspected during capture; no image was returned")
        }
        let m = capture.fields, data = capture.data
        if m["staged"] as? Bool != true, let f = m["frame"] as? [String: Double], let tiles = capture.tiles {
            lastLook[pid_t(pidN)] = LookFrame(window: window, frame: CGRect(x: f["x"]!, y: f["y"]!, width: f["width"]!, height: f["height"]!),
                                              target: capture.target, tiles: tiles)
        }
        return ok(id, ["image": ["mimeType": "image/png", "data": data.base64EncodedString(),
                                 "width": m["width"] ?? 0, "height": m["height"] ?? 0],
                       "frame": capture.tiles == nil ? NSNull() : m["frame"] ?? NSNull(), "matchedTree": m["matchedTree"] ?? false,
                       "liveFrames": m["liveFrames"] ?? 0,
                       "staged": m["staged"] ?? false,
                       "env": environment()])
    case "act", "commit-approval":
        var approved = false
        var request = req
        if op == "commit-approval" {
            let held = pendingApproval
            pendingApproval = nil
            guard let held = held, req["approval"] as? String == held.id, targetIsLive(held.target),
                  let current = keyWindowElement(forPid: held.target.pid), CFEqual(current, held.target.window),
                  let tree = observeTree(pid: held.target.pid, map: map),
                  let el = (held.action["ref"] as? String).flatMap({ map.element($0) }) ?? focusedElement(pid: held.target.pid),
                  CFEqual(el, held.element), approvalSnapshot(held.target, el, held.action, tree) == held.snapshot else {
                return fail(id, "APPROVAL_TARGET_CHANGED", "the confirmed window or control changed; observe and confirm again")
            }
            request = ["pid": Int(held.target.pid), "action": held.action]
            approved = true
        }
        guard let pidN = request["pid"] as? Int, let action = request["action"] as? [String: Any] else {
            return fail(id, "BAD_REQUEST", "missing pid or action")
        }
        if liveTicket == nil { awaitQuiet(pid_t(pidN)) }
        if let kind = action["kind"] as? String { tellHands(["kind": kind]) }
        Board.shared.clear(fixedOnly: true)
        let t0 = nowMs()
        if liveTicket == nil { _ = observer(for: pid_t(pidN)) }
        CFRunLoopRunInMode(.defaultMode, 0, true)
        axNotifications = 0
        axFeedback = 0
        axTransition = 0
        var info: [String: Any] = [:]
        let aboveBefore = liveTicket == nil ? pidsAboveFront() : []
        let windowsBefore = windowsAndSheets(pid_t(pidN))
        let control = liveTicket == nil ? ControlFeedback(action, map: map) : nil
        guard !callerGone() else { return fail(id, "CANCELLED", "cancelled before input") }
        let watch = liveTicket == nil ? TopWatch(target: pid_t(pidN), before: aboveBefore) : nil
        do { info = try performAction(pid: pid_t(pidN), action: action, map: map, approved: approved) }
        catch ActError.message(let code, let msg) { _ = watch?.stop(); if liveTicket == nil { _ = keepUserWindowOnTop(pid_t(pidN), aboveBefore) }; return fail(id, code, msg) }
        catch { _ = watch?.stop(); return fail(id, "ACT_FAILED", "\(error)") }
        var raised = liveTicket == nil ? keepUserWindowOnTop(pid_t(pidN), aboveBefore) : nil
        let kind = action["kind"] as? String ?? ""
        let key = (action["key"] as? String ?? "").lowercased()
        let long = kind == "menu" || (kind == "press" && ["return", "enter"].contains(key)) ||
            (info["keys"] as? [String] ?? []).contains("return") || info["menuItem"] != nil
        let settleMs: Double
        if liveTicket != nil, let live = liveControl {
            let start = nowMs()
            if let feed = live.feed {
                feed.waitForChange(from: live.version, milliseconds: 40)
            } else {
                CFRunLoopRunInMode(.defaultMode, 0.008, true)
            }
            CFRunLoopRunInMode(.defaultMode, 0, true)
            settleMs = nowMs() - start
        } else {
            settleMs = settle(pid: pid_t(pidN), long: long, control: control)
        }
        if let w = watch?.stop() { raised = (raised ?? true) && w }
        let opened = openedWindows(pid_t(pidN), before: windowsBefore)
        if !opened.isEmpty { info["openedWindows"] = opened }
        if liveTicket == nil, let late = keepUserWindowOnTop(pid_t(pidN), aboveBefore) { raised = (raised ?? true) && late }
        if let r = raised {
            info["raisedOverUser"] = true; info["orderRestored"] = r
            raisesOnPointer.insert(pid_t(pidN))
        }
        if bgApp(pid_t(pidN)) != nil, keepOffUserScreen(pid_t(pidN)) > 0 { info["panelKeptOffScreen"] = true }

        liveWindow?.fence = mach_absolute_time()
        let actMs = nowMs() - t0
        let tree = observeTree(pid: pid_t(pidN), map: map)
        if liveTicket == nil { hideAgain(pid_t(pidN)) }
        var after = environment(fast: liveTicket != nil)
        var extra: [String: Any] = [:]
        if liveTicket == nil, let was = before["frontmostPid"] as? Int, was != pidN, (after["frontmostPid"] as? Int) == pidN,
           !userSwitchedSince(seconds: (nowMs() - t0) / 1000) {
            extra["selfActivated"] = true
            extra["restored"] = giveFrontBack(to: pid_t(was), from: pid_t(pidN), window: userWindow)
            after = environment()
        } else if liveTicket == nil, let r = restoreUserStage(before["frontmostPid"] as? Int, since: t0, window: userWindow) {
            extra["stageRestored"] = r
            after = environment()
        }
        if liveTicket != nil && (before["frontmostPid"] as? Int != after["frontmostPid"] as? Int ||
                                 before["frontmostWindowId"] as? Int != after["frontmostWindowId"] as? Int) {
            extra["liveFocusChanged"] = true
            stopControl()
        }
        if !backgroundPreserved(before, after), userInputSince(seconds: (nowMs() - envStart) / 1000) { extra["userInput"] = true }
        var result: [String: Any] = ["actionMs": actMs, "settleMs": settleMs, "env": after, "envBefore": before,
                                      "backgroundPreserved": backgroundPreserved(before, after)]
        if capturesRestricted { result["sensitive"] = true }
        for (k, v) in extra { result[k] = v }
        for (k, v) in info { result[k] = v }
        if let tree = tree { result["tree"] = tree } else { result["treeError"] = "NO_WINDOW" }
        keepFeed = tree != nil && opened.isEmpty && result["backgroundPreserved"] as? Bool == true
        return ok(id, result)
    case "release":
        guard let pidN = req["pid"] as? Int else { return fail(id, "BAD_REQUEST", "missing pid") }
        let t0 = nowMs()
        if bgApp(pid_t(pidN)) != nil { releaseBackground(pid_t(pidN)) }
        else if isLaunchedReal(pid_t(pidN)) { releaseReal(pid_t(pidN)) }
        else { hideAgain(pid_t(pidN)) }
        if liveOnlyPID == nil { rescueStrayWindows() }
        liveOnlyPID = nil
        return ok(id, ["released": true, "releaseMs": nowMs() - t0])
    case "selfcheck":
        let pidN = req["pid"] as? Int
        var result: [String: Any] = ["env": before, "axTrusted": AXIsProcessTrusted(),
                                     "screenRecording": CGPreflightScreenCaptureAccess()]
        if let pidN = pidN {
            let t0 = nowMs()
            let tree = observeTree(pid: pid_t(pidN), map: map)
            result["observeMs"] = nowMs() - t0
            if let tree = tree {
                let bytes = try! JSONSerialization.data(withJSONObject: tree).count
                result["treeBytes"] = bytes
                result["nodeCount"] = countNodes(tree)
            }
        }
        result["envAfter"] = environment()
        result["backgroundPreserved"] = backgroundPreserved(before, (result["envAfter"] as! [String: Any]))
        return ok(id, result)
    default:
        return fail(id, "BAD_OP", "unknown op \(op)")
    }
}

func countNodes(_ node: [String: Any]) -> Int {
    var n = 1
    if let kids = node["children"] as? [[String: Any]] { for k in kids { n += countNodes(k) } }
    return n
}

@discardableResult func keepOffUserScreen(_ pid: pid_t) -> Int {
    let bd = Backdrop.shared
    guard bd.displayID != 0 else { return 0 }
    let infos = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    let stray = infos.contains { w in
        guard (w[kCGWindowOwnerPID as String] as? Int32) == pid, ((w[kCGWindowAlpha as String] as? Double) ?? 1) > 0,
              let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b),
              r.width > 1, r.height > 1, !bd.contains(r) else { return false }
        let layer = (w[kCGWindowLayer as String] as? Int) ?? 0
        let menuBar = (layer == Int(CGWindowLevelForKey(.mainMenuWindow)) || layer == Int(CGWindowLevelForKey(.statusWindow))) && r.height <= 50
        return !menuBar
    }
    guard stray else { return 0 }
    let target = CGDisplayBounds(bd.displayID)
    var winsRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute as CFString, &winsRef) == .success,
          let wins = winsRef as? [AXUIElement] else { return 0 }
    var moved = 0
    for win in wins {
        guard let f = axFrame(win), f.width > 1, f.height > 1, !bd.contains(f) else { continue }
        let center = CGPoint(x: f.midX, y: f.midY)
        let from = onlineDisplays().map { CGDisplayBounds($0) }.first { $0.contains(center) } ?? CGDisplayBounds(CGMainDisplayID())
        var origin = CGPoint(x: target.minX + (f.minX - from.minX), y: target.minY + (f.minY - from.minY))
        origin.x = max(target.minX, min(origin.x, target.maxX - min(f.width, target.width)))
        origin.y = max(target.minY, min(origin.y, target.maxY - min(f.height, target.height)))
        if let pv = AXValueCreate(.cgPoint, &origin), AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, pv) == .success { moved += 1 }
    }
    if moved > 0 { dbgLog("kept \(moved) window(s) of \(pid) off the user's screen") }
    return moved
}

func userDisplayBounds() -> [CGRect] {
    let own = onlineDisplays().filter { !Backdrop.isOurs($0) }.map { CGDisplayBounds($0) }
    return own.isEmpty ? [CGDisplayBounds(CGMainDisplayID())] : own
}

let arrowRoom = CGSize(width: 24, height: 32)
func nearestUserPoint(_ p: CGPoint, in screens: [CGRect]) -> CGPoint {
    screens.map { s in
        CGPoint(x: min(max(p.x, s.minX), s.maxX - min(arrowRoom.width, s.width / 2)),
                y: min(max(p.y, s.minY), s.maxY - min(arrowRoom.height, s.height / 2)))
    }
    .min { hypot($0.x - p.x, $0.y - p.y) < hypot($1.x - p.x, $1.y - p.y) } ?? p
}

func putBack(_ p: CGPoint, last: CGPoint?, screens: [CGRect]) -> CGPoint {
    guard let last, let s = screens.first(where: { $0.contains(last) }) else { return nearestUserPoint(p, in: screens) }
    return CGPoint(x: min(max(p.x, s.minX), s.maxX - 1), y: min(max(p.y, s.minY), s.maxY - 1))
}

func apart(_ off: [CGRect], from screens: [CGRect]) -> [CGRect] {
    off.filter { o in !screens.contains { s in let i = s.intersection(o); return !i.isNull && i.width > 0 && i.height > 0 } }
}

func rescued(_ p: CGPoint, home: CGPoint?, off: [CGRect], screens: [CGRect]) -> CGPoint? {
    guard !screens.isEmpty, off.contains(where: { $0.contains(p) }) else { return nil }
    if let home, screens.contains(where: { $0.contains(home) }) { return home }
    return nearestUserPoint(p, in: screens)
}

func rescuePointer() {
    if let t = keeperTap, !CGEvent.tapIsEnabled(tap: t) { CGEvent.tapEnable(tap: t, enable: true) }
    guard let p = CGEvent(source: nil)?.location else { return }
    let displays = onlineDisplays()
    let screens = displays.filter { !Backdrop.isOurs($0) && CGDisplayIsActive($0) != 0 }.map { CGDisplayBounds($0) }
    let off = apart(displays.filter(Backdrop.isOurs).map { CGDisplayBounds($0) }, from: screens)
    guard let back = rescued(p, home: keeperHome, off: off, screens: screens) else {
        if screens.contains(where: { $0.contains(p) }), !off.contains(where: { $0.contains(p) }) { keeperHome = p }
        return
    }
    CGWarpMouseCursorPosition(back)
    CGAssociateMouseAndMouseCursorPosition(1)
    keeperLast = (back, nowMs())
    dbgLog("keeper: pointer left at \(Int(p.x)),\(Int(p.y)) brought back to \(Int(back.x)),\(Int(back.y))")
}

func clearedOrigin(_ f: CGRect, off: [CGRect], screen: CGRect) -> CGPoint? {
    guard off.contains(where: { $0.intersects(f) }) else { return nil }
    var o = f.origin
    for b in off where b.intersects(CGRect(origin: o, size: f.size)) {
        let left = CGRect(origin: o, size: f.size).maxX - b.minX, up = CGRect(origin: o, size: f.size).maxY - b.minY
        if left <= up { o.x -= left } else { o.y -= up }
    }
    o.x = max(screen.minX, min(o.x, screen.maxX - min(f.width, screen.width)))
    o.y = max(screen.minY, min(o.y, screen.maxY - min(f.height, screen.height)))
    return o
}

func keepUserOffBackdrop() -> Never {
    let mask = [CGEventType.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .leftMouseUp]
        .reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    let callback: CGEventTapCallBack = { _, type, event, _ in
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let t = keeperTap { CGEvent.tapEnable(tap: t, enable: true) }
            return Unmanaged.passUnretained(event)
        }
        let screens = userDisplayBounds()
        let off = apart(onlineDisplays().filter(Backdrop.isOurs).map { CGDisplayBounds($0) }, from: screens)
        let p = event.location
        let now = nowMs()
        if off.contains(where: { $0.contains(p) }) {
            let fresh = keeperLast.flatMap { now - $0.at < 1000 ? $0.p : nil }
            let back = putBack(p, last: fresh, screens: screens)
            event.location = back
            CGWarpMouseCursorPosition(CGPoint(x: back.x - 1, y: back.y))
            CGWarpMouseCursorPosition(back)
            keeperLast = (back, now)
            dbgLog("keeper: pointer \(Int(p.x)),\(Int(p.y)) put back at \(Int(back.x)),\(Int(back.y))")
            CGAssociateMouseAndMouseCursorPosition(1)
        } else {
            keeperLast = (p, now)
        }
        if type == .leftMouseUp, !off.isEmpty, let front = NSWorkspace.shared.frontmostApplication?.processIdentifier {
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.15) { pullBackWindows(of: front) }
        }
        return Unmanaged.passUnretained(event)
    }
    let tapRef = CGEvent.tapCreate(tap: .cghidEventTap, place: .headInsertEventTap, options: .defaultTap,
                               eventsOfInterest: mask, callback: callback, userInfo: nil)
    if let tap = tapRef {
        keeperTap = tap
        CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        dbgLog("keeper: watching the pointer, display \(Backdrop.shared.displayID)")
    } else {
        dbgLog("keeper: no event tap")
    }
    let rescue = Timer(timeInterval: 0.25, repeats: true) { _ in rescuePointer() }
    rescue.tolerance = 0.05
    RunLoop.main.add(rescue, forMode: .common)
    Thread.detachNewThread {
        while true {
            sleep(1)
            let dragging = [CGMouseButton.left, .right, .center].contains { CGEventSource.buttonState(.combinedSessionState, button: $0) }
            if !dragging, let front = NSWorkspace.shared.frontmostApplication?.processIdentifier { pullBackWindows(of: front) }
        }
    }
    CFRunLoopRun()
    exit(0)
}
var keeperTap: CFMachPort?
var keeperLast: (p: CGPoint, at: Double)?
var keeperHome: CGPoint?

func pullBackWindows(of pid: pid_t) {
    guard !isJobCopy(pid) else { return }
    let screens = userDisplayBounds()
    let off = apart(onlineDisplays().filter(Backdrop.isOurs).map { CGDisplayBounds($0) }, from: screens)
    var winsRef: CFTypeRef?
    guard !off.isEmpty, AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXWindowsAttribute as CFString, &winsRef) == .success,
          let wins = winsRef as? [AXUIElement] else { return }
    for win in wins {
        guard let f = axFrame(win), f.width > 1, f.height > 1 else { continue }
        let screen = screens.max { $0.intersection(f).area < $1.intersection(f).area } ?? screens[0]
        guard var o = clearedOrigin(f, off: off, screen: screen), let v = AXValueCreate(.cgPoint, &o) else { continue }
        let r = AXUIElementSetAttributeValue(win, kAXPositionAttribute as CFString, v)
        dbgLog("keeper: window of \(pid) at \(Int(f.minX)),\(Int(f.minY)) moved back to \(Int(o.x)),\(Int(o.y)) (\(r.rawValue))")
    }
}

extension CGRect { var area: CGFloat { isNull ? 0 : width * height } }

func startWindowKeeper() {
    Thread.detachNewThread {
        var tick = 0
        while true {
            usleep(250_000)
            bgLock.lock(); let pids = Array(bgApps.keys); let real = launchedApps.union(offscreenApps); bgLock.unlock()
            for p in pids { keepOffUserScreen(p) }
            tick += 1
            if tick % 4 == 0 { JobSound.keepQuiet(Set(pids).union(real)) }
        }
    }
}

enum JobSound {
    static var taps: [AudioObjectID: (tap: AudioObjectID, device: AudioObjectID)] = [:]
    static var failed = Set<AudioObjectID>()
    static var failures = 0
    static var refused: Bool { failures >= 3 }

    static func keepQuiet(_ apps: Set<pid_t>) {
        guard #available(macOS 14.2, *), !refused else { return }
        let clients = apps.isEmpty ? [] : audioClients().filter { descends($0.pid, from: apps) }.map(\.object)
        for (object, held) in taps where !clients.contains(object) {
            AudioHardwareDestroyAggregateDevice(held.device)
            AudioHardwareDestroyProcessTap(held.tap)
            taps[object] = nil
        }
        for object in clients where taps[object] == nil && !failed.contains(object) {
            let d = CATapDescription(stereoMixdownOfProcesses: [object])
            d.isPrivate = true
            d.muteBehavior = .muted
            d.name = "Ondra: a job's app, muted"
            var tap = AudioObjectID(kAudioObjectUnknown)
            var status = AudioHardwareCreateProcessTap(d, &tap)
            var device = AudioObjectID(kAudioObjectUnknown)
            if status == noErr, tap != kAudioObjectUnknown {
                let holder: [String: Any] = [
                    kAudioAggregateDeviceNameKey: "Ondra: a job's app, muted", kAudioAggregateDeviceUIDKey: "dev.3xhaust.ondra.mute.\(UUID().uuidString)",
                    kAudioAggregateDeviceIsPrivateKey: true, kAudioAggregateDeviceTapAutoStartKey: true,
                    kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: d.uuid.uuidString]],
                ]
                status = AudioHardwareCreateAggregateDevice(holder as CFDictionary, &device)
                if status != noErr || device == kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap); tap = AudioObjectID(kAudioObjectUnknown) }
            }
            guard tap != kAudioObjectUnknown else {
                dbgLog("sound: no muted tap for \(object) (\(status))")
                failed.insert(object); failures += 1
                if refused { return }
                continue
            }
            taps[object] = (tap, device); failures = 0
            dbgLog("sound: muted audio client \(object)")
        }
    }

    static func audioClients() -> [(object: AudioObjectID, pid: pid_t)] {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList,
                                                 mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr, size > 0 else { return [] }
        var objects = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &objects) == noErr else { return [] }
        return objects.compactMap { object in
            var a = AudioObjectPropertyAddress(mSelector: kAudioProcessPropertyPID, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
            var pid: pid_t = 0
            var n = UInt32(MemoryLayout<pid_t>.size)
            return AudioObjectGetPropertyData(object, &a, 0, nil, &n, &pid) == noErr && pid > 0 ? (object, pid) : nil
        }
    }

    static func descends(_ pid: pid_t, from apps: Set<pid_t>) -> Bool {
        var p = pid
        for _ in 0..<16 {
            if apps.contains(p) { return true }
            var info = proc_bsdinfo()
            let size = Int32(MemoryLayout<proc_bsdinfo>.size)
            guard proc_pidinfo(p, PROC_PIDTBSDINFO, 0, &info, size) == size else { return false }
            let parent = pid_t(info.pbi_ppid)
            if parent <= 1 || parent == p { return false }
            p = parent
        }
        return false
    }
}

func restoreUserStage(_ wasFront: Int?, since t0: Double, window: AXUIElement? = nil) -> Bool? {
    guard let was = wasFront, was > 0,
          let now = NSWorkspace.shared.frontmostApplication?.processIdentifier, Int(now) != was,
          bgApp(now) != nil || isLaunchedReal(now),
          !userSwitchedSince(seconds: (nowMs() - t0) / 1000),
          let prev = NSRunningApplication(processIdentifier: pid_t(was)), !prev.isTerminated else { return nil }
    dbgLog("stage: front went \(was) → \(now), giving it back")
    return giveFrontBack(to: pid_t(was), from: now, window: window)
}

func pidsAboveFront() -> Set<Int32> {
    guard let front = NSWorkspace.shared.frontmostApplication?.processIdentifier,
          let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
    var above = Set<Int32>()
    for w in info {
        guard (w[kCGWindowLayer as String] as? Int) == 0, let p = w[kCGWindowOwnerPID as String] as? Int32 else { continue }
        if p == front { return above }
        if ((w[kCGWindowAlpha as String] as? Double) ?? 1) > 0 { above.insert(p) }
    }
    return above
}

func keepUserWindowOnTop(_ target: pid_t, _ before: Set<Int32>) -> Bool? {
    guard !before.contains(target), pidsAboveFront().contains(target),
          let front = NSWorkspace.shared.frontmostApplication?.processIdentifier, front != target else { return nil }
    let app = AXUIElementCreateApplication(front)
    var w: CFTypeRef?
    for attr in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] where w == nil {
        if AXUIElementCopyAttributeValue(app, attr as CFString, &w) != .success { w = nil }
    }
    guard let win = w, CFGetTypeID(win) == AXUIElementGetTypeID() else { return false }
    _ = AXUIElementPerformAction(win as! AXUIElement, kAXRaiseAction as CFString)
    for _ in 0..<10 {
        if !pidsAboveFront().contains(target) { return true }
        usleep(10_000)
    }
    return false
}

final class TopWatch {
    private let lock = NSLock()
    private var running = true
    private var raised: Bool?
    private let done = DispatchSemaphore(value: 0)
    init(target: pid_t, before: Set<Int32>) {
        let t = Thread { [self] in
            while self.isRunning() {
                if let r = keepUserWindowOnTop(target, before) { self.note(r) }
                usleep(4_000)
            }
            self.done.signal()
        }
        t.start()
    }
    private func isRunning() -> Bool { lock.lock(); defer { lock.unlock() }; return running }
    private func note(_ restored: Bool) { lock.lock(); raised = (raised ?? true) && restored; lock.unlock() }
    func stop() -> Bool? {
        lock.lock(); running = false; lock.unlock()
        _ = done.wait(timeout: .now() + 0.3)
        lock.lock(); defer { lock.unlock() }
        return raised
    }
}

func backgroundPreserved(_ a: [String: Any], _ b: [String: Any]) -> Bool {
    func s(_ d: [String: Any], _ k: String) -> String { String(describing: d[k] ?? "") }
    let frontSame = s(a, "frontmostPid") == s(b, "frontmostPid")
    let keySame = a["frontmostWindowId"] != nil && b["frontmostWindowId"] != nil
        ? s(a, "frontmostWindowId") == s(b, "frontmostWindowId")
        : s(a, "frontmostKeyWindow") == s(b, "frontmostKeyWindow")
    let ma = a["mouse"] as? [String: Double] ?? [:], mb = b["mouse"] as? [String: Double] ?? [:]
    let mouseSame = (ma["x"] ?? 0) == (mb["x"] ?? -1) && (ma["y"] ?? 0) == (mb["y"] ?? -1)
    return frontSame && keySame && mouseSame
}

final class DragTile: NSView, NSDraggingSource {
    let url: URL
    init(url: URL, name: String) {
        self.url = url
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 10
        layer?.backgroundColor = NSColor.white.withAlphaComponent(0.06).cgColor
        layer?.borderColor = NSColor.white.withAlphaComponent(0.09).cgColor
        layer?.borderWidth = 1
        let icon = NSImageView(image: NSWorkspace.shared.icon(forFile: url.path))
        icon.imageScaling = .scaleProportionallyUpOrDown
        let label = NSTextField(labelWithString: name)
        label.font = .systemFont(ofSize: 14, weight: .semibold)
        label.textColor = .labelColor
        for v in [icon, label] { v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v) }
        NSLayoutConstraint.activate([
            icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12), icon.centerYAnchor.constraint(equalTo: centerYAnchor),
            icon.widthAnchor.constraint(equalToConstant: 28), icon.heightAnchor.constraint(equalToConstant: 28),
            label.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 10), label.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func mouseDown(with event: NSEvent) {}
    override func mouseDragged(with event: NSEvent) {
        let item = NSDraggingItem(pasteboardWriter: url as NSURL)
        let image = NSImage(size: bounds.size, flipped: false) { _ in
            if let rep = self.bitmapImageRepForCachingDisplay(in: self.bounds) {
                self.cacheDisplay(in: self.bounds, to: rep); rep.draw(in: self.bounds)
            }
            return true
        }
        item.setDraggingFrame(bounds, contents: image)
        beginDraggingSession(with: [item], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
}

final class GuidePanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

func runGuide(_ args: [String]) -> Never {
    func arg(_ k: String) -> String? { args.firstIndex(of: k).flatMap { $0 + 1 < args.count ? args[$0 + 1] : nil } }
    let pane = args.first(where: { $0 == "accessibility" || $0 == "screen" }) ?? "accessibility"
    guard let appPath = arg("--app") else { exit(2) }
    let url = URL(fileURLWithPath: appPath)
    let name = (Bundle(url: url)?.infoDictionary?["CFBundleName"] as? String) ?? url.deletingPathExtension().lastPathComponent
    let title = arg("--title") ?? "Drag \(name) into the list", sub = arg("--sub") ?? "Then turn it on."
    let granted = { pane == "screen" ? CGPreflightScreenCaptureAccess() : AXIsProcessTrusted() }
    let testFrame = ProcessInfo.processInfo.environment["ONDRA_GUIDE_FRAME"].map { s -> CGRect in
        let n = s.split(separator: ",").compactMap { Double($0) }; return CGRect(x: n[0], y: n[1], width: n[2], height: n[3])
    }

    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let W: CGFloat = 420, H: CGFloat = 132
    let panel = GuidePanel(contentRect: NSRect(x: 0, y: 0, width: W, height: H), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isOpaque = false; panel.backgroundColor = .clear; panel.hasShadow = true
    panel.level = .floating; panel.hidesOnDeactivate = false
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
    panel.appearance = NSAppearance(named: .darkAqua)
    let bg = NSView(frame: NSRect(x: 0, y: 0, width: W, height: H))
    bg.wantsLayer = true; bg.layer?.cornerRadius = 12; bg.layer?.masksToBounds = true
    bg.layer?.backgroundColor = NSColor(white: 0.11, alpha: 0.98).cgColor
    bg.layer?.borderColor = NSColor.white.withAlphaComponent(0.08).cgColor; bg.layer?.borderWidth = 1
    panel.contentView = bg

    let badge = NSView(); badge.wantsLayer = true
    badge.layer?.cornerRadius = 16; badge.layer?.backgroundColor = NSColor.systemBlue.withAlphaComponent(0.18).cgColor
    let arrow = NSImageView(image: NSImage(systemSymbolName: "arrow.up", accessibilityDescription: nil) ?? NSImage())
    arrow.symbolConfiguration = .init(pointSize: 14, weight: .semibold); arrow.contentTintColor = .systemBlue
    let t1 = NSTextField(labelWithString: title); t1.font = .systemFont(ofSize: 14, weight: .semibold); t1.textColor = .labelColor
    let t2 = NSTextField(labelWithString: sub); t2.font = .systemFont(ofSize: 12.5); t2.textColor = .secondaryLabelColor
    for l in [t1, t2] { l.lineBreakMode = .byTruncatingTail; l.maximumNumberOfLines = 1 }
    let tile = DragTile(url: url, name: name)
    for v in [badge, arrow, t1, t2, tile] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false; bg.addSubview(v) }
    NSLayoutConstraint.activate([
        badge.leadingAnchor.constraint(equalTo: bg.leadingAnchor, constant: 16), badge.topAnchor.constraint(equalTo: bg.topAnchor, constant: 16),
        badge.widthAnchor.constraint(equalToConstant: 32), badge.heightAnchor.constraint(equalToConstant: 32),
        arrow.centerXAnchor.constraint(equalTo: badge.centerXAnchor), arrow.centerYAnchor.constraint(equalTo: badge.centerYAnchor),
        t1.leadingAnchor.constraint(equalTo: badge.trailingAnchor, constant: 12), t1.trailingAnchor.constraint(lessThanOrEqualTo: bg.trailingAnchor, constant: -16),
        t1.topAnchor.constraint(equalTo: bg.topAnchor, constant: 15),
        t2.leadingAnchor.constraint(equalTo: t1.leadingAnchor), t2.trailingAnchor.constraint(lessThanOrEqualTo: bg.trailingAnchor, constant: -16),
        t2.topAnchor.constraint(equalTo: t1.bottomAnchor, constant: 2),
        tile.leadingAnchor.constraint(equalTo: bg.leadingAnchor, constant: 16), tile.trailingAnchor.constraint(equalTo: bg.trailingAnchor, constant: -16),
        tile.bottomAnchor.constraint(equalTo: bg.bottomAnchor, constant: -16), tile.heightAnchor.constraint(equalToConstant: 48),
    ])

    let started = Date()
    var settingsSeen = Date()
    func settingsWindow() -> CGRect? {
        if let f = testFrame { return f }
        guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first?.processIdentifier else { return nil }
        let list = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
        return list.filter { ($0[kCGWindowOwnerPID as String] as? pid_t) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
            .compactMap { w -> CGRect? in
                guard let b = w[kCGWindowBounds as String] as? NSDictionary else { return nil }
                return CGRect(dictionaryRepresentation: b)
            }
            .max { $0.width * $0.height < $1.width * $1.height }
    }
    let tick = Timer(timeInterval: 0.25, repeats: true) { _ in
        if (testFrame == nil && granted()) || Date().timeIntervalSince(started) > 600 { exit(0) }
        let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
        guard let win = settingsWindow() else {
            panel.orderOut(nil)
            if Date().timeIntervalSince(settingsSeen) > 4 { exit(0) }
            return
        }
        settingsSeen = Date()
        guard testFrame != nil || front == "com.apple.systempreferences" else { panel.orderOut(nil); return }
        let left: CGFloat = 269, right: CGFloat = 21, bottom: CGFloat = 20
        let w = max(W, win.width - left - right)
        let x = win.width - left - right >= W ? win.minX + left : win.midX - W / 2
        let top = NSScreen.screens.first?.frame.maxY ?? 0
        let frame = NSRect(x: x, y: top - (win.maxY - bottom), width: w, height: H)
        if panel.frame != frame { panel.setFrame(frame, display: true) }
        if !panel.isVisible { panel.orderFrontRegardless() }
    }
    RunLoop.main.add(tick, forMode: .common)
    tick.fire()
    app.run()
    exit(0)
}

if CommandLine.arguments.contains("--guide") { runGuide(CommandLine.arguments) }

if CommandLine.arguments.contains("--version") {
    print("ondra-cuhost 0.4.7")
    exit(0)
}

if CommandLine.arguments.contains("--reap") {
    print("{\"reaped\":\(reapOrphanCopies())}")
    exit(0)
}

if CommandLine.arguments.contains("--hold-display") {
    guard Backdrop.shared.ensure(hold: true) else { exit(0) }
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1.5)
    Thread.detachNewThread { while readLine() != nil {}; exit(0) }
    keepUserOffBackdrop()
}

if let i = CommandLine.arguments.firstIndex(of: "--windows") {
    let name = i + 1 < CommandLine.arguments.count ? CommandLine.arguments[i + 1].lowercased() : ""
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1.5)
    var wins: [[String: Any]] = []
    let apps = NSWorkspace.shared.runningApplications.filter {
        ($0.localizedName ?? "").lowercased() == name || ($0.bundleIdentifier ?? "").lowercased() == name
    }
    for app in apps {
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        var list: CFTypeRef?
        guard AXUIElementCopyAttributeValue(ax, kAXWindowsAttribute as CFString, &list) == .success, let ws = list as? [AXUIElement] else { continue }
        for w in ws {
            var pos = CGPoint.zero, size = CGSize.zero
            var v: CFTypeRef?
            if AXUIElementCopyAttributeValue(w, kAXPositionAttribute as CFString, &v) == .success, let v { AXValueGetValue(v as! AXValue, .cgPoint, &pos) }
            if AXUIElementCopyAttributeValue(w, kAXSizeAttribute as CFString, &v) == .success, let v { AXValueGetValue(v as! AXValue, .cgSize, &size) }
            var t: CFTypeRef?
            let title = AXUIElementCopyAttributeValue(w, kAXTitleAttribute as CFString, &t) == .success ? (t as? String ?? "") : ""
            wins.append(["title": title, "pid": Int(app.processIdentifier), "accessible": true,
                         "bounds": ["x": Double(pos.x), "y": Double(pos.y), "width": Double(size.width), "height": Double(size.height)]])
        }
    }
    emit(["windows": wins])
    exit(0)
}
if CommandLine.arguments.contains("--displays") {
    let main = NSScreen.main
    let displays: [[String: Any]] = NSScreen.screens.map {
        ["width": Double($0.frame.width), "height": Double($0.frame.height), "scale": Double($0.backingScaleFactor), "main": $0 == main]
    }.sorted { ($0["main"] as? Bool ?? false) && !($1["main"] as? Bool ?? false) }
    print(jsonLine(["displays": displays]))
    exit(0)
}

let shutdownLock = NSLock()
func shutdown() -> Never {
    shutdownLock.lock()
    let t0 = nowMs()
    releaseAllBackground()
    hideAllAgain()
    dbgLog("shutdown: apps ended after \(Int(nowMs() - t0))ms")
    exit(0)
}

setbuf(stdout, nil)
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1.5)
let inbox = DispatchSemaphore(value: 0)
var queued: [[String: Any]?] = []
let reader = Thread {
    while let line = readLine(strippingNewline: true) {
        if line.isEmpty { continue }
        let obj = line.data(using: .utf8).flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }
        callerLock.lock()
        if let o = obj, o["op"] as? String == "cancel" {
            cancelledId = (o["target"]).map { "\($0)" } ?? ""
            callerLock.unlock()
            continue
        }
        queued.append(obj)
        callerLock.unlock()
        inbox.signal()
    }
    callerLock.lock(); callerClosed = true; callerLock.unlock()
    inbox.signal()
}
reader.start()
let worker = Thread {
    while true {
        inbox.wait()
        callerLock.lock()
        if queued.isEmpty { let closed = callerClosed; callerLock.unlock(); if closed { break } else { continue } }
        let next = queued.removeFirst()
        handlingId = next?["id"].map { "\($0)" } ?? ""
        callerLock.unlock()
        guard let obj = next else { emit(fail(nil, "BAD_JSON", "could not parse request")); continue }
        autoreleasepool { emit(handle(obj)) }
        callerLock.lock(); handlingId = ""; callerLock.unlock()
    }
    shutdown()
}
worker.stackSize = 8 << 20
worker.start()
DispatchQueue.global(qos: .utility).async { reapOrphanCopies() }
startWindowKeeper()
var signalSources: [DispatchSourceSignal] = []
for sig in [SIGTERM, SIGHUP, SIGINT] {
    signal(sig, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .global(qos: .userInitiated))
    source.setEventHandler { shutdown() }
    source.resume()
    signalSources.append(source)
}
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
