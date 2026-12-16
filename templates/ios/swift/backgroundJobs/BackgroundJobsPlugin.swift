import BackgroundTasks
import Capacitor
import UIKit

// 一个系统刷新请求驱动整个队列。状态变化、到期检查和取消均在主队列上执行。
@objc(BackgroundJobsPlugin)
final class BackgroundJobsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BackgroundJobsPlugin"
    let jsName = "BackgroundJobs"
    let pluginMethods: [CAPPluginMethod] = ["schedule", "list", "get", "cancel", "remove"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private static let queue = RefreshQueue()

    static func registerScheduler() { queue.register() }
    @objc func schedule(_ call: CAPPluginCall) { perform("schedule", call) }
    @objc func get(_ call: CAPPluginCall) { perform("get", call) }
    @objc func list(_ call: CAPPluginCall) { perform("list", call) }
    @objc func cancel(_ call: CAPPluginCall) { perform("cancel", call) }
    @objc func remove(_ call: CAPPluginCall) { perform("remove", call) }
    private func perform(_ action: String, _ call: CAPPluginCall) {
        DispatchQueue.main.async { Self.queue.perform(action, call) }
    }
}

private final class RefreshQueue {
    typealias Record = [String: Any]
    private let key = "appshell.jobs." + AppShellConfig.environment
    private let identifier = (Bundle.main.bundleIdentifier ?? "") + ".appshell.refresh"
    private let sources: [String: String] = {
        let config = try? JSONSerialization.jsonObject(with: Data(AppShellConfig.runtimeInfo.utf8)) as? Record
        return config?["backgroundJobs"] as? [String: String] ?? [:]
    }()
    private var records: [String: Record] = [:]
    private var wake: DispatchWorkItem?
    private var active: JobFetch?
    private var background: BGTask?
    private var registered = false
    private var now: Double { floor(Date().timeIntervalSince1970 * 1000) }

    func register() {
        if let saved = UserDefaults.standard.data(forKey: key),
           let value = try? JSONSerialization.jsonObject(with: saved) as? [String: Record] { records = value }
        registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            self.background = task
            task.expirationHandler = {
                DispatchQueue.main.async {
                    guard self.background === task else { return }
                    self.active?.cancel()
                    self.active = nil
                    self.finish(false)
                    self.arm()
                }
            }
            self.run()
        }
        NotificationCenter.default.addObserver(self, selector: #selector(run), name: UIApplication.didBecomeActiveNotification, object: nil)
        arm()
    }

    private func save() {
        if let value = try? JSONSerialization.data(withJSONObject: records) { UserDefaults.standard.set(value, forKey: key) }
    }

    private func snapshot(_ job: Record) -> Record { job.filter { $0.key != "url" } }
    private func scheduled() -> [Record] {
        records.values.filter { $0["state"] as? String == "scheduled" }.sorted {
            ($0["dueAt"] as? Double ?? 0) < ($1["dueAt"] as? Double ?? 0)
        }
    }

    @discardableResult private func arm() -> Bool {
        wake?.cancel()
        guard let next = scheduled().first, let due = next["dueAt"] as? Double else {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
            return true
        }
        if active == nil && UIApplication.shared.applicationState == .active {
            let item = DispatchWorkItem { self.run() }
            wake = item
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0, due - now) / 1000, execute: item)
        }
        guard registered else { return false }
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = Date(timeIntervalSince1970: due / 1000)
        do { try BGTaskScheduler.shared.submit(request); return true }
        catch { return false }
    }

    private func finish(_ success: Bool) {
        let task = background
        background = nil
        task?.setTaskCompleted(success: success)
    }

    @objc private func run() {
        guard active == nil, background != nil || UIApplication.shared.applicationState == .active else { return }
        guard let next = scheduled().first, let id = next["id"] as? String,
              let due = next["dueAt"] as? Double, due <= now else {
            finish(true)
            arm()
            return
        }
        guard let source = next["source"] as? String else {
            complete(id, true, nil)
            return
        }
        guard let address = sources[source], address == next["url"] as? String, let url = URL(string: address) else {
            complete(id, false, nil)
            return
        }
        let fetch = JobFetch(id)
        active = fetch
        fetch.start(url) { [weak fetch] value in
            guard let fetch, self.active === fetch else { return }
            self.active = nil
            self.complete(id, value != nil, value)
        }
    }

    private func complete(_ id: String, _ success: Bool, _ data: Record?) {
        records[id]?["state"] = success ? "completed" : "failed"
        records[id]?["data"] = data as Any? ?? NSNull()
        save()
        finish(success)
        arm()
    }

    func perform(_ action: String, _ call: CAPPluginCall) {
        if action == "list" { return call.resolve(["jobs": records.values.map(snapshot)]) }
        guard let id = call.getString("id"), id.range(of: "^[a-zA-Z0-9_-]{1,64}$", options: .regularExpression) != nil
            else { return call.reject("任务 ID 无效", "INVALID_ARGUMENT") }
        if action == "schedule" {
            guard let delay = call.getDouble("delayMs"), delay.rounded() == delay, (1000...604800000).contains(delay)
                else { return call.reject("调度间隔无效", "INVALID_ARGUMENT") }
            guard records.count < 16, records[id] == nil else { return call.reject("任务已存在或队列已满", "BUSY") }
            var job: Record = ["id": id, "dueAt": now + delay, "state": "scheduled", "data": NSNull(), "source": NSNull()]
            if let name = call.getString("source") {
                guard let url = sources[name] else { return call.reject("数据源未登记", "INVALID_ARGUMENT") }
                job["source"] = name
                job["url"] = url
            }
            records[id] = job
            save()
            guard arm() else {
                records.removeValue(forKey: id)
                save()
                arm()
                return call.reject("系统后台刷新不可用", "UNAVAILABLE")
            }
            return call.resolve(snapshot(job))
        }
        guard var job = records[id] else { return call.reject("找不到任务", "NOT_FOUND") }
        let pending = job["state"] as? String == "scheduled"
        if action == "remove" {
            if pending { return call.reject("请先取消任务", "BUSY") }
            records.removeValue(forKey: id)
            save()
            return call.resolve()
        }
        if action == "cancel" && pending {
            if active?.id == id { active?.cancel(); active = nil; finish(false) }
            job["state"] = "cancelled"
            records[id] = job
            save()
            arm()
        }
        call.resolve(snapshot(job))
    }
}

private final class JobFetch: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    let id: String
    private var buffer = Data()
    private var callback: (([String: Any]?) -> Void)?
    private var session: URLSession?
    init(_ id: String) { self.id = id }
    func start(_ url: URL, completion: @escaping ([String: Any]?) -> Void) {
        callback = completion
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 15
        session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
        session?.dataTask(with: url).resume()
    }
    func cancel() { callback = nil; session?.invalidateAndCancel(); session = nil }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        if buffer.count + data.count > 32768 { dataTask.cancel(); return }
        buffer.append(data)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        defer { cancel() }
        guard error == nil, (task.response as? HTTPURLResponse)?.statusCode == 200 else { callback?(nil); return }
        callback?(try? JSONSerialization.jsonObject(with: buffer) as? [String: Any])
    }
}
