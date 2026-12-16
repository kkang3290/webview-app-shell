import AVFoundation
import Capacitor
import UIKit

@objc(ShellCameraPlugin)
final class ShellCameraPlugin: CAPPlugin, CAPBridgedPlugin, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
    let identifier = "ShellCameraPlugin"
    let jsName = "ShellCamera"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "takePhoto", returnType: CAPPluginReturnPromise)]
    private var pending: CAPPluginCall?

    @objc func takePhoto(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard self.pending == nil else { return call.reject("正在拍照", "BUSY") }
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
                return call.reject("设备没有可用相机", "UNAVAILABLE")
            }
            self.pending = call
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    guard granted else {
                        self.pending = nil
                        return call.reject("未允许使用相机", "PERMISSION_DENIED")
                    }
                    guard let host = self.bridge?.viewController, host.viewIfLoaded?.window != nil,
                          host.presentedViewController == nil else {
                        self.pending = nil
                        return call.reject("暂时无法打开相机", "BUSY")
                    }
                    let picker = UIImagePickerController()
                    picker.sourceType = .camera
                    picker.cameraCaptureMode = .photo
                    picker.delegate = self
                    picker.modalPresentationStyle = .fullScreen
                    host.present(picker, animated: true)
                }
            }
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        pending?.reject("已取消拍照", "CANCELLED")
        pending = nil
    }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        guard let call = pending else { return }
        pending = nil
        guard let image = info[.originalImage] as? UIImage else { return call.reject("未取得照片", "INVALID_RESULT") }
        DispatchQueue.global(qos: .userInitiated).async {
            guard let bytes = image.jpegData(compressionQuality: 0.85) else { return call.reject("无法编码照片", "INVALID_RESULT") }
            guard bytes.count <= 10 * 1024 * 1024 else { return call.reject("照片超过 10 MiB", "TOO_LARGE") }
            call.resolve(["mimeType": "image/jpeg", "data": bytes.base64EncodedString()])
        }
    }
}
