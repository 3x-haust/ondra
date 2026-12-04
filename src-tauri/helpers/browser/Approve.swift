import Foundation

enum Final {
    static func re(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: [.caseInsensitive]) }
    static func hit(_ r: NSRegularExpression, _ s: String) -> Bool { r.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }
    static func strip(_ r: NSRegularExpression, _ s: String, _ with: String = " ") -> String {
        r.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: with)
    }

    static let moreInput = re("(…|\\.\\.\\.)$")
    static let amount = re("(?:[₩$€£¥]\\s?\\d[\\d,.]*|\\d[\\d,.]*\\s?(?:원|won|krw|usd|eur|dollars?|달러))")
    static let brackets = re("\\s*[(\\[][^)\\]]{0,20}[)\\]]\\s*")
    static let tail = re("[!.:]+$")
    static let leads: [(NSRegularExpression, String)] = [
        (re("^send\\b"), "send"),
        (re("^(?:post|publish|tweet)\\b"), "post"),
        (re("^transfer\\b"), "pay"),
        (re("^(?:pay|buy|purchase)\\b"), "pay"),
        (re("^(?:place|confirm|complete|submit)(?: your)? (?:order|purchase|payment)\\b"), "pay"),
        (re("^confirm (?:and|&) pay$"), "pay"),
        (re("^(?:order|donate) now$"), "pay"),
    ]
    static let arrange = re("^send (?:backwards?|to (?:the )?back|behind)\\b")
    static let about = re("\\b(?:history|details|settings|options|methods?|info|information|summary|later|receipts?)$")
    static let korean: [(NSRegularExpression, String)] = [
        (re("^(?:전송|보내기|송신)(?:하기)?$"), "send"),
        (re("^(?:게시|올리기|등록)(?:하기)?$"), "post"),
        (re("^(?:송금|이체|결제|구매|주문)(?:하기)?$"), "pay"),
    ]

    static func kind(_ label: String) -> String? {
        var s = label.precomposedStringWithCanonicalMapping.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
        if s.isEmpty || s.count > 60 || hit(moreInput, s) { return nil }
        s = strip(tail, strip(amount, strip(brackets, s.lowercased())), "")
        s = s.components(separatedBy: .whitespaces).filter { !$0.isEmpty }.joined(separator: " ")
        if s.isEmpty { return nil }
        let words = s.split(separator: " ")
        if let c = s.unicodeScalars.first, CharacterSet.lowercaseLetters.contains(c), c.isASCII {
            if words.count > 5 || hit(arrange, s) || hit(about, s) { return nil }
            return leads.first { hit($0.0, s) }?.1
        }
        if words.count > 4 { return nil }
        return korean.first { hit($0.0, String(words.last!)) }?.1
    }
}

extension Daemon {
    static let downloadDir: String? = {
        let d = ProcessInfo.processInfo.environment["ONDRA_BROWSER_DOWNLOADS"] ?? ""
        return d.isEmpty ? nil : d
    }()
    static let finalLabelJS = "function(){const b=this.closest&&this.closest('button,a,summary,[role=button],[role=link],[role=menuitem],input[type=submit],input[type=button]')||this;return String(b.getAttribute&&b.getAttribute('aria-label')||b.innerText||b.value||b.title||'').replace(/\\s+/g,' ').trim().slice(0,80)}"
    static let enterSubmitJS = "(()=>{const a=document.activeElement;if(!a||a.tagName==='TEXTAREA'||a.isContentEditable)return '';const f=a.form||(a.closest&&a.closest('form'));if(!f)return '';const b=f.querySelector('button[type=submit],input[type=submit],button:not([type])');return b?String(b.getAttribute('aria-label')||b.innerText||b.value||'').replace(/\\s+/g,' ').trim().slice(0,80):''})()"

    func approveClick(_ t: Tab, _ el: String) throws {
        let label = (try? callOn(t, el, Daemon.finalLabelJS))?["value"] as? String ?? ""
        try approve(t, label)
    }

    func approveEnter(_ t: Tab, _ key: String) throws {
        guard ["enter", "return"].contains(key.lowercased()) else { return }
        let label = (try? evalValue(t, Daemon.enterSubmitJS)) as? String ?? ""
        try approve(t, label)
    }

