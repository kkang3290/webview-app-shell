import Capacitor
import UIKit
import UniformTypeIdentifiers

@objc(ShellSharePlugin)
final class ShellSharePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellSharePlugin"
    let jsName = "ShellShare"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)]

    @objc func open(_ call: CAPPluginCall) {
        var items: [Any] = []
        if let text = call.getString("text"), !text.isEmpty { items.append(text) }
        if let raw = call.getString("url") {
            guard let url = URL(string: raw), let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme),
                  url.host != nil else { return call.reject("无效的分享链接", "INVALID_ARGUMENT") }
            items.append(url)
        }
        var temporary: URL?
        if let encoded = call.getString("data") {
            guard let mime = call.getString("mimeType"), let type = UTType(mimeType: mime),
                  type.conforms(to: .image), let ext = type.preferredFilenameExtension,
                  encoded.utf8.count <= 13981016, let bytes = Data(base64Encoded: encoded),
                  !bytes.isEmpty, bytes.count <= 10485760 else { return call.reject("图片无效或超过 10 MiB", "INVALID_ARGUMENT") }
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
            do { try bytes.write(to: file, options: .atomic) }
            catch { return call.reject("生成分享图片失败", "WRITE_FAILED") }
            temporary = file
            items.append(file)
        }
        guard !items.isEmpty else { return call.reject("缺少分享内容", "INVALID_ARGUMENT") }
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, host.viewIfLoaded?.window != nil, host.presentedViewController == nil else {
                if let temporary { try? FileManager.default.removeItem(at: temporary) }
                return call.reject("暂时无法分享", "BUSY")
            }
            let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
            sheet.title = call.getString("title")
            if let popover = sheet.popoverPresentationController {
                popover.sourceView = host.view
                popover.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.midY, width: 1, height: 1)
                popover.permittedArrowDirections = []
            }
            sheet.completionWithItemsHandler = { _, _, _, _ in
                if let temporary { try? FileManager.default.removeItem(at: temporary) }
            }
            host.present(sheet, animated: true) { call.resolve(["presented": true]) }
        }
    }
}
