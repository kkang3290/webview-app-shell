import Capacitor
import Foundation

private struct DownloadRow: Codable {
    let id: String
    let name: String
    var url: URL?
    var state = "queued"
    var taskID: Int?
    var received: Int64 = 0
    var total: Int64?
    var error: String?
    var active: Bool { state == "running" || state == "queued" }
    var view: [String: Any] {
        ["id": id, "name": name, "received": received, "total": total as Any? ?? NSNull(),
         "state": state, "error": error as Any? ?? NSNull()]
    }
}

final class DownloadQueue: NSObject, URLSessionDownloadDelegate {
    static let shared = DownloadQueue()
    private let maxBytes: Int64 = 512 * 1024 * 1024
    private let identifier = (Bundle.main.bundleIdentifier ?? "appshell") + ".shell-downloads"
    private let queue: OperationQueue = {
        let operations = OperationQueue()
        operations.maxConcurrentOperationCount = 1
        operations.qualityOfService = .utility
        return operations
    }()
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: identifier)
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        return URLSession(configuration: config, delegate: self, delegateQueue: queue)
    }()
    private let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    private var directory: URL { base.appendingPathComponent("appshell-downloads", isDirectory: true) }
    private var files: URL { base.appendingPathComponent("appshell-files", isDirectory: true) }
    private var index: URL { directory.appendingPathComponent("tasks.json") }
    private var rows: [String: DownloadRow] = [:]
    private var tasks: [String: URLSessionDownloadTask] = [:]
    private let events = DownloadEvents()
    private var pausing: Set<String> = []
    private var ready = false
    private var waiting: [() -> Void] = []
    private var loadFailed = false

    private func resumeFile(_ id: String) -> URL { directory.appendingPathComponent(id + ".resume") }

    private func persist(_ row: DownloadRow) throws {
        rows[row.id] = row
        try JSONEncoder().encode(rows).write(to: index, options: .atomic)
    }

    func reconnect() {
        queue.addOperation {
            do {
                try FileManager.default.createDirectory(at: self.directory, withIntermediateDirectories: true)
                try FileManager.default.createDirectory(at: self.files, withIntermediateDirectories: true)
                if FileManager.default.fileExists(atPath: self.index.path) {
                    self.rows = try JSONDecoder().decode([String: DownloadRow].self, from: Data(contentsOf: self.index))
                }
            } catch { self.loadFailed = true }
            self.session.getAllTasks { existing in
                self.queue.addOperation {
                    for case let task as URLSessionDownloadTask in existing {
                        guard let id = task.taskDescription, let row = self.rows[id],
                              row.active, row.taskID == task.taskIdentifier else { continue }
                        self.tasks[id] = task
                        if task.state == .suspended { task.resume() }
                    }
                    for var row in Array(self.rows.values) where row.active && self.tasks[row.id] == nil {
                        row.state = "failed"
                        row.error = "INTERRUPTED"
                        try? self.persist(row)
                    }
                    self.ready = true
                    let pending = self.waiting
                    self.waiting.removeAll()
                    pending.forEach { $0() }
                }
            }
        }
    }

    func handleEvents(_ id: String, _ handler: @escaping () -> Void) -> Bool {
        guard id == identifier else { return false }
        queue.addOperation {
            self.events.register { DispatchQueue.main.async { handler() } }
        }
        return true
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        events.finish()
    }

    private func start(_ input: DownloadRow) throws -> DownloadRow {
        var row = input
        let task: URLSessionDownloadTask
        if let data = try? Data(contentsOf: resumeFile(row.id)), !data.isEmpty {
            task = session.downloadTask(withResumeData: data)
        } else {
            guard let url = row.url else { throw URLError(.badURL) }
            var request = URLRequest(url: url)
            request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
            task = session.downloadTask(with: request)
            row.received = 0
            row.total = nil
        }
        row.state = "queued"
        row.error = nil
        row.taskID = task.taskIdentifier
        task.taskDescription = row.id
        let previous = rows[row.id]
        do { try persist(row) } catch {
            rows[row.id] = previous
            task.cancel()
            throw error
        }
        tasks[row.id] = task
        try? FileManager.default.removeItem(at: resumeFile(row.id))
        task.resume()
        return row
    }

    func perform(_ action: String, _ call: CAPPluginCall) {
        queue.addOperation {
            let run = {
                guard !self.loadFailed else { return call.reject("无法打开任务记录", "FILE_ERROR") }
                do { try self.execute(action, call) }
                catch { call.reject("下载服务不可用", "DOWNLOAD_ERROR") }
            }
            if self.ready { run() } else { self.waiting.append(run) }
        }
    }

    private func execute(_ action: String, _ call: CAPPluginCall) throws {
        if action == "list" { return call.resolve(["tasks": rows.values.map { $0.view }]) }
        if action == "enqueue" {
            guard let name = call.getString("name"), !name.hasSuffix("."),
                  name.range(of: #"^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}\z"#, options: .regularExpression) != nil,
                  let raw = call.getString("url"), let url = URL(string: raw), url.scheme?.lowercased() == "https",
                  let host = url.host, !host.isEmpty, url.user == nil, url.password == nil
            else { return call.reject("下载参数无效", "INVALID_ARGUMENT") }
            guard !FileManager.default.fileExists(atPath: files.appendingPathComponent(name).path),
                  !rows.values.contains(where: { $0.name == name && !["cancelled", "completed"].contains($0.state) })
            else { return call.reject("文件已存在", "ALREADY_EXISTS") }
            let row = try start(DownloadRow(id: UUID().uuidString, name: name, url: url))
            return call.resolve(row.view)
        }
        guard let id = call.getString("id"), var row = rows[id] else { return call.reject("任务不存在", "NOT_FOUND") }
        switch action {
        case "get": call.resolve(row.view)
        case "pause" where row.active:
            guard let task = tasks[id] else { return call.reject("任务未开始", "INVALID_STATE") }
            let previous = row
            row.state = "paused"
            row.taskID = nil
            do { try persist(row) } catch { rows[id] = previous; throw error }
            tasks.removeValue(forKey: id)
            pausing.insert(id)
            task.cancel(byProducingResumeData: { data in
                self.queue.addOperation {
                    self.pausing.remove(id)
                    guard let paused = self.rows[id], paused.state == "paused" else {
                        return call.reject("任务已变更", "INVALID_STATE")
                    }
                    do {
                        try data?.write(to: self.resumeFile(id), options: .atomic)
                        call.resolve(paused.view)
                    } catch { call.reject("保存续传记录失败", "FILE_ERROR") }
                }
            })
        case "resume" where ["paused", "failed"].contains(row.state) && !pausing.contains(id):
            call.resolve(try start(row).view)
        case "cancel" where !["cancelled", "completed"].contains(row.state):
            tasks.removeValue(forKey: id)?.cancel()
            try? FileManager.default.removeItem(at: resumeFile(id))
            row.state = "cancelled"
            row.url = nil
            row.error = nil
            row.taskID = nil
            row.received = 0
            try persist(row)
            call.resolve(row.view)
        case "remove" where ["cancelled", "completed", "failed"].contains(row.state):
            try? FileManager.default.removeItem(at: resumeFile(id))
            rows.removeValue(forKey: id)
            try JSONEncoder().encode(rows).write(to: index, options: .atomic)
            call.resolve()
        default: call.reject("当前状态不允许此操作", "INVALID_STATE")
        }
    }

    private func record(_ task: URLSessionTask) -> DownloadRow? {
        guard let id = task.taskDescription, let row = rows[id], row.taskID == task.taskIdentifier,
              row.active || (row.state == "failed" && row.error == "INTERRUPTED") else { return nil }
        return row
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard var row = record(downloadTask) else { return }
        if totalBytesWritten > maxBytes || (totalBytesExpectedToWrite > 0 && totalBytesExpectedToWrite > maxBytes) {
            row.state = "failed"
            row.error = "TOO_LARGE"
            row.taskID = nil
            tasks.removeValue(forKey: row.id)
            try? persist(row)
            downloadTask.cancel()
            return
        }
        row.state = "running"
        row.received = totalBytesWritten
        row.total = totalBytesExpectedToWrite >= 0 ? totalBytesExpectedToWrite : nil
        rows[row.id] = row
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard var row = record(downloadTask) else { return }
        let destination = files.appendingPathComponent(row.name)
        defer {
            tasks.removeValue(forKey: row.id)
            try? persist(row)
        }
        row.state = "failed"
        guard let response = downloadTask.response as? HTTPURLResponse,
              response.url?.scheme?.lowercased() == "https",
              let expectedHost = row.url?.host?.lowercased(),
              response.url?.host?.lowercased() == expectedHost,
              [200, 206].contains(response.statusCode) else {
            row.error = "HTTP_ERROR"
            return
        }
        do {
            let size = Int64(try location.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
            let rawLength = response.value(forHTTPHeaderField: "Content-Length")?.trimmingCharacters(in: .whitespaces)
            let length: Int64
            if let rawLength {
                guard let parsed = Int64(rawLength), parsed >= 0 else {
                    row.error = "HTTP_ERROR"
                    return
                }
                length = parsed
            } else {
                length = -1
            }
            let range = response.value(forHTTPHeaderField: "Content-Range")
            let rangeTotal = range.flatMap { header -> Int64? in
                guard header.hasPrefix("bytes ") else { return nil }
                let parts = header.dropFirst(6).split(separator: "/", omittingEmptySubsequences: false)
                return parts.count == 2 ? Int64(parts[1]) : nil
            }
            if size > maxBytes || length > maxBytes || (rangeTotal != nil && rangeTotal! > maxBytes) {
                row.error = "TOO_LARGE"
                return
            }
            let encoding = response.value(forHTTPHeaderField: "Content-Encoding")?.lowercased() ?? "identity"
            guard encoding == "identity",
                  DownloadPolicy.complete(status: response.statusCode, size: size, length: length, range: range) else {
                row.error = response.statusCode == 206 ? "INVALID_RANGE" : "INCOMPLETE"
                return
            }
            try FileManager.default.moveItem(at: location, to: destination)
            row.received = size
            row.total = row.received
            row.state = "completed"
            row.url = nil
            row.error = nil
        } catch {
            row.error = FileManager.default.fileExists(atPath: destination.path) ? "ALREADY_EXISTS" : "FILE_ERROR"
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard var row = record(task), let error = error as NSError? else { return }
        tasks.removeValue(forKey: row.id)
        if let data = error.userInfo[NSURLSessionDownloadTaskResumeData] as? Data {
            try? data.write(to: resumeFile(row.id), options: .atomic)
        }
        row.state = "failed"
        row.error = "DOWNLOAD_ERROR"
        try? persist(row)
    }
}
