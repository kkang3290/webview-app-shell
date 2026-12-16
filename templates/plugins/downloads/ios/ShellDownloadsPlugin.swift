import Capacitor

@objc(ShellDownloadsPlugin)
final class ShellDownloadsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellDownloadsPlugin"
    let jsName = "ShellDownloads"
    let pluginMethods: [CAPPluginMethod] = ["enqueue", "get", "list", "pause", "resume", "cancel", "remove"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    static func reconnect() { DownloadQueue.shared.reconnect() }
    static func handleEvents(_ id: String, _ completion: @escaping () -> Void) -> Bool {
        DownloadQueue.shared.handleEvents(id, completion)
    }

    @objc func enqueue(_ call: CAPPluginCall) { DownloadQueue.shared.perform("enqueue", call) }
    @objc func get(_ call: CAPPluginCall) { DownloadQueue.shared.perform("get", call) }
    @objc func list(_ call: CAPPluginCall) { DownloadQueue.shared.perform("list", call) }
    @objc func pause(_ call: CAPPluginCall) { DownloadQueue.shared.perform("pause", call) }
    @objc func resume(_ call: CAPPluginCall) { DownloadQueue.shared.perform("resume", call) }
    @objc func cancel(_ call: CAPPluginCall) { DownloadQueue.shared.perform("cancel", call) }
    @objc func remove(_ call: CAPPluginCall) { DownloadQueue.shared.perform("remove", call) }
}
