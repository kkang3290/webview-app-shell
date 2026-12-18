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
    private static let maxMetadataBytes: Int64 = 64 * 1024
    private static let maxBundleBytes: Int64 = 100 * 1024 * 1024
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

    static func allowedInstallURL(_ raw: String) -> URL? {
        guard !AppShellConfig.hotUpdateLatestURL.isEmpty,
              let configured = URL(string: AppShellConfig.hotUpdateLatestURL),
              configured.scheme?.lowercased() == "https",
              configured.user == nil, configured.password == nil,
              let configuredHost = configured.host?.lowercased(),
              let target = URL(string: raw),
              target.scheme?.lowercased() == "https",
              target.user == nil, target.password == nil,
              let targetHost = target.host?.lowercased(),
              targetHost == configuredHost,
              (target.port ?? 443) == (configured.port ?? 443)
        else { return nil }
        return target
    }

    @objc func install(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = Self.allowedInstallURL(raw),
              let version = call.getString("version"), let sha256 = call.getString("sha256").flatMap(Self.parseSha256)
        else { return call.reject("需要同源 https 的 url、三段版本号和 sha256", "INVALID_ARGUMENT") }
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

    private final class BoundedDataDelegate: NSObject, URLSessionDataDelegate {
        let maxBytes: Int64
        let done = DispatchSemaphore(value: 0)
        private var buffer = Data()
        private(set) var result: Result<Data, Error> = .failure(Failure.invalid("no response"))
        private var failed = false

        init(maxBytes: Int64) { self.maxBytes = maxBytes }

        func urlSession(_: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void)
        {
            if let url = request.url, url.scheme?.lowercased() == "https", url.user == nil, url.password == nil {
                completionHandler(request)
            } else {
                completionHandler(nil)
            }
        }

        func urlSession(_: URLSession, dataTask _: URLSessionDataTask, didReceive response: URLResponse,
                        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void)
        {
            if let status = (response as? HTTPURLResponse)?.statusCode, status != 200 {
                self.failed = true
                self.result = .failure(Failure.http(status))
                completionHandler(.cancel)
                return
            }
            if response.expectedContentLength > self.maxBytes {
                self.failed = true
                self.result = .failure(Failure.invalid("response exceeds size limit"))
                completionHandler(.cancel)
                return
            }
            completionHandler(.allow)
        }

        func urlSession(_: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            guard !self.failed else { return }
            if Int64(self.buffer.count) + Int64(data.count) > self.maxBytes {
                self.failed = true
                self.result = .failure(Failure.invalid("response exceeds size limit"))
                dataTask.cancel()
                return
            }
            self.buffer.append(data)
        }

        func urlSession(_: URLSession, task _: URLSessionTask, didCompleteWithError error: Error?) {
            if !self.failed {
                if let error { self.result = .failure(error) }
                else { self.result = .success(self.buffer) }
            }
            self.done.signal()
        }
    }

    private final class BoundedDownloadDelegate: NSObject, URLSessionDownloadDelegate {
        let maxBytes: Int64
        let target: URL
        let done = DispatchSemaphore(value: 0)
        private(set) var result: Result<Void, Error> = .failure(Failure.invalid("no response"))
        private var failed = false

        init(maxBytes: Int64, target: URL) {
            self.maxBytes = maxBytes
            self.target = target
        }

        func urlSession(_: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void)
        {
            if let url = request.url, url.scheme?.lowercased() == "https", url.user == nil, url.password == nil {
                completionHandler(request)
            } else {
                completionHandler(nil)
            }
        }

        func urlSession(_: URLSession, downloadTask: URLSessionDownloadTask, didWriteData _: Int64,
                        totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64)
        {
            guard !self.failed else { return }
            if totalBytesWritten > self.maxBytes || totalBytesExpectedToWrite > self.maxBytes {
                self.failed = true
                self.result = .failure(Failure.invalid("bundle exceeds size limit"))
                downloadTask.cancel()
            }
        }

        func urlSession(_: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
            guard !self.failed else { return }
            if let status = (downloadTask.response as? HTTPURLResponse)?.statusCode, status != 200 {
                self.failed = true
                self.result = .failure(Failure.http(status))
                return
            }
            let size = ((try? FileManager.default.attributesOfItem(atPath: location.path))?[.size] as? NSNumber)?.int64Value ?? 0
            if size > self.maxBytes {
                self.failed = true
                self.result = .failure(Failure.invalid("bundle exceeds size limit"))
                return
            }
            self.result = Result { try FileManager.default.moveItem(at: location, to: self.target) }
        }

        func urlSession(_: URLSession, task _: URLSessionTask, didCompleteWithError error: Error?) {
            if !self.failed, let error { self.result = .failure(error) }
            self.done.signal()
        }
    }

    private static func makeSession(delegate: URLSessionDelegate) -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 600
        return URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
    }

    private func get(_ url: URL) throws -> Data {
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil else {
            throw Failure.invalid("https URL required")
        }
        let delegate = BoundedDataDelegate(maxBytes: Self.maxMetadataBytes)
        let session = Self.makeSession(delegate: delegate)
        defer { session.finishTasksAndInvalidate() }
        session.dataTask(with: url).resume()
        delegate.done.wait()
        return try delegate.result.get()
    }

    private func download(_ url: URL, to target: URL) throws {
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil else {
            throw Failure.invalid("https URL required")
        }
        let delegate = BoundedDownloadDelegate(maxBytes: Self.maxBundleBytes, target: target)
        let session = Self.makeSession(delegate: delegate)
        defer { session.finishTasksAndInvalidate() }
        session.downloadTask(with: url).resume()
        delegate.done.wait()
        try delegate.result.get()
    }
}
