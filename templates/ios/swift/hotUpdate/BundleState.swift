import Foundation
import CoreFoundation

/// 只保存版本号。文件系统校验由调用方提供，所有选择都在同一条串行队列执行。
struct BundleState {
    let baked: String
    var active: String?
    var confirmed = true
    var attempts = 0
    var pending: String?
    var history: [String] = []
    var blocked: [String] = []
    var current: String { active ?? baked }

    static func isVersion(_ value: String) -> Bool {
        value.range(of: #"^[0-9]+\.[0-9]+\.[0-9]+\z"#, options: .regularExpression) != nil
    }

    static func newer(_ a: String, _ b: String) -> Bool {
        guard isVersion(a), isVersion(b) else { return false }
        for (x, y) in zip(a.split(separator: "."), b.split(separator: ".")) {
            let left = x.drop { $0 == "0" }, right = y.drop { $0 == "0" }
            if left.count != right.count { return left.count > right.count }
            if left != right { return left > right }
        }
        return false
    }

    private static func integer(_ raw: Any?) -> Int? {
        guard let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        return number as? Int
    }

    static func compatible(_ value: Any?, shell: String) -> Bool {
        guard let value else { return true }
        guard let rules = value as? [String: Any], rules.keys.allSatisfy({ ["minShellVersion", "maxShellVersion", "bridgeVersion"].contains($0) }) else { return false }
        if let bridge = rules["bridgeVersion"], integer(bridge) != 1 { return false }
        if let raw = rules["minShellVersion"] {
            guard let min = raw as? String, isVersion(min), isVersion(shell), !newer(min, shell) else { return false }
        }
        if let raw = rules["maxShellVersion"] {
            guard let max = raw as? String, isVersion(max), isVersion(shell), !newer(shell, max) else { return false }
        }
        return true
    }

    static func policy(_ latest: [String: Any], shell: String, bucket: Int) -> String? {
        guard compatible(latest["compatibility"], shell: shell) else { return "incompatible" }
        guard let value = latest["rollout"] else { return nil }
        guard let percent = integer(value), (0...100).contains(percent), bucket < percent else { return "deferred" }
        return nil
    }

    func accepts(_ version: String) -> Bool { Self.newer(version, current) && !blocked.contains(version) }

    mutating func confirm() {
        confirmed = true
        attempts = 0
    }

    mutating func activate(_ version: String, attempts: Int) -> Bool {
        guard pending == version, accepts(version) else { return false }
        if let active, confirmed { history = Array(([active] + history).prefix(3)) }
        active = version
        pending = nil
        confirmed = false
        self.attempts = attempts
        return true
    }

    mutating func rollback(_ requested: String?, valid: (String) -> Bool) -> Bool {
        guard let active else { return false }
        let available = history.filter { valid($0) && !blocked.contains($0) }
        let target = requested ?? available.first ?? "baked"
        guard target == "baked" || available.contains(target) else { return false }
        let index = available.firstIndex(of: target) ?? available.count
        for version in available.prefix(index) + [active] where !blocked.contains(version) { blocked.append(version) }
        blocked = Array(blocked.suffix(20))
        history = Array(available.dropFirst(index + 1))
        self.active = target == "baked" ? nil : target
        pending = nil
        confirm()
        return true
    }

    mutating func prepare(automatic: Bool, valid: (String) -> Bool) {
        let baseline = current
        history = history.filter { Self.newer(baseline, $0) && Self.newer($0, baked) && !blocked.contains($0) }
        if let active {
            if !confirmed { attempts += 1 }
            if !Self.newer(active, baked) || blocked.contains(active) || !valid(active) || (!confirmed && attempts >= 2) {
                _ = rollback(nil, valid: valid)
                return
            }
        }
        guard let pending else { return }
        guard accepts(pending), valid(pending) else { self.pending = nil; return }
        if automatic && (active == nil || confirmed) { _ = activate(pending, attempts: 1) }
    }
}
