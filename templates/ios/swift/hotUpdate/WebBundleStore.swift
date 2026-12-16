import Foundation

/// 包目录只按版本号定位。旧版 UserDefaults 在首次读取时迁入同一份状态快照。
enum WebBundleStore {
    enum Failure: Error { case contract(String) }

    static let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("appshell-webbundles", isDirectory: true)
    static let bakedRoot = Bundle.main.bundleURL.appendingPathComponent("public", isDirectory: true)
    static let shellVersion = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
    static let manifestFile = "appshell-build.json"
    static let embeddedVersion = manifest(bakedRoot)?["webVersion"] as? String ?? ""
    private static let defaults = UserDefaults.standard
    private static let prefix = "appshell.webbundle."
    private static let stateKey = prefix + "state"
    private static let queue = DispatchQueue(label: "appshell.webbundle.state")
    private static var state = BundleState(baked: embeddedVersion)
    private static var prepared = false
    static let bucket: Int = {
        let key = prefix + "bucket"
        if let n = defaults.object(forKey: key) as? Int, (0..<100).contains(n) { return n }
        let value = Int.random(in: 0..<100)
        defaults.set(value, forKey: key)
        return value
    }()

    static func directory(_ version: String) -> URL { root.appendingPathComponent(version, isDirectory: true) }

    private static func manifest(_ dir: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: dir.appendingPathComponent(manifestFile)) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    static func validate(_ dir: URL, version: String) throws {
        guard BundleState.isVersion(version),
              (try? dir.appendingPathComponent("index.html").resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
              let m = manifest(dir), m["schemaVersion"] as? Int == 1, m["sourceDirty"] as? Bool == false,
              let commit = m["sourceCommit"] as? String,
              commit.range(of: "^[0-9a-fA-F]{40}$", options: .regularExpression) != nil,
              m["appId"] as? String == AppShellConfig.hotUpdateBundleAppId,
              m["environment"] as? String == AppShellConfig.environment,
              let platform = m["platform"] as? String, ["ios", "android"].contains(platform),
              m["webVersion"] as? String == version,
              BundleState.compatible(m["compatibility"], shell: shellVersion)
        else { throw Failure.contract("Web Bundle 清单、版本范围或入口不匹配") }
    }

    static func valid(_ version: String) -> Bool {
        BundleState.newer(version, embeddedVersion) && (try? validate(directory(version), version: version)) != nil
    }

    private static func persist() {
        var data: [String: Any] = ["confirmed": state.confirmed, "attempts": state.attempts,
            "history": state.history, "bad": state.blocked]
        data["active"] = state.active
        data["pending"] = state.pending
        defaults.set(data, forKey: stateKey)
    }

    private static func restore() {
        let data = defaults.dictionary(forKey: stateKey)
        func value(_ name: String) -> Any? {
            if let data { return data[name] }
            return defaults.object(forKey: prefix + name)
        }
        state.active = (value("active") as? String).flatMap { BundleState.isVersion($0) ? $0 : nil }
        state.pending = (value("pending") as? String).flatMap { BundleState.isVersion($0) ? $0 : nil }
        state.confirmed = state.active == nil || value("confirmed") as? Bool == true
        state.attempts = value("attempts") as? Int ?? 0
        state.history = Array((value("history") as? [String] ?? []).filter(BundleState.isVersion).prefix(3))
        state.blocked = Array((value("bad") as? [String] ?? []).filter(BundleState.isVersion).suffix(20))
    }

    static func prepareBeforeBridge() -> URL? {
        queue.sync {
            if !prepared {
                let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? ""
                let binary = shellVersion + "-" + build
                if defaults.string(forKey: prefix + "binary") == binary {
                    restore()
                } else {
                    try? FileManager.default.removeItem(at: root)
                    defaults.set(binary, forKey: prefix + "binary")
                }
                state.prepare(automatic: AppShellConfig.hotUpdateApply == "next-launch", valid: valid)
                persist()
                prune()
                prepared = true
            }
            return state.active.map(directory)
        }
    }

    static func snapshot() -> BundleState { queue.sync { state } }

    static func change<T>(_ action: (inout BundleState) -> T) -> T {
        queue.sync {
            let result = action(&state)
            persist()
            return result
        }
    }

    static func stage(_ version: String, baseline: String) -> Bool {
        queue.sync {
            guard state.current == baseline, state.accepts(version), valid(version) else { return false }
            state.pending = version
            persist()
            prune()
            return true
        }
    }

    private static func prune() {
        let keep = Set(state.history + [state.active, state.pending].compactMap { $0 })
        for name in (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
            where BundleState.isVersion(name) && !keep.contains(name) {
            try? FileManager.default.removeItem(at: directory(name))
        }
    }
}