    func approve(_ t: Tab, _ label: String) throws {
        let env = ProcessInfo.processInfo.environment
        guard let kind = Final.kind(label), let dir = env["ONDRA_BROWSER_APPROVE_DIR"], !dir.isEmpty else { return }
        if env["ONDRA_PERMISSION"] == "full" { return }
        let base = "\(dir)/\(safeName(config.session))"
        let id = String(UUID().uuidString.prefix(8)).lowercased()
        let (url, title) = t.with { (t.url, t.title) }
        let host = URL(string: url)?.host ?? url
        let what = ["send": "보내기", "post": "게시", "pay": "결제·주문"][kind] ?? kind
        let summary = "「\(label)」 누르기 (\(what))\n\(host)\(title.isEmpty ? "" : " · \(clip(title, 80))")"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let answer = "\(base).\(id)", seen = "\(base).\(id).seen"
        defer { for p in [answer, seen, "\(base).ask"] { try? FileManager.default.removeItem(atPath: p) } }
        try jsonData(["id": id, "kind": kind, "summary": summary]).write(to: URL(fileURLWithPath: "\(base).ask"), options: .atomic)
        let start = nowMs()
        while true {
            if let s = try? String(contentsOfFile: answer, encoding: .utf8) {
                switch s.trimmingCharacters(in: .whitespacesAndNewlines) {
                case "yes": return
                case "none": throw BrowserError("APPROVAL_UNAVAILABLE: pressing \"\(label)\" sends, posts or pays, and only the user's yes on a card lets it; no card can be shown here, so nothing was pressed. Ask the user to do this step")
                case "timeout": throw BrowserError("APPROVAL_TIMEOUT: nobody answered in 10 minutes; nothing was pressed. Ask the user with an ask block, and try again after their answer")
                default: throw BrowserError("APPROVAL_DENIED: the user did not allow pressing \"\(label)\"; nothing was pressed. Don't press it another way (no eval, no keys): tell the user, or ask what to change")
                }
            }
            let waited = nowMs() - start
            if waited > 10_000 && !FileManager.default.fileExists(atPath: seen) {
                throw BrowserError("APPROVAL_UNAVAILABLE: pressing \"\(label)\" sends, posts or pays and needs the user's yes, but the app did not show a card; nothing was pressed. Ask the user to do this step")
            }
            if waited > 11 * 60_000 { throw BrowserError("APPROVAL_TIMEOUT: nobody answered; nothing was pressed") }
            sleepMs(200)
        }
    }
}

func secretsNamed(in text: String) -> [String: String] {
    let env = ProcessInfo.processInfo.environment
    let allowed = Set((env["ONDRA_SECRET_NAMES"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) })
    let r = try! NSRegularExpression(pattern: "--(?:new-secret|secret|otp)[=\\s]+([A-Za-z_][A-Za-z0-9_]*)")
    var out: [String: String] = [:]
    for m in r.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
        guard let range = Range(m.range(at: 1), in: text) else { continue }
        let name = String(text[range])
        if allowed.contains(name), let v = env[name], !v.isEmpty { out[name] = v }
    }
    return out
}

func newPassword() -> String {
    let groups = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%^&*-_=+"].map { Array($0) }
    var chars = groups.map { $0.randomElement()! }
    let all = groups.flatMap { $0 }
    while chars.count < 20 { chars.append(all.randomElement()!) }
    return String(chars.shuffled())
}

extension Daemon {
    static let confirmFieldsJS = "function(v){const f=this.form||(this.closest&&this.closest('form'))||document;let n=0;for(const i of f.querySelectorAll('input[type=password]')){if(i===this||i.value)continue;const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,v);i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));n++}return n}"

    func putSecret(_ t: Tab, _ el: String, _ value: String) throws {
        try typeIn(t, el, value)
        let len = (try? callOn(t, el, "function(){return String(this.value??this.innerText??'').length}"))?["value"] as? Int ?? 0
        if len == 0 { throw BrowserError("the field stayed empty: the page did not take the text. Look at it again, or ask the user to fill it") }
    }

    func fillSecret(_ t: Tab, _ el: String, _ name: String, _ req: Request) throws -> Outcome {
        guard let value = req.secrets[name] else {
            throw BrowserError("no saved secret named \(name) here. Saved ones are listed in your instructions; for a missing one, ask the user with an ask block's secret field (id = the name), then run this again")
        }
        try putSecret(t, el, value)
        return Outcome(["secret": name], "✓ filled \(name) (the value is not shown)")
    }

    func fillNewSecret(_ t: Tab, _ el: String, _ name: String, _ req: Request) throws -> Outcome {
        guard name.range(of: "^[A-Z_][A-Z0-9_]*$", options: .regularExpression) != nil else { throw BrowserError("a secret name is CAPITALS_AND_UNDERSCORES, like SHOP_PASSWORD") }
        if req.secrets[name] != nil { throw BrowserError("\(name) is already saved: fill it with --secret \(name), or pick a new name") }
        guard let dir = ProcessInfo.processInfo.environment["ONDRA_BROWSER_NEW_SECRETS"], !dir.isEmpty else { throw BrowserError("this app can't save a new password: ask the user to make one") }
        let pw = (try? callOn(t, el, "function(){return this.tagName==='INPUT'&&this.type==='password'}"))?["value"] as? Bool ?? false
        guard pw else { throw BrowserError("--new-secret is only for a new password field") }
        let value = newPassword()
        try putSecret(t, el, value)
        let more = (try? callOn(t, el, Daemon.confirmFieldsJS, [value]))?["value"] as? Int ?? 0
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let path = "\(dir)/\(name)"
        FileManager.default.createFile(atPath: path, contents: Data(value.utf8), attributes: [.posixPermissions: 0o600])
        return Outcome(["secret": name], "✓ made a new password and filled it\(more > 0 ? " (and \(more) confirm field\(more > 1 ? "s" : ""))" : ""); it is saved as \(name) in Settings › Secrets (the value is not shown)")
    }
}
