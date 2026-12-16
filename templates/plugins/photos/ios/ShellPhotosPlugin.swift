import Capacitor
import PhotosUI
import UniformTypeIdentifiers

@objc(ShellPhotosPlugin)
final class ShellPhotosPlugin: CAPPlugin, CAPBridgedPlugin, PHPickerViewControllerDelegate {
    let identifier = "ShellPhotosPlugin"
    let jsName = "ShellPhotos"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "pick", returnType: CAPPluginReturnPromise)]
    private var pending: CAPPluginCall?

    @objc func pick(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, host.viewIfLoaded?.window != nil,
                  host.presentedViewController == nil, self.pending == nil else { return call.reject("已有选择器打开", "BUSY") }
            var settings = PHPickerConfiguration()
            settings.filter = .images
            settings.selectionLimit = 1
            let picker = PHPickerViewController(configuration: settings)
            picker.delegate = self
            self.pending = call
            host.present(picker, animated: true)
        }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let call = pending else { return }
        pending = nil
        guard let provider = results.first?.itemProvider else { return call.reject("已取消选图", "CANCELLED") }
        let allowed = ["image/jpeg", "image/png", "image/gif", "image/webp", "image/heic", "image/heif", "image/avif"]
        guard let type = provider.registeredTypeIdentifiers.compactMap({ UTType($0) }).first(where: {
            allowed.contains($0.preferredMIMEType ?? "")
        }), let mime = type.preferredMIMEType else { return call.reject("不支持的图片类型", "UNSUPPORTED") }
        provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
            guard let url, let file = try? FileHandle(forReadingFrom: url) else { return call.reject("无法读取图片", "READ_FAILED") }
            defer { try? file.close() }
            let limit = 10 * 1024 * 1024
            guard let bytes = try? file.read(upToCount: limit + 1), !bytes.isEmpty else {
                return call.reject("无法读取图片", "READ_FAILED")
            }
            guard bytes.count <= limit else { return call.reject("图片超过 10 MiB", "TOO_LARGE") }
            call.resolve(["mimeType": mime, "data": bytes.base64EncodedString()])
        }
    }
}
