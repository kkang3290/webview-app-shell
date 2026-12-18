import Capacitor

@objc(EchoPlugin)
final class EchoPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "EchoPlugin"
    let jsName = "Echo"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "echo", returnType: CAPPluginReturnPromise)]

    @objc func echo(_ call: CAPPluginCall) {
        call.resolve(["text": call.getString("text") ?? ""])
    }
}
