import Capacitor
import SafariServices

@objc(ShellBrowserPlugin)
final class ShellBrowserPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellBrowserPlugin"
    let jsName = "ShellBrowser"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)]

    @objc func open(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme),
              url.user == nil, url.password == nil, let host = url.host, !host.isEmpty
        else { return call.reject("无效的网页地址", "INVALID_ARGUMENT") }
        DispatchQueue.main.async {
            guard let controller = self.bridge?.viewController, controller.viewIfLoaded?.window != nil,
                  controller.presentedViewController == nil else { return call.reject("暂时无法打开网页", "BUSY") }
            controller.present(SFSafariViewController(url: url), animated: true) {
                call.resolve(["presented": true])
            }
        }
    }
}
