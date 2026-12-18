import Capacitor
import Foundation
import QuickLook

@objc(LocalFilesPlugin)
final class LocalFilesPlugin: CAPPlugin, CAPBridgedPlugin, QLPreviewControllerDataSource {
    let identifier = "LocalFilesPlugin"
    let jsName = "LocalFiles"
    let pluginMethods: [CAPPluginMethod] = ["save", "read", "list", "remove", "stat", "rename", "preview"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let queue = DispatchQueue(label: "appshell.local-files", qos: .utility)
    private let limit = 10 * 1024 * 1024

    private func directory() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                              appropriateFor: nil, create: true)
        let root = base.appendingPathComponent("appshell-files", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    private func valid(_ name: String) -> Bool {
        !name.hasSuffix(".") &&
            name.range(of: #"^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}\z"#, options: .regularExpression) != nil
    }

    private func access(_ call: CAPPluginCall, operation: @escaping (URL) throws -> Void) {
        guard let name = call.getString("name"), valid(name) else {
            return call.reject("Invalid file name", "INVALID_ARGUMENT")
        }
        queue.async {
            do { try operation(self.directory().appendingPathComponent(name)) }
            catch { call.reject("File operation failed", "FILE_ERROR") }
        }
    }

    private func itemType(_ url: URL) -> FileAttributeType? {
        (try? FileManager.default.attributesOfItem(atPath: url.path))?[.type] as? FileAttributeType
    }

    @objc func save(_ call: CAPPluginCall) {
        access(call) { file in
            guard let data = call.getString("data"), data.utf8.count <= 4 * ((self.limit + 2) / 3),
                  let bytes = Data(base64Encoded: data), bytes.count <= self.limit else {
                return call.reject("Invalid file data", "INVALID_ARGUMENT")
            }
            if let existing = self.itemType(file), existing != .typeRegular {
                return call.reject("Invalid file target", "FILE_ERROR")
            }
            try bytes.write(to: file, options: .atomic)
            call.resolve(["path": file.path])
        }
    }

    @objc func read(_ call: CAPPluginCall) {
        access(call) { file in
            let meta = try file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
            guard meta.isRegularFile == true, meta.isSymbolicLink != true, let size = meta.fileSize, size <= self.limit else {
                return call.reject("Invalid file", "FILE_ERROR")
            }
            let bytes = try Data(contentsOf: file)
            call.resolve(["data": bytes.base64EncodedString()])
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        queue.async {
            do {
                let dir = try self.directory()
                let urls = try FileManager.default.contentsOfDirectory(
                    at: dir,
                    includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey],
                    options: [.skipsHiddenFiles]
                )
                let names = urls.compactMap { url -> String? in
                    let name = url.lastPathComponent
                    guard !name.hasPrefix("."), self.valid(name),
                          let meta = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
                          meta.isRegularFile == true, meta.isSymbolicLink != true else { return nil }
                    return name
                }
                call.resolve(["names": names])
            } catch { call.reject("Unable to list files", "FILE_ERROR") }
        }
    }

    private var previewURL: NSURL?

    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { previewURL == nil ? 0 : 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        return previewURL!
    }

    @objc func preview(_ call: CAPPluginCall) {
        access(call) { file in
            guard let type = self.itemType(file) else { return call.reject("文件不存在", "NOT_FOUND") }
            guard type == .typeRegular else { return call.reject("无法预览此文件", "FILE_ERROR") }
            guard ["pdf", "txt", "jpg", "jpeg", "png", "gif", "webp"].contains(file.pathExtension.lowercased()) else {
                return call.reject("不支持的文件类型", "UNSUPPORTED")
            }
            DispatchQueue.main.async {
                guard let host = self.bridge?.viewController, host.viewIfLoaded?.window != nil,
                      host.presentedViewController == nil else { return call.reject("暂时无法打开预览", "BUSY") }
                guard QLPreviewController.canPreview(file as NSURL) else { return call.reject("无法预览此文件", "UNSUPPORTED") }
                let viewer = QLPreviewController()
                self.previewURL = file as NSURL
                viewer.dataSource = self
                host.present(viewer, animated: true) { call.resolve(["presented": true]) }
            }
        }
    }

    @objc func stat(_ call: CAPPluginCall) {
        access(call) { file in
            guard let type = self.itemType(file) else { return call.reject("文件不存在", "NOT_FOUND") }
            guard type == .typeRegular else { return call.reject("读取文件信息失败", "FILE_ERROR") }
            let meta = try file.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey, .isSymbolicLinkKey])
            guard meta.isRegularFile == true, meta.isSymbolicLink != true,
                  let size = meta.fileSize, let date = meta.contentModificationDate else {
                return call.reject("读取文件信息失败", "FILE_ERROR")
            }
            call.resolve(["name": file.lastPathComponent, "size": size, "modifiedAt": Int(date.timeIntervalSince1970 * 1000)])
        }
    }

    @objc func rename(_ call: CAPPluginCall) {
        guard let name = call.getString("to"), valid(name) else { return call.reject("无效的目标名称", "INVALID_ARGUMENT") }
        access(call) { file in
            let target = file.deletingLastPathComponent().appendingPathComponent(name)
            let manager = FileManager.default
            guard let srcType = self.itemType(file) else { return call.reject("文件不存在", "NOT_FOUND") }
            guard srcType == .typeRegular else { return call.reject("重命名失败", "FILE_ERROR") }
            if let dstType = self.itemType(target) {
                if dstType == .typeSymbolicLink { return call.reject("重命名失败", "FILE_ERROR") }
                return call.reject("目标文件已存在", "ALREADY_EXISTS")
            }
            try manager.moveItem(at: file, to: target)
            call.resolve(["path": target.path])
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        access(call) { file in
            if let type = self.itemType(file) {
                guard type == .typeRegular else { return call.reject("Unable to remove file", "FILE_ERROR") }
                try FileManager.default.removeItem(at: file)
            }
            call.resolve()
        }
    }
}
