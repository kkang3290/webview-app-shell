import Capacitor
import UIKit

@objc(ShellClipboardPlugin)
final class ShellClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellClipboardPlugin"
    let jsName = "ShellClipboard"
    let pluginMethods: [CAPPluginMethod] = ["readText", "writeText"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    @objc func readText(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["text": UIPasteboard.general.string ?? ""])
        }
    }

    @objc func writeText(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else { return call.reject("需要文本", "INVALID_ARGUMENT") }
        DispatchQueue.main.async {
            UIPasteboard.general.string = text
            call.resolve()
        }
    }
}
