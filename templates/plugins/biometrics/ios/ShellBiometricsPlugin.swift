import Capacitor
import LocalAuthentication

@objc(ShellBiometricsPlugin)
final class ShellBiometricsPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellBiometricsPlugin"
    let jsName = "ShellBiometrics"
    let pluginMethods: [CAPPluginMethod] = ["isAvailable", "authenticate"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private var current: LAContext?

    @objc func isAvailable(_ call: CAPPluginCall) {
        let available = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        call.resolve(["available": available])
    }

    @objc func authenticate(_ call: CAPPluginCall) {
        guard let reason = call.getString("reason"), !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              reason.utf16.count <= 128 else { return call.reject("请提供验证原因", "INVALID_ARGUMENT") }
        DispatchQueue.main.async {
            guard self.current == nil else { return call.reject("已有验证进行中", "BUSY") }
            let context = LAContext()
            context.localizedFallbackTitle = ""
            guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
            else { return call.reject("生物识别不可用", "UNAVAILABLE") }
            self.current = context
            context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { success, error in
                DispatchQueue.main.async {
                    self.current = nil
                    if success { return call.resolve(["verified": true]) }
                    switch (error as? LAError)?.code {
                    case .userCancel, .appCancel, .systemCancel, .userFallback:
                        call.reject("已取消验证", "CANCELLED")
                    case .biometryLockout, .biometryNotAvailable, .biometryNotEnrolled:
                        call.reject("生物识别不可用", "UNAVAILABLE")
                    default: call.reject("验证未通过", "AUTH_FAILED")
                    }
                }
            }
        }
    }
}
