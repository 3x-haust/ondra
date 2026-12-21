import Foundation

struct Config {
    let session: String
    let cdp: String?
    let pin: Bool
    let idleMs: Double
    let executable: String?
    let initScripts: [String]
    let keychain: String?
    let streamPort: UInt16

    static func fromEnv(session: String, cdp: String?, pin: Bool) -> Config {
        let env = ProcessInfo.processInfo.environment
        let idle = env["ONDRA_BROWSER_IDLE_TIMEOUT_MS"].flatMap(Double.init) ?? 30 * 60 * 1000
        let scripts = (env["ONDRA_BROWSER_INIT_SCRIPTS"] ?? "").split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        return Config(session: session, cdp: cdp, pin: pin, idleMs: idle,
                      executable: env["ONDRA_BROWSER_EXECUTABLE_PATH"], initScripts: scripts,
                      keychain: env["ONDRA_BROWSER_KEYCHAIN"], streamPort: UInt16(env["ONDRA_BROWSER_STREAM_PORT"] ?? "") ?? 0)
    }
}

struct Route {
    let pattern: String
    let abort: Bool
    let body: String?
    let allowOrigin: String?
    let types: Set<String>

    var light: Bool { abort && pattern == "*" && !types.isEmpty && types.isSubset(of: ["image", "media", "font"]) }
}

struct Request {
    let args: [String]
    let cwd: String
    let stdin: String?
    var secrets: [String: String] = [:]
}

struct Outcome {
    var data: JSON
    var text: String
    init(_ data: JSON = [:], _ text: String = "✓ Done") { self.data = data; self.text = text }
}

final class Daemon {
    let config: Config
    let cdp: CDP
    private var chrome: Process?
    private var profileDir: String?
    let q = DispatchQueue(label: "ondra-browser.commands", autoreleaseFrequency: .workItem)
    let lock = NSRecursiveLock()

    var tabs: [String: Tab] = [:]
    var active: Tab?
    var tabIds: [String: Int] = [:]
    var nextTabId = 1
    var routes: [Route] = []
    var media: [JSON] = []
    var colorScheme: String?
    var extraHeaders: JSON = [:]
    var offline = false
    var viewport: JSON?
    var fitted: JSON?
    var geo: JSON?
    var userAgent: String?
    var lastUse = nowMs()
    var tidiedAt = 0.0
    var stream: StreamServer?
    var recorder: Recorder?
    var downloads: [String: JSON] = [:]
    var saved: [String: String] = [:]
    var choosers: [String: Int] = [:]
    var openers: [String: String] = [:]
    var notes: [String] = []
    var pendingPopup: (String, String)?
    var dialogAnswer: (accept: Bool, text: String?)?
    var ownSocket: ino_t = 0

    init(config: Config) throws {
        self.config = config
        var endpoint = config.cdp
        if endpoint == nil {
            let (proc, port, profile) = try Daemon.launchChrome(config)
            chrome = proc
            profileDir = profile
            endpoint = String(port)
        }
        cdp = try CDP(endpoint: endpoint!)
        cdp.onEvent = { [weak self] m, p, s in self?.event(m, p, s) }
        cdp.onClose = { [weak self] in self?.browserGone() }
        try cdp.call("Target.setDiscoverTargets", ["discover": true])
        stream = try? StreamServer(daemon: self, port: config.streamPort)
    }

