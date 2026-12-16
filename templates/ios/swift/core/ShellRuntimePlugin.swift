import Capacitor
import Network
import UIKit
import WebKit

@objc(ShellRuntimePlugin)
final class ShellRuntimePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellRuntimePlugin"
    let jsName = "ShellRuntime"
    let pluginMethods: [CAPPluginMethod] = ["getInfo", "getDevice", "getNetwork", "storage", "takeLaunches", "navigation", "openUpdate"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let monitor = NWPathMonitor()
    private let storageKey = "appshell.runtime.kv"

    override func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(pause), name: UIApplication.willResignActiveNotification, object: nil)
        DispatchQueue.main.async { [weak self] in
            AppShellLinks.shared.launchSignal = { [weak self] in self?.notifyListeners("launch", data: [:]) }
        }
        monitor.pathUpdateHandler = { [weak self] path in
            self?.notifyListeners("network", data: Self.status(path))
        }
        monitor.start(queue: .main)
    }

    deinit {
        monitor.cancel()
        NotificationCenter.default.removeObserver(self)
    }

    @objc private func resume() { notifyListeners("state", data: ["active": true]) }
    @objc private func pause() { notifyListeners("state", data: ["active": false]) }

    @objc func takeLaunches(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(["launches": AppShellLinks.shared.takeLaunches()]) }
    }

    @objc func getInfo(_ call: CAPPluginCall) {
        guard let info = try? JSONSerialization.jsonObject(with: Data(AppShellConfig.runtimeInfo.utf8)) as? [String: Any] else {
            return call.reject("Invalid runtime configuration", "INVALID_CONFIG")
        }
        call.resolve(info)
    }

    @objc func openUpdate(_ call: CAPPluginCall) {
        guard let info = try? JSONSerialization.jsonObject(with: Data(AppShellConfig.runtimeInfo.utf8)) as? [String: Any],
              let settings = info["appUpdate"] as? [String: String], let address = settings["storeUrl"],
              let url = URL(string: address) else { return call.reject("未配置应用升级", "UNSUPPORTED") }
        DispatchQueue.main.async {
            UIApplication.shared.open(url) { success in
                if success { call.resolve(["opened": true]) }
                else { call.reject("无法打开升级入口", "UNAVAILABLE") }
            }
        }
    }

    @objc func navigation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let view = self.webView else { return call.reject("页面不可用", "UNAVAILABLE") }
            let change: (() -> Void)?
            switch call.getString("action") {
            case "state":
                return call.resolve(["canGoBack": view.canGoBack, "canGoForward": view.canGoForward])
            case "back": change = view.canGoBack ? { view.goBack() } : nil
            case "forward": change = view.canGoForward ? { view.goForward() } : nil
            case "reload": change = { view.reload() }
            default: return call.reject("未知导航操作", "INVALID_ARGUMENT")
            }
            call.resolve(["performed": change != nil])
            if let change { DispatchQueue.main.async(execute: change) }
        }
    }

    @objc func getDevice(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let device = UIDevice.current
            call.resolve(["os": "ios", "osVersion": device.systemVersion, "model": device.model])
        }
    }

    private static func status(_ path: NWPath) -> [String: Any] {
        let connected = path.status == .satisfied
        let type = !connected ? "none" : path.usesInterfaceType(.wifi) ? "wifi" :
            path.usesInterfaceType(.cellular) ? "cellular" : path.usesInterfaceType(.wiredEthernet) ? "ethernet" : "unknown"
        return ["connected": connected, "type": type]
    }

    @objc func getNetwork(_ call: CAPPluginCall) { call.resolve(Self.status(monitor.currentPath)) }

    @objc func storage(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let defaults = UserDefaults.standard
            var values = defaults.dictionary(forKey: self.storageKey) as? [String: String] ?? [:]
            let action = call.getString("action")
            if action == "keys" { return call.resolve(["keys": Array(values.keys)]) }
            if action == "clear" {
                defaults.removeObject(forKey: self.storageKey)
                return call.resolve()
            }
            guard let key = call.getString("key"), !key.isEmpty, key.utf16.count <= 256 else {
                return call.reject("Invalid key", "INVALID_ARGUMENT")
            }
            switch action {
            case "get": return call.resolve(["value": values[key] as Any? ?? NSNull()])
            case "remove": values.removeValue(forKey: key)
            case "set":
                guard let value = call.getString("value") else { return call.reject("Missing value", "INVALID_ARGUMENT") }
                values[key] = value
            default: return call.reject("Invalid action", "INVALID_ARGUMENT")
            }
            defaults.set(values, forKey: self.storageKey)
            call.resolve()
        }
    }
}
