import Capacitor
import UIKit

@objc(ShellPagesPlugin)
final class ShellPagesPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellPagesPlugin"
    let jsName = "ShellPages"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)]

    @objc func open(_ call: CAPPluginCall) {
        let cancel = call.getString("cancel") ?? "返回"
        guard let title = call.getString("title"), !title.isEmpty, title.utf16.count <= 100, cancel.utf16.count <= 40,
              let rows = call.getArray("rows", JSObject.self), (1...100).contains(rows.count),
              rows.allSatisfy({ row in
                  guard let text = row["title"] as? String, !text.isEmpty, text.utf16.count <= 100 else { return false }
                  return (row["detail"] as? String ?? "").utf16.count <= 500
              }) else { return call.reject("页面参数无效", "INVALID_ARGUMENT") }
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, host.viewIfLoaded?.window != nil,
                  host.presentedViewController == nil else { return call.reject("页面暂不可用", "BUSY") }
            let page = DetailsController(style: .insetGrouped)
            page.title = title
            page.rows = rows
            page.navigationItem.leftBarButtonItem = UIBarButtonItem(title: cancel, style: .plain, target: page,
                                                                     action: #selector(DetailsController.back))
            page.finish = { index in call.resolve(["index": index as Any? ?? NSNull()]) }
            let navigation = UINavigationController(rootViewController: page)
            navigation.modalPresentationStyle = .fullScreen
            host.present(navigation, animated: true)
        }
    }
}

private final class DetailsController: UITableViewController {
    var rows: [JSObject] = []
    var finish: ((Int?) -> Void)?

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows.count }
    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let row = rows[indexPath.row]
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        cell.textLabel?.text = row["title"] as? String
        cell.detailTextLabel?.text = row["detail"] as? String
        cell.detailTextLabel?.numberOfLines = 0
        cell.accessoryType = .disclosureIndicator
        return cell
    }
    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) { close(indexPath.row) }
    @objc func back() { close(nil) }
    private func close(_ index: Int?) {
        guard let callback = finish else { return }
        finish = nil
        dismiss(animated: true) { callback(index) }
    }
}
