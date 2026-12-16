import Capacitor
import Security
import UIKit

@objc(ShellSecureStoragePlugin)
final class ShellSecureStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellSecureStoragePlugin"
    let jsName = "ShellSecureStorage"
    let pluginMethods: [CAPPluginMethod] = ["isAvailable", "get", "set", "remove"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let queue = DispatchQueue(label: "appshell.secure-storage")
    private let service = (Bundle.main.bundleIdentifier ?? "appshell") + ".secure.v1"

    @objc func isAvailable(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(["available": UIApplication.shared.isProtectedDataAvailable]) }
    }

    private func perform(_ action: String, _ call: CAPPluginCall) {
        guard let key = call.getString("key"),
              key.range(of: #"^[A-Za-z0-9_.:-]{1,256}\z"#, options: .regularExpression) != nil
        else { return call.reject("无效的键名", "INVALID_ARGUMENT") }
        queue.async {
            var query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: self.service,
                kSecAttrAccount as String: key,
                kSecAttrSynchronizable as String: false
            ]
            var status: OSStatus
            switch action {
            case "get":
                query[kSecReturnData as String] = true
                query[kSecMatchLimit as String] = kSecMatchLimitOne
                var result: CFTypeRef?
                status = SecItemCopyMatching(query as CFDictionary, &result)
                if status == errSecItemNotFound { return call.resolve(["value": NSNull()]) }
                if status == errSecSuccess {
                    guard let bytes = result as? Data, let value = String(data: bytes, encoding: .utf8)
                    else { return call.reject("读取失败", "STORAGE_ERROR") }
                    return call.resolve(["value": value])
                }
            case "set":
                guard let value = call.getString("value") else { return call.reject("需要文本", "INVALID_ARGUMENT") }
                guard value.utf8.count <= 4096 else { return call.reject("数据过大", "TOO_LARGE") }
                let attributes: [String: Any] = [
                    kSecValueData as String: Data(value.utf8),
                    kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
                ]
                status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
                if status == errSecItemNotFound {
                    query.merge(attributes) { _, incoming in incoming }
                    status = SecItemAdd(query as CFDictionary, nil)
                }
            default:
                status = SecItemDelete(query as CFDictionary)
                if status == errSecItemNotFound { return call.resolve() }
            }
            if status == errSecSuccess { call.resolve() }
            else if status == errSecInteractionNotAllowed { call.reject("安全存储暂不可用", "UNAVAILABLE") }
            else { call.reject("安全存储操作失败", "STORAGE_ERROR") }
        }
    }

    @objc func get(_ call: CAPPluginCall) { perform("get", call) }
    @objc func set(_ call: CAPPluginCall) { perform("set", call) }
    @objc func remove(_ call: CAPPluginCall) { perform("remove", call) }
}
