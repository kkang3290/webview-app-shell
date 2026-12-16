import Capacitor
import MetricKit
import UIKit
import WebKit

/// 使用独立于页面的主线程定时器。保留 Capacitor 的导航代理和 WebContent 进程退出恢复逻辑。
@objc(ShellDiagnosticsPlugin)
final class ShellDiagnosticsPlugin: CAPPlugin, CAPBridgedPlugin, MXMetricManagerSubscriber {
    let identifier = "ShellDiagnosticsPlugin"
    let jsName = "ShellDiagnostics"
    let pluginMethods: [CAPPluginMethod] = ["markReady", "getReport", "clear"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let historyKey = "appshell.startup.events"
    private let diagnosticDate = "appshell.diagnostics.lastReport"
    private var events: [[String: Any]] = []
    private var metadata: [String: Any] = [:]
    private var observation: NSKeyValueObservation?
    private var timer: DispatchWorkItem?
    private weak var alert: UIAlertController?
    private var start: TimeInterval = 0
    private var generation = 0
    private enum Phase { case idle, loading, failed, complete }
    private var phase = Phase.idle
    private var foreground = false

    override func load() {
        guard let runtime = try? JSONSerialization.jsonObject(with: Data(AppShellConfig.runtimeInfo.utf8)) as? [String: Any],
              let settings = runtime["diagnostics"] as? [String: Any], let webView else { return }
        metadata = settings
        metadata["schemaVersion"] = 1
        metadata["app"] = runtime.filter { ["appId", "version", "build", "environment", "platform"].contains($0.key) }
        events = UserDefaults.standard.array(forKey: historyKey) as? [[String: Any]] ?? []
        if UserDefaults.standard.object(forKey: diagnosticDate) == nil {
            UserDefaults.standard.set(Date(), forKey: diagnosticDate)
        }
        MXMetricManager.shared.add(self)
        foreground = UIApplication.shared.applicationState == .active
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(pause), name: UIApplication.willResignActiveNotification, object: nil)
        observation = webView.observe(\.isLoading, options: [.new]) { [weak self] view, _ in
            guard let self else { return }
            if view.isLoading {
                self.cancel()
                self.start = ProcessInfo.processInfo.systemUptime
                self.phase = .loading
                self.record("navigation")
                self.schedule()
            } else if self.phase != .idle {
                self.record("loaded")
                if self.phase == .failed && self.foreground {
                    let id = self.generation
                    view.evaluateJavaScript(AppShellConfig.startupProbe) { [weak self] value, _ in
                        guard let self, id == self.generation, value as? String == "content" else { return }
                        self.complete("content")
                    }
                }
            }
        }
    }

    deinit {
        MXMetricManager.shared.remove(self)
        timer?.cancel()
        NotificationCenter.default.removeObserver(self)
    }

    private func record(_ event: String) {
        let duration = ProcessInfo.processInfo.systemUptime - start
        append(event, date: Date(), duration: duration)
    }

    private func append(_ event: String, date: Date, duration: TimeInterval) {
        events.append(["event": event, "at": Int(date.timeIntervalSince1970 * 1000), "elapsedMs": Int(duration * 1000)])
        if events.count > 64 { events.removeFirst(events.count - 64) }
        UserDefaults.standard.set(events, forKey: historyKey)
    }

    // 系统可能延迟投递。时间取报告区间终点，不读取调用栈或诊断原文。
    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let after = UserDefaults.standard.object(forKey: self.diagnosticDate) as? Date else { return }
            for payload in payloads.sorted(by: { $0.timeStampEnd < $1.timeStampEnd }) where payload.timeStampEnd > after {
                let date = payload.timeStampEnd
                for _ in 0..<min(64, payload.crashDiagnostics?.count ?? 0) {
                    self.append("native_crash", date: date, duration: 0)
                }
                for _ in 0..<min(64, payload.hangDiagnostics?.count ?? 0) {
                    self.append("native_hang", date: date, duration: 0)
                }
                UserDefaults.standard.set(date, forKey: self.diagnosticDate)
            }
        }
    }

    private func report() -> [String: Any] {
        var result = metadata
        result["events"] = events
        return result
    }

    private func cancel() {
        generation += 1
        timer?.cancel()
        timer = nil
        alert?.dismiss(animated: false)
        alert = nil
    }

    @objc private func pause() {
        foreground = false
        cancel()
    }

    @objc private func resume() {
        foreground = true
        if phase == .failed { showFailure() }
        else { schedule() }
    }

    private func after(_ ms: Int, _ run: @escaping (ShellDiagnosticsPlugin) -> Void) {
        timer?.cancel()
        let id = generation
        let item = DispatchWorkItem { [weak self] in
            guard let self, self.generation == id, self.foreground else { return }
            run(self)
        }
        timer = item
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms), execute: item)
    }

    private func schedule() {
        guard foreground, phase == .loading else { return }
        after(AppShellConfig.startupTimeoutMs) { $0.check() }
    }

    private func check() {
        let id = generation
        after(2000) { $0.fail("unresponsive") }
        webView?.evaluateJavaScript(AppShellConfig.startupProbe) { [weak self] value, error in
            guard let self, self.generation == id else { return }
            if error != nil { self.fail("load_failed"); return }
            switch value as? String {
            case "hidden": self.cancel(); self.schedule()
            case "content": self.complete("content")
            case "inconclusive": self.complete("inconclusive")
            case "blank": self.fail(self.webView?.isLoading == false ? "blank" : "timeout")
            default: self.fail("timeout")
            }
        }
    }

    private func complete(_ event: String) {
        guard phase == .loading || phase == .failed else { return }
        cancel()
        phase = .complete
        record(event)
    }

    private func fail(_ event: String) {
        cancel()
        phase = .failed
        record(event)
        showFailure()
    }

    private func showFailure() {
        guard foreground, phase == .failed, alert == nil, let host = bridge?.viewController else { return }
        guard host.viewIfLoaded?.window != nil, host.presentedViewController == nil else {
            after(1000) { $0.showFailure() }
            return
        }
        let id = generation
        let dialog = UIAlertController(title: "页面未能正常启动",
            message: "可以继续等待，或重新加载首页。重新加载可能丢失未保存的内容。", preferredStyle: .alert)
        dialog.addAction(UIAlertAction(title: "重新加载", style: .destructive) { [weak self] _ in
            guard let self, self.generation == id, let url = self.bridge?.config.appStartServerURL else { return }
            self.complete("retry")
            self.webView?.load(URLRequest(url: url))
        })
        dialog.addAction(UIAlertAction(title: "复制诊断", style: .default) { [weak self] _ in
            guard let self, self.generation == id,
                  let data = try? JSONSerialization.data(withJSONObject: self.report()) else { return }
            UIPasteboard.general.string = String(data: data, encoding: .utf8)
            self.alert = nil
            self.after(500) { $0.showFailure() }
        })
        dialog.addAction(UIAlertAction(title: "继续等待", style: .cancel) { [weak self] _ in
            guard let self, self.generation == id else { return }
            self.complete("wait")
        })
        alert = dialog
        host.present(dialog, animated: true)
    }

    @objc func markReady(_ call: CAPPluginCall) {
        DispatchQueue.main.async { self.complete("ready"); call.resolve() }
    }

    @objc func getReport(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(self.report()) }
    }

    @objc func clear(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.events.removeAll()
            UserDefaults.standard.set(Date(), forKey: self.diagnosticDate)
            UserDefaults.standard.removeObject(forKey: self.historyKey)
            call.resolve()
        }
    }
}
