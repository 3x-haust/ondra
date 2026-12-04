import CommonCrypto
import Foundation

enum Otp {
    static func base32(_ s: String) -> Data? {
        let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
        var bits = 0, value = 0
        var out = Data()
        for ch in s.uppercased() where ch != "=" && ch != " " && ch != "-" {
            guard let i = alphabet.firstIndex(of: ch) else { return nil }
            value = (value << 5) | i
            bits += 5
            if bits >= 8 {
                out.append(UInt8((value >> (bits - 8)) & 0xff))
                bits -= 8
            }
        }
        return out.isEmpty ? nil : out
    }

    static func parse(_ saved: String) -> (key: Data, digits: Int, period: Double)? {
        let t = saved.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.lowercased().hasPrefix("otpauth://"), let c = URLComponents(string: t) {
            let q = Dictionary((c.queryItems ?? []).map { ($0.name.lowercased(), $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
            guard let key = q["secret"].flatMap(base32) else { return nil }
            if let algo = q["algorithm"], !algo.isEmpty, algo.uppercased() != "SHA1" { return nil }
            return (key, Int(q["digits"] ?? "") ?? 6, Double(q["period"] ?? "") ?? 30)
        }
        guard let key = base32(t) else { return nil }
        return (key, 6, 30)
    }

    static func code(_ key: Data, digits: Int, period: Double, at time: Date = Date()) -> String {
        var counter = UInt64(time.timeIntervalSince1970 / period).bigEndian
        let msg = Data(bytes: &counter, count: 8)
        var mac = [UInt8](repeating: 0, count: Int(CC_SHA1_DIGEST_LENGTH))
        key.withUnsafeBytes { k in
            msg.withUnsafeBytes { m in
                CCHmac(CCHmacAlgorithm(kCCHmacAlgSHA1), k.baseAddress, key.count, m.baseAddress, msg.count, &mac)
            }
        }
        let o = Int(mac[mac.count - 1] & 0x0f)
        let n = (UInt32(mac[o] & 0x7f) << 24) | (UInt32(mac[o + 1]) << 16) | (UInt32(mac[o + 2]) << 8) | UInt32(mac[o + 3])
        var mod: UInt32 = 1
        for _ in 0..<digits { mod *= 10 }
        let s = String(n % mod)
        return String(repeating: "0", count: max(0, digits - s.count)) + s
    }
}

extension Daemon {
    func fillOtp(_ t: Tab, _ el: String, _ name: String, _ req: Request) throws -> Outcome {
        guard let saved = req.secrets[name] else {
            throw BrowserError("no saved secret named \(name) here. The user saves the site's two-step setup key (or its otpauth:// link) in Settings › Secrets; ask them with an ask block's secret field (id = the name), then run this again")
        }
        guard let otp = Otp.parse(saved) else { throw BrowserError("\(name) is not a two-step setup key (base32 text or an otpauth:// link with SHA1)") }
        let left = otp.period - Date().timeIntervalSince1970.truncatingRemainder(dividingBy: otp.period)
        if left < 3 { sleepMs(left * 1000 + 200) }
        try putSecret(t, el, Otp.code(otp.key, digits: otp.digits, period: otp.period))
        return Outcome(["secret": name], "✓ filled a one-time code from \(name) (the code is not shown)")
    }
}
