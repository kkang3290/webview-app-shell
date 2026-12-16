import Capacitor
import CryptoKit
import Foundation

@objc(WebBundleUpdaterPlugin)
final class WebBundleUpdaterPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "WebBundleUpdaterPlugin"
    let jsName = "WebBundleUpdater"
    let pluginMethods: [CAPPluginMethod] = [
        "getInfo", "notifyReady", "install", "activate", "pending", "check", "history", "rollback"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private enum Failure: Error { case http(Int), checksum, invalid(String) }
    private let queue = DispatchQueue(label: "appshell.webbundle", qos: .utility)

    override func load() {
        if AppShellConfig.hotUpdateApply == "next-launch" { queue.async { _ = try? self.checkLatest() } }
    }

    private func checkLatest() throws -> String {
        let state = WebBundleStore.snapshot()
        guard BundleState.isVersion(state.baked) else { return "no-baseline" }
        guard let latestURL = URL(string: AppShellConfig.hotUpdateLatestURL) else { return "bad-url" }
        let data = try get(latestURL)
        guard let latest = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let version = latest["version"] as? String, BundleState.newer(version, state.current)
        else { return "up-to-date" }
        if state.blocked.contains(version) { return "known-bad" }
        if let reason = BundleState.policy(latest, shell: WebBundleStore.shellVersion, bucket: WebBundleStore.bucket) {
            WebBundleStore.change { if $0.pending == version { $0.pending = nil } }
            return reason
        }
        if state.pending == version, WebBundleStore.valid(version) { return "already-installed" }
        guard let raw = latest["url"] as? String, !raw.isEmpty,
              let url = URL(string: raw, relativeTo: latestURL)?.absoluteURL, url.scheme == "https",
              let sums = URL(string: url.absoluteString + ".sha256") else { return "bad-url" }
        guard let sha = Self.parseSha256(String(decoding: try get(sums), as: UTF8.self)) else { return "no-checksum" }
        do {
            _ = try install(url: url, version: version, sha256: sha)
        } catch Failure.checksum { return "checksum-mismatch" }
        catch WebBundleStore.Failure.contract { return "rejected" }
        return WebBundleStore.stage(version, baseline: state.current) ? "installed" : "up-to-date"
    }

    static func parseSha256(_ body: String) -> String? {
        guard let first = body.split(whereSeparator: { $0.isWhitespace }).first, first.count == 64,
              first.allSatisfy({ $0.isHexDigit }) else { return nil }
        return first.lowercased()
    }

    @objc func check(_ call: CAPPluginCall) {
        queue.async {
            do { call.resolve(["status": try self.checkLatest()]) }
            catch { call.reject("检查热更新失败", "UPDATE_FAILED") }
        }
    }

    @objc func getInfo(_ call: CAPPluginCall) {
        let state = WebBundleStore.snapshot()
        call.resolve(["shellVersion": WebBundleStore.shellVersion, "bakedVersion": state.baked,
            "bundleVersion": state.active as Any? ?? NSNull(), "apply": AppShellConfig.hotUpdateApply,
            "webVersion": state.current])
    }

    @objc func pending(_ call: CAPPluginCall) {
        let version = WebBundleStore.snapshot().pending
        call.resolve(["pending": version.map { ["version": $0] } as Any? ?? NSNull()])
    }

    @objc func history(_ call: CAPPluginCall) {
        let state = WebBundleStore.snapshot()
        call.resolve(["active": state.current, "baked": state.baked, "confirmed": state.confirmed,
            "history": state.history, "blocked": state.blocked, "pending": state.pending as Any? ?? NSNull()])
    }

    @objc func notifyReady(_ call: CAPPluginCall) {
        WebBundleStore.change { $0.confirm() }
        call.resolve()
    }

    @objc func install(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw), url.scheme == "https",
              let version = call.getString("version"), let sha256 = call.getString("sha256").flatMap(Self.parseSha256)
        else { return call.reject("需要 https 的 url、三段版本号和 sha256", "INVALID_ARGUMENT") }
        queue.async {
            let state = WebBundleStore.snapshot()
            guard state.accepts(version) else { return call.reject("不可安装的版本", "UPDATE_REJECTED") }
            do {
                let dir = try self.install(url: url, version: version, sha256: sha256)
                guard WebBundleStore.stage(version, baseline: state.current) else {
                    return call.reject("当前版本已改变", "UPDATE_REJECTED")
                }
                call.resolve(["path": dir.path])
            } catch { call.reject("热更新包安装失败: \(error)", "UPDATE_FAILED") }
        }
    }

    @objc func activate(_ call: CAPPluginCall) {
        let pending = WebBundleStore.snapshot().pending
        guard let version = call.getString("version") ?? pending, version == pending, WebBundleStore.valid(version) else {
            return call.reject("没有可用的待启用版本", "UPDATE_REJECTED")
        }
        let dir = WebBundleStore.directory(version)
        if let path = call.getString("path"), URL(fileURLWithPath: path).standardizedFileURL.path != dir.standardizedFileURL.path {
            return call.reject("path 与 version 不对应", "WEB_BUNDLE_CONTRACT_MISMATCH")
        }
        switchPage(call) { $0.activate(version, attempts: 0) }
    }

    @objc func rollback(_ call: CAPPluginCall) {
        let target = call.getString("version")
        switchPage(call) { $0.rollback(target, valid: WebBundleStore.valid) }
    }

    private func switchPage(_ call: CAPPluginCall, _ change: @escaping (inout BundleState) -> Bool) {
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController as? CAPBridgeViewController, WebBundleStore.change(change)
            else { return call.reject("更新目标不可用", "UPDATE_REJECTED") }
            let state = WebBundleStore.snapshot()
            let root = state.active.map(WebBundleStore.directory) ?? WebBundleStore.bakedRoot
            call.resolve(["version": state.current])
            host.setServerBasePath(path: root.path)
        }
    }

    private func install(url: URL, version: String, sha256: String) throws -> URL {
        let final = WebBundleStore.directory(version)
        if (try? WebBundleStore.validate(final, version: version)) != nil { return final }
        let files = FileManager.default
        let archive = files.temporaryDirectory.appendingPathComponent("appshell-webbundle-\(version).zip")
        let staging = WebBundleStore.root.appendingPathComponent("\(version).tmp", isDirectory: true)
        defer {
            try? files.removeItem(at: archive)
            try? files.removeItem(at: staging)
        }
        try? files.removeItem(at: archive)
        try self.download(url, to: archive)
        guard try Self.sha256(of: archive) == sha256 else { throw Failure.checksum }
        try? files.removeItem(at: staging)
        try files.createDirectory(at: staging, withIntermediateDirectories: true)
        try ShellZip.extract(archive, to: staging)
        try WebBundleStore.validate(staging, version: version)
        try? files.removeItem(at: final)
        try files.moveItem(at: staging, to: final)
        // 热更包随时可以重新下载，不占用户的 iCloud 备份
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var root = WebBundleStore.root
        try? root.setResourceValues(values)
        return final
    }

    private static func sha256(of file: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 600
        return URLSession(configuration: configuration)
    }()

    private func get(_ url: URL) throws -> Data {
        var result: Result<Data, Error> = .failure(Failure.invalid("no response"))
        let done = DispatchSemaphore(value: 0)
        Self.session.dataTask(with: url) { data, response, error in
            if let error { result = .failure(error) }
            else if let status = (response as? HTTPURLResponse)?.statusCode, status != 200 { result = .failure(Failure.http(status)) }
            else { result = .success(data ?? Data()) }
            done.signal()
        }.resume()
        done.wait()
        return try result.get()
    }

    private func download(_ url: URL, to target: URL) throws {
        var result: Result<Void, Error> = .failure(Failure.invalid("no response"))
        let done = DispatchSemaphore(value: 0)
        Self.session.downloadTask(with: url) { file, response, error in
            if let error { result = .failure(error) }
            else if let status = (response as? HTTPURLResponse)?.statusCode, status != 200 { result = .failure(Failure.http(status)) }
            else if let file { result = Result { try FileManager.default.moveItem(at: file, to: target) } }
            done.signal()
        }.resume()
        done.wait()
        try result.get()
    }
}
