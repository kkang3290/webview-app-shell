import Capacitor
import UIKit

@objc(ShellDialogsPlugin)
final class ShellDialogsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellDialogsPlugin"
    let jsName = "ShellDialogs"
    let pluginMethods: [CAPPluginMethod] = ["alert", "confirm", "choose"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    @objc func alert(_ call: CAPPluginCall) { show(call, "alert") }
    @objc func confirm(_ call: CAPPluginCall) { show(call, "confirm") }
    @objc func choose(_ call: CAPPluginCall) { show(call, "choose") }

    private func show(_ call: CAPPluginCall, _ kind: String) {
        let title = call.getString("title") ?? ""
        let message = call.getString("message") ?? ""
        let cancel = call.getString("cancel") ?? "取消"
        let choices: [String]
        if kind == "choose" {
            guard let rawChoices = call.getArray("choices"), (1...6).contains(rawChoices.count) else {
                return call.reject("对话框参数无效", "INVALID_ARGUMENT")
            }
            var parsed: [String] = []
            for item in rawChoices {
                guard let label = item as? String else {
                    return call.reject("对话框参数无效", "INVALID_ARGUMENT")
                }
                parsed.append(label)
            }
            choices = parsed
        } else {
            choices = [call.getString("ok") ?? "确定"]
        }
        func valid(_ text: String, _ max: Int) -> Bool {
            !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= max
        }
        guard valid(title, 100), message.utf16.count <= 1000, valid(cancel, 40),
              (1...6).contains(choices.count), choices.allSatisfy({ valid($0, 40) }) else {
            return call.reject("对话框参数无效", "INVALID_ARGUMENT")
        }
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, host.viewIfLoaded?.window != nil,
                  host.presentedViewController == nil else { return call.reject("暂时无法打开对话框", "BUSY") }
            let dialog = UIAlertController(title: title, message: message.isEmpty ? nil : message, preferredStyle: .alert)
            for (index, label) in choices.enumerated() {
                dialog.addAction(UIAlertAction(title: label, style: .default) { _ in
                    if kind == "choose" { call.resolve(["index": index]) }
                    else { call.resolve(["confirmed": true]) }
                })
            }
            if kind != "alert" {
                dialog.addAction(UIAlertAction(title: cancel, style: .cancel) { _ in
                    if kind == "choose" { call.resolve(["index": NSNull()]) }
                    else { call.resolve(["confirmed": false]) }
                })
            }
            host.present(dialog, animated: true)
        }
    }
}