    static func chromePath(_ config: Config) -> String? {
        var options: [String] = []
        if let e = config.executable { options.append(e) }
        options += ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                    "/Applications/Chromium.app/Contents/MacOS/Chromium",
                    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"]
        return options.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    static func launchChrome(_ config: Config) throws -> (Process, Int, String) {
        guard let exe = chromePath(config) else {
            throw BrowserError("No Chrome found: set ONDRA_BROWSER_EXECUTABLE_PATH or ONDRA_BROWSER_CDP")
        }
        let profile = "\(baseDir)/\(safeName(config.session))-profile"
        try? FileManager.default.removeItem(atPath: profile)
        try FileManager.default.createDirectory(atPath: profile, withIntermediateDirectories: true)
        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        var args = ["--user-data-dir=\(profile)", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
                    "--use-mock-keychain", "--password-store=basic", "--no-first-run", "--no-default-browser-check",
                    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows",
                    "--disable-renderer-backgrounding", "--window-size=1280,800"]
        if !exe.hasSuffix("chrome-headless-shell") { args.append("--headless=new") }
        args.append("about:blank")
        p.arguments = args
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()
        let file = "\(profile)/DevToolsActivePort"
        let port: Int = try poll(timeoutMs: 20000, what: "Chrome to start") {
            if !p.isRunning { throw BrowserError("Chrome exited right after starting") }
            guard let t = try? String(contentsOfFile: file, encoding: .utf8), let first = t.split(separator: "\n").first else { return nil }
            return Int(first)
        }
        return (p, port, profile)
    }

    func browserGone() {
        log("the browser connection closed")
        shutdown(code: 0)
    }

    func shutdown(code: Int32) {
        recorder?.stop()
        stream?.stop()
        if let c = chrome, c.isRunning {
            c.terminate()
            let until = nowMs() + 3000
            while c.isRunning && nowMs() < until { sleepMs(50) }
            if c.isRunning { kill(c.processIdentifier, SIGKILL) }
        }
        if let p = profileDir { try? FileManager.default.removeItem(atPath: p) }
        let _ = releaseSocket()
        var st = readState(config.session)
        if st.int("pid") == Int(getpid()) {
            st["pid"] = nil
            writeState(config.session, st)
        }
        exit(code)
    }

    func idleCheck() {
        let busy = (stream?.clientCount ?? 0) > 0 || recorder != nil
        if busy { lastUse = nowMs() }
        if !busy && tidiedAt < lastUse && nowMs() - lastUse > Daemon.tidyAfterMs {
            tidiedAt = nowMs()
            q.async { self.tidy() }
        }
        if config.idleMs > 0 && nowMs() - lastUse > config.idleMs {
            log("idle for \(Int(config.idleMs / 1000)) s, exiting")
            q.sync { shutdown(code: 0) }
        }
    }

    static let tidyAfterMs = 30_000.0

    func tidy() {
        guard nowMs() - lastUse >= Daemon.tidyAfterMs else { return }
        let mine = lock.withLock { Array(tabs.values) }.filter { !$0.gone }
        for t in mine {
            _ = try? cdp.call("HeapProfiler.collectGarbage", session: t.sessionId, timeout: 10)
            _ = try? cdp.call("Memory.simulatePressureNotification", ["level": "critical"], session: t.sessionId, timeout: 5)
        }
        malloc_zone_pressure_relief(nil, 0)
    }

    func event(_ method: String, _ p: JSON, _ sid: String?) {
        if method == "Target.targetDestroyed" || method == "Target.detachedFromTarget" {
            let tid = p.str("targetId")
            lock.lock()
            let dead = tabs.values.filter { $0.targetId == tid || (sid == nil && $0.sessionId == p.str("sessionId")) }
            for t in dead {
                t.gone = true
                tabs[t.sessionId] = nil
            }
            lock.unlock()
            if let a = active, dead.contains(where: { $0 === a }), let op = lock.withLock({ openers[a.targetId] }) {
                q.async { self.popupClosed(a, opener: op) }
                return
            }
            if let a = active, dead.contains(where: { $0 === a }) {
                stream?.tabChanged()
                if config.pin {
                    var st = readState(config.session)
                    st["targetId"] = nil
                    writeState(config.session, st)
                }
            }
            return
        }
        if method == "Target.targetCreated", let info = p.obj("targetInfo"), info.str("type") == "page",
           let tid = info.str("targetId"), let op = info.str("openerId"), op == active?.targetId {
            lock.withLock { pendingPopup = (tid, op) }
            q.async { self.followPending() }
            return
        }
        if method == "Target.targetInfoChanged", let info = p.obj("targetInfo"), let tid = info.str("targetId") {
            lock.lock()
            let t = tabs.values.first { $0.targetId == tid }
            lock.unlock()
            if let t { t.with { t.title = info.str("title") ?? t.title } }
            return
        }
        if method.hasPrefix("Browser.download") {
            if let g = p.str("guid") { lock.lock(); downloads[g, default: [:]].merge(p) { $1 }; lock.unlock() }
            return
        }
        guard let sid else { return }
        lock.lock()
        let tab = tabs[sid]
        lock.unlock()
        guard let tab else { return }
        if method == "Fetch.requestPaused" { routePaused(tab, p); return }
        if method == "Page.screencastFrame" {
            cdp.send("Page.screencastFrameAck", ["sessionId": p.int("sessionId") ?? 0], session: sid)
            guard tab === active, let data = p.str("data") else { return }
            let meta = p.obj("metadata") ?? [:]
            tab.with { tab.lastFrame = (data, meta) }
            stream?.frame(data, meta)
            recorder?.frame(data)
            return
        }
        if method == "Page.javascriptDialogOpening" { answerDialog(tab, p); return }
        if method == "Page.fileChooserOpened" {
            if let node = p.int("backendNodeId") { lock.withLock { choosers[sid] = node } }
            note("the page opened a file picker\(p.str("mode") == "selectMultiple" ? " (several files allowed)" : ""); nothing was chosen. Put files in it with `upload picker <file> [file…]`")
            return
        }
        if method == "Page.downloadWillBegin", let g = p.str("guid") {
            lock.withLock { saved[g] = p.str("suggestedFilename") ?? "download" }
            return
        }
        if method == "Page.downloadProgress", let g = p.str("guid"), let state = p.str("state"), state != "inProgress" {
            let name = lock.withLock { saved.removeValue(forKey: g) } ?? "download"
            if state == "completed", let dir = Daemon.downloadDir { note("downloaded \"\(name)\" to \(dir)/\(name)") }
            else if state == "canceled" { note("the download of \"\(name)\" was canceled") }
            return
        }
        tab.handle(method, p)
        if tab === active, method == "Page.frameNavigated" || method == "Page.navigatedWithinDocument" {
            stream?.url(tab.with { tab.url })
        }
    }

    private func watched() -> Bool {
        if lock.withLock({ fitted != nil }) { return true }
        guard let dir = ProcessInfo.processInfo.environment["ONDRA_BROWSER_HOLD_DIR"], !dir.isEmpty else { return false }
        return access("\(dir)/\(safeName(config.session)).watched", F_OK) == 0
    }

    private func routePaused(_ tab: Tab, _ p: JSON) {
        guard let rid = p.str("requestId") else { return }
        let url = p.obj("request")?.str("url") ?? ""
        let type = (p.str("resourceType") ?? "").lowercased()
        lock.lock()
        let seen = watched()
        let route = routes.last { r in globMatch(r.pattern, url) && (r.types.isEmpty || r.types.contains(type)) && !(seen && r.light) }
        lock.unlock()
        guard let route else {
            cdp.send("Fetch.continueRequest", ["requestId": rid], session: tab.sessionId)
            return
        }
        if route.abort {
            cdp.send("Fetch.failRequest", ["requestId": rid, "errorReason": "BlockedByClient"], session: tab.sessionId)
        } else {
            var headers: [JSON] = [["name": "Content-Type", "value": "application/json"]]
            if let o = route.allowOrigin {
                headers.append(["name": "Access-Control-Allow-Origin", "value": o])
                headers.append(["name": "Access-Control-Allow-Credentials", "value": "true"])
            }
            cdp.send("Fetch.fulfillRequest", ["requestId": rid, "responseCode": 200, "responseHeaders": headers,
                                              "body": Data((route.body ?? "").utf8).base64EncodedString()], session: tab.sessionId)
        }
    }

    func pages() throws -> [JSON] {
        let r = try cdp.call("Target.getTargets")
        return (r.arr("targetInfos") as? [JSON] ?? []).filter { $0.str("type") == "page" && !($0.str("url") ?? "").hasPrefix("devtools://") }
    }

    func tabNumber(_ targetId: String) -> Int {
        lock.lock(); defer { lock.unlock() }
        if let n = tabIds[targetId] { return n }
        let n = nextTabId
        nextTabId += 1
        tabIds[targetId] = n
        return n
    }

    func attached(_ targetId: String) -> Tab? {
        lock.lock(); defer { lock.unlock() }
        return tabs.values.first { $0.targetId == targetId }
    }

    func attach(_ targetId: String) throws -> Tab {
        if let t = attached(targetId) { return t }
        let r = try cdp.call("Target.attachToTarget", ["targetId": targetId, "flatten": true])
        guard let sid = r.str("sessionId") else { throw BrowserError("could not attach to the tab") }
        let tab = Tab(targetId: targetId, sessionId: sid)
        lock.lock(); tabs[sid] = tab; lock.unlock()
        _ = tabNumber(targetId)
        for m in ["Page.enable", "Runtime.enable", "Network.enable"] { try cdp.call(m, session: sid) }
        if let dir = Daemon.downloadDir {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            _ = try? cdp.call("Page.setDownloadBehavior", ["behavior": "allow", "downloadPath": dir], session: sid)
        }
        _ = try? cdp.call("Page.setInterceptFileChooserDialog", ["enabled": true], session: sid)
        try cdp.call("Page.setLifecycleEventsEnabled", ["enabled": true], session: sid)
        if let tree = try? cdp.call("Page.getFrameTree", session: sid), let f = tree.obj("frameTree")?.obj("frame") {
            tab.with {
                tab.mainFrameId = f.str("id")
                tab.url = f.str("url") ?? ""
                tab.loaderId = f.str("loaderId")
            }
        }
        for path in config.initScripts {
            if let src = try? String(contentsOfFile: path, encoding: .utf8) {
                _ = try? cdp.call("Page.addScriptToEvaluateOnNewDocument", ["source": src, "runImmediately": true], session: sid)
            }
        }
        try applySettings(tab)
        return tab
    }

    func applySettings(_ tab: Tab) throws {
        let sid = tab.sessionId
        lock.lock()
        let hasRoutes = !routes.isEmpty
        let feats = media
        let headers = extraHeaders
        let off = offline
        let vp = viewport
        let fit = fitted
        let g = geo
        let ua = userAgent
        lock.unlock()
        if hasRoutes {
            try cdp.call("Fetch.enable", ["patterns": [["urlPattern": "*", "requestStage": "Request"]]], session: sid)
        } else {
            _ = try? cdp.call("Fetch.disable", session: sid)
        }
        try cdp.call("Emulation.setEmulatedMedia", ["features": feats], session: sid)
        try cdp.call("Network.setExtraHTTPHeaders", ["headers": headers], session: sid)
        if off {
            try cdp.call("Network.emulateNetworkConditions", ["offline": true, "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1], session: sid)
        } else {
            _ = try? cdp.call("Network.emulateNetworkConditions", ["offline": false, "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1], session: sid)
        }
        if let vp { try cdp.call("Emulation.setDeviceMetricsOverride", vp, session: sid) }
        else if let fit { _ = try? cdp.call("Emulation.setDeviceMetricsOverride", fit, session: sid) }
        if let g { try cdp.call("Emulation.setGeolocationOverride", g, session: sid) }
        if let ua { try cdp.call("Emulation.setUserAgentOverride", ["userAgent": ua], session: sid) }
    }

    func applyAll() throws {
        lock.lock(); let all = Array(tabs.values); lock.unlock()
        for t in all { try applySettings(t) }
    }

    func fit(_ w: Int, _ h: Int) {
        let size: JSON = ["width": min(max(w, 320), 3840), "height": min(max(h, 200), 3840), "deviceScaleFactor": 1, "mobile": false]
        lock.lock()
        let same = fitted.map { $0.int("width") == size.int("width") && $0.int("height") == size.int("height") } ?? false
        let arrived = fitted == nil
        fitted = size
        let own = viewport != nil
        let all = tabs.values.filter { !$0.gone }
        let blocked = routes.contains { $0.light }
        lock.unlock()
        if arrived && blocked {
            for t in all { cdp.send("Runtime.evaluate", ["expression": reviveJS], session: t.sessionId) }
        }
        if own || same { return }
        for t in all { _ = try? cdp.call("Emulation.setDeviceMetricsOverride", size, session: t.sessionId, timeout: 5) }
    }

    func unfit() {
        lock.lock()
        let was = fitted != nil
        fitted = nil
        let own = viewport != nil
        let all = tabs.values.filter { !$0.gone }
        lock.unlock()
        if !was || own { return }
        for t in all { _ = try? cdp.call("Emulation.clearDeviceMetricsOverride", session: t.sessionId, timeout: 5) }
    }

    func makeActive(_ tab: Tab) {
        let changed = active !== tab
        active = tab
        if config.pin {
            var st = readState(config.session)
            st["targetId"] = tab.targetId
            writeState(config.session, st)
        }
        if changed { stream?.tabChanged() }
    }

    func note(_ s: String) { lock.withLock { notes.append(s) } }

    func takeNotes() -> String? {
        lock.withLock {
            defer { notes = [] }
            return notes.isEmpty ? nil : notes.joined(separator: "; ")
        }
    }

    func answerDialog(_ tab: Tab, _ p: JSON) {
        let type = p.str("type") ?? "alert"
        let asks = type == "confirm" || type == "prompt"
        let want = asks ? lock.withLock { () -> (accept: Bool, text: String?)? in defer { dialogAnswer = nil }; return dialogAnswer } : nil
        let accept = !asks || want?.accept == true
        var params: JSON = ["accept": accept]
        if accept && type == "prompt" { params["promptText"] = want?.text ?? p.str("defaultPrompt") ?? "" }
        cdp.send("Page.handleJavaScriptDialog", params, session: tab.sessionId)
        var n = "the page showed a\(type == "alert" ? "n" : "") \(type) dialog \"\(clip(p.str("message") ?? "", 200))\", answered \(accept ? "OK" : "Cancel")"
        if !accept { n += " (to answer OK: `dialog accept` before the step that opens it)" }
        note(n)
    }

    func followPending() {
        guard let (tid, op) = lock.withLock({ () -> (String, String)? in defer { pendingPopup = nil }; return pendingPopup }) else { return }
        followPopup(tid, opener: op)
    }

    func followPopup(_ targetId: String, opener: String) {
        guard let from = active, from.targetId == opener, !from.gone, let tab = try? attach(targetId) else { return }
        lock.withLock { openers[targetId] = opener }
        makeActive(tab)
        sleepMs(300)
        try? waitLifecycle(tab, loader: nil, until: "domcontentloaded", timeoutMs: 8000)
        let url = tab.with { tab.url }
        note("t\(tabNumber(opener)) opened a popup, t\(tabNumber(targetId)) \(url); commands now act on it (take a fresh snapshot). When it closes they go back to t\(tabNumber(opener)).")
    }

    func popupClosed(_ popup: Tab, opener: String) {
        lock.withLock { openers[popup.targetId] = nil }
        guard active === popup else { return }
        if let back = attached(opener), !back.gone {
            makeActive(back)
            note("the popup closed; commands act on t\(tabNumber(opener)) again (take a fresh snapshot).")
            return
        }
        stream?.tabChanged()
        if config.pin { var st = readState(config.session); st["targetId"] = nil; writeState(config.session, st) }
    }

    func newTab(_ url: String = "about:blank") throws -> Tab {
        let r = try cdp.call("Target.createTarget", ["url": "about:blank", "background": true])
        guard let tid = r.str("targetId") else { throw BrowserError("could not open a tab") }
        let tab = try attach(tid)
        makeActive(tab)
        if url != "about:blank" { _ = try navigate(tab, url, waitUntil: "load") }
        return tab
    }

    func tab() throws -> Tab {
        if let a = active {
            if a.gone {
                throw BrowserError("tab_gone: this session's tab was closed. Run `ondra-browser tab new <url>` to open a new one.")
            }
            return a
        }
        let list = try pages()
        if config.pin {
            if let tid = readState(config.session).str("targetId"), list.contains(where: { $0.str("targetId") == tid }) {
                let t = try attach(tid)
                makeActive(t)
                return t
            }
            return try newTab()
        }
        if let first = list.first, let tid = first.str("targetId") {
            let t = try attach(tid)
            makeActive(t)
            return t
        }
        return try newTab()
    }

    @discardableResult
    func navigate(_ tab: Tab, _ url: String, waitUntil: String, timeoutMs: Double = 25000) throws -> JSON {
        var target = url
        if !target.contains("://") && !target.hasPrefix("about:") && !target.hasPrefix("data:") && !target.hasPrefix("javascript:") {
            target = (target.hasPrefix("localhost") || target.hasPrefix("127.")) ? "http://\(target)" : "https://\(target)"
        }
        let before = tab.with { tab.navigations }
        let r = try cdp.call("Page.navigate", ["url": target], session: tab.sessionId, timeout: timeoutMs / 1000 + 5)
        if let e = r.str("errorText"), !e.isEmpty, e != "net::ERR_ABORTED" { throw BrowserError("\(e) at \(target)") }
        if let loader = r.str("loaderId") {
            try waitLifecycle(tab, loader: loader, until: waitUntil, timeoutMs: timeoutMs, navigatedFrom: before)
        }
        let note = waitOutCheck(tab)
        var info = try pageInfo(tab)
        if let note { info["note"] = note }
        return info
    }

    func waitOutCheck(_ tab: Tab) -> String? {
        let start = nowMs(), until = start + 15000
        let probe = { (js: String) -> Any? in
            let left = (until - nowMs()) / 1000
            return left > 0 ? try? self.evalValue(tab, js, timeout: min(2, left)) : nil
        }
        let up = "typeof window._cf_chl_opt !== 'undefined'"
        guard probe(up) as? Bool == true else { return nil }
        let first = tab.with { tab.url }
        var clear = 0, reloaded = false
        while nowMs() < until {
            sleepMs(500)
            if probe(up) as? Bool == false { clear += 1 } else { clear = 0 }
            if clear >= 2 {
                try? waitLifecycle(tab, loader: nil, until: "domcontentloaded", timeoutMs: max(1000, until - nowMs()))
                return nil
            }
            if !reloaded && nowMs() - start > 5000 && tab.with({ tab.url }) == first,
               probe("document.readyState === 'complete' && !(document.activeElement && document.activeElement.tagName === 'IFRAME')") as? Bool == true {
                reloaded = true
                _ = try? cdp.call("Page.reload", session: tab.sessionId)
                sleepMs(300)
            }
        }
        return "the site's own bot check has not passed by itself (15 s): the page is still its check page"
    }

    func waitLifecycle(_ tab: Tab, loader: String?, until: String, timeoutMs: Double, navigatedFrom: Int? = nil) throws {
        let name: String
        switch until.lowercased() {
        case "domcontentloaded", "dom": name = "DOMContentLoaded"
        case "networkidle", "idle": name = "networkIdle"
        case "commit", "none": return
        default: name = "load"
        }
        var tick = 0
        _ = try poll(timeoutMs: timeoutMs, everyMs: 50, what: "\(until) of the page") { () -> Bool? in
            if tab.gone { throw BrowserError("tab_gone: the tab closed while loading") }
            let (seen, navigated) = tab.with { () -> (Bool, Bool) in
                let has = { (l: String?) -> Bool in
                    guard let l, let s = tab.lifecycle[l] else { return false }
                    return s.contains(name) || (name == "networkIdle" && s.contains("networkAlmostIdle") && tab.inflight.isEmpty)
                }
                let navigated = navigatedFrom.map { tab.navigations > $0 } ?? true
                let followed = loader != nil && navigated && tab.loaderId != loader && has(tab.loaderId)
                return (has(loader ?? tab.loaderId) || followed, navigated)
            }
            if seen { return true }
            tick += 1
            if navigated && name != "networkIdle" && tick % 10 == 0 {
                let state = (try? self.evalValue(tab, "document.readyState", timeout: 5)) as? String ?? ""
                if state == "complete" || (name == "DOMContentLoaded" && state == "interactive") { return true }
            }
            return nil
        }
    }

    func mark(_ tab: Tab) -> (open: Set<String>, navigations: Int) {
        tab.with { (tab.inflight, tab.navigations) }
    }

    func settle(_ tab: Tab, since: (open: Set<String>, navigations: Int)) {
        let t0 = nowMs()
        let started = { tab.with { () -> (Bool, Bool) in
            let open = tab.inflight.subtracting(since.open)
            return (!open.isEmpty, open.contains { tab.requests[$0]?.resourceType == "Document" })
        } }
        let navigated = { tab.with { tab.navigations } > since.navigations }
        while true {
            let left = max(150, 1000 - (nowMs() - t0))
            _ = try? evalValue(tab, "(\(settleJS))(150, \(Int(left)))", timeout: 5)
            if navigated() { break }
            let (open, page) = started()
            if page {
                _ = try? poll(timeoutMs: 10000, everyMs: 50, what: "the page the act opened") { navigated() || !started().1 ? true : nil }
                sleepMs(100)
                break
            }
            if !open || nowMs() - t0 >= 1000 { break }
            sleepMs(50)
        }
        if navigated() { try? waitLifecycle(tab, loader: nil, until: "domcontentloaded", timeoutMs: 10000) }
    }

    func pageInfo(_ tab: Tab) throws -> JSON {
        let v = try evalValue(tab, "({url: location.href, title: document.title})") as? JSON ?? [:]
        let url = v.str("url") ?? tab.with { tab.url }
        tab.with { tab.url = url; tab.title = v.str("title") ?? tab.title }
        return ["url": url, "title": v.str("title") ?? ""]
    }

    func evalValue(_ tab: Tab, _ expr: String, timeout: Double = 30, gesture: Bool = true) throws -> Any {
        let r = try cdp.call("Runtime.evaluate", ["expression": expr, "returnByValue": true, "awaitPromise": true,
                                                 "userGesture": gesture, "allowUnsafeEvalBlockedByCSP": true],
                             session: tab.sessionId, timeout: timeout)
        if let ex = r.obj("exceptionDetails") {
            let msg = ex.obj("exception")?.str("description") ?? ex.str("text") ?? "the script failed"
            throw BrowserError(msg)
        }
        return valueOf(r.obj("result") ?? [:])
    }

    func valueOf(_ o: JSON) -> Any {
        if let v = o["value"] { return v }
        if let u = o.str("unserializableValue") { return u }
        if o.str("type") == "undefined" { return NSNull() }
        return o.str("description") ?? NSNull()
    }

    func callOn(_ tab: Tab, _ objectId: String, _ fn: String, _ args: [Any] = [], byValue: Bool = true) throws -> JSON {
        let r = try cdp.call("Runtime.callFunctionOn", ["objectId": objectId, "functionDeclaration": fn,
                                                       "arguments": args.map { ["value": $0] }, "returnByValue": byValue,
                                                       "awaitPromise": true, "userGesture": true], session: tab.sessionId)
        if let ex = r.obj("exceptionDetails") {
            let d = ex.obj("exception")?.str("description") ?? ex.str("text") ?? "the script failed"
            let first = d.components(separatedBy: "\n    at ").first ?? d
            throw BrowserError(first.hasPrefix("Error: ") ? String(first.dropFirst(7)) : first)
        }
        return r.obj("result") ?? [:]
    }

    @discardableResult
    func releaseSocket() -> Bool {
        let path = socketPath(config.session)
        var sb = stat()
        guard ownSocket != 0, stat(path, &sb) == 0, sb.st_ino == ownSocket else { return false }
        unlink(path)
        ownSocket = 0
        return true
    }

    func locked<R>(_ f: () throws -> R) rethrows -> R {
        lock.lock(); defer { lock.unlock() }
        return try f()
    }

    func log(_ s: String) {
        FileHandle.standardError.write(Data("[\(Date())] \(s)\n".utf8))
    }

    static let quick: Set<String> = ["stream status", "session info", "session", "stream"]

    func handle(_ req: Request) -> JSON {
        let a = req.args
        let key = a.prefix(2).joined(separator: " ")
        if Daemon.quick.contains(key) && (key == "stream status" || key == "session info") {
            return respond(req)
        }
        return q.sync { () -> JSON in
            lastUse = nowMs()
            defer { lastUse = nowMs() }
            return respond(req)
        }
    }

    private func heldPath() -> String? {
        guard let dir = ProcessInfo.processInfo.environment["ONDRA_BROWSER_HOLD_DIR"], !dir.isEmpty else { return nil }
        let path = "\(dir)/\(safeName(config.session))"
        return FileManager.default.fileExists(atPath: path) ? path : nil
    }

    private func waitForHandBack(_ args: [String]) -> String? {
        guard !["session", "stream", "close"].contains(args.first ?? ""), let path = heldPath() else { return nil }
        let until = nowMs() + 45_000
        while nowMs() < until {
            if !FileManager.default.fileExists(atPath: path) {
                return "⏸ the user used this tab and has just handed it back; nothing was done. Look again first (the page may have changed), then go on"
            }
            sleepMs(300)
        }
        return "⏸ the user is using this tab themselves right now; nothing was done. Run the same command again to keep waiting until they hand it back. Don't open another tab or browser to get around it"
    }

    private func respond(_ req: Request) -> JSON {
        if let wait = waitForHandBack(req.args) { return ["success": false, "error": wait] }
        if req.args.first == "batch" { return runBatch(req) }
        do {
            let o = try run(req.args, req)
            let (data, text) = withNotes(o.data, o.text)
            return ["success": true, "data": data, "text": text]
        } catch {
            let n = takeNotes()
            return ["success": false, "error": n.map { "\(error)\n→ \($0)" } ?? "\(error)"]
        }
    }

    private func withNotes(_ data: JSON, _ text: String) -> (JSON, String) {
        guard let n = takeNotes() else { return (data, text) }
        var d = data
        d["note"] = [d.str("note"), n].compactMap { $0 }.joined(separator: "; ")
        return (d, text + "\n→ \(n)")
    }

    private func runBatch(_ req: Request) -> JSON {
        var bail = false
        var cmds: [[String]] = []
        for a in req.args.dropFirst() {
            if a == "--bail" { bail = true } else if a == "--json" || a == "--omit-command" { continue } else { cmds.append(shellSplit(a)) }
        }
        if cmds.isEmpty, let s = req.stdin, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            guard let list = parseJSON(s) as? [Any] else { return ["success": false, "error": "batch: stdin must be a JSON array of commands"] }
            for item in list {
                if let arr = item as? [Any] { cmds.append(arr.map { "\($0)" }) } else if let s = item as? String { cmds.append(shellSplit(s)) }
            }
        }
        var rows: [JSON] = []
        var texts: [String] = []
        var allOk = true
        var paused: Int?
        var picking: (target: String, value: String, arrows: Bool)?
        for (i, c) in cmds.enumerated() {
            let before = active.flatMap { $0.gone ? nil : ($0, mark($0)) }
            do {
                let o = try run(c, req)
                let more = i + 1 < cmds.count
                if more, let (t, m) = before, !t.gone, Daemon.acting.contains(c.first ?? "") { settle(t, since: m) }
                followPending()
                let (data, text) = withNotes(o.data, o.text)
                rows.append(["command": c, "success": true, "result": data, "error": NSNull()])
                texts.append(text)
                var stop = data["pause"] != nil
                if data.bool("pick") == true, c.count > 1, answersList(cmds, from: i + 1) {
                    stop = false
                    picking = (c[1], data.str("value") ?? "", false)
                    var r = data
                    r["pause"] = nil
                    rows[rows.count - 1]["result"] = r
                    texts[texts.count - 1] = "✓ typed into \(c[1]); it reads \"\(data.str("value") ?? "")\" and its list is open"
                } else if let p = picking {
                    if isKey(c, ["ArrowDown", "ArrowUp"]) { picking?.arrows = true } else {
                        picking = nil
                        if isKey(c, ["Enter"]), let now = fieldValue(p.target), p.arrows || now != p.value {
                            let pause = "Enter picked from the list: \(p.target) now reads \"\(clip(now, 200))\"; check it before going on"
                            rows[rows.count - 1]["result"] = data.merging(["pause": pause]) { $1 }
                            texts[texts.count - 1] = "⏸ \(pause)"
                            stop = true
                        }
                    }
                }
                if stop && more {
                    paused = i + 1
                    texts.append("⏸ stopped after step \(i + 1) of \(cmds.count): the steps after it did not run")
                    break
                }
            } catch {
                allOk = false
                let e = takeNotes().map { "\(error)\n→ \($0)" } ?? "\(error)"
                rows.append(["command": c, "success": false, "result": NSNull(), "error": e])
                texts.append("✗ \(e)")
                if bail { break }
            }
        }
        var reply: JSON = ["success": allOk, "data": rows, "text": texts.joined(separator: "\n"), "batch": true]
        if let paused { reply["paused"] = paused }
        return reply
    }

    static let acting: Set<String> = ["click", "dblclick", "hover", "type", "press", "key", "keyboard", "check", "uncheck",
                                      "upload", "drag", "scroll", "mouse", "focus", "back", "forward", "find"]

    private func isKey(_ c: [String], _ keys: Set<String>) -> Bool {
        (c.first == "press" || c.first == "key") && c.count > 1 && keys.contains(c[1])
    }

    private func answersList(_ cmds: [[String]], from i: Int) -> Bool {
        var j = i
        while j < cmds.count && isKey(cmds[j], ["ArrowDown", "ArrowUp"]) { j += 1 }
        return j < cmds.count && isKey(cmds[j], ["Enter"])
    }

    private func fieldValue(_ target: String) -> String? {
        guard let t = active, !t.gone, let el = try? element(t, target) else { return nil }
        defer { release(t, el) }
        guard let r = (try? callOn(t, el, fieldJS, ["", false]))?["value"] as? JSON, r.bool("field") == true else { return nil }
        return r.str("value")
    }
}

func shellSplit(_ s: String) -> [String] {
    var out: [String] = []
    var cur = ""
    var has = false
    var quote: Character?
    var esc = false
    for ch in s {
        if esc { cur.append(ch); esc = false; continue }
        if ch == "\\" && quote != "'" { esc = true; has = true; continue }
        if let q = quote {
            if ch == q { quote = nil } else { cur.append(ch) }
            continue
        }
        if ch == "\"" || ch == "'" { quote = ch; has = true; continue }
        if ch.isWhitespace {
            if has || !cur.isEmpty { out.append(cur); cur = ""; has = false }
            continue
        }
        cur.append(ch)
    }
    if has || !cur.isEmpty { out.append(cur) }
    return out
}
