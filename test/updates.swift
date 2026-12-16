// APPSHELL_TEST_SWIFT=1 npm run check
import Foundation

@main enum UpdateTests {
    static func main() throws {
        if CommandLine.arguments.count == 3 {
            let archive = URL(fileURLWithPath: CommandLine.arguments[1])
            let destination = URL(fileURLWithPath: CommandLine.arguments[2]).appendingPathComponent("ios-unpacked")
            try FileManager.default.createDirectory(at: destination, withIntermediateDirectories: true)
            try ShellZip.extract(archive, to: destination)
        }
        var state = BundleState(baked: "1.0.0")
        for n in 1...5 {
            state.pending = "1.0.\(n)"
            state.prepare(automatic: true) { _ in true }
            state.confirm()
        }
        precondition(state.history == ["1.0.4", "1.0.3", "1.0.2"])
        precondition(!state.rollback("1.0.4") { _ in false })
        precondition(state.current == "1.0.5")
        precondition(state.rollback("1.0.3") { _ in true })
        precondition(!state.accepts("1.0.4") && !state.accepts("1.0.5"))
        state.pending = "1.0.6"
        state.prepare(automatic: true) { _ in true }
        precondition(state.current == "1.0.6" && !state.confirmed)
        state.prepare(automatic: true) { _ in true }
        precondition(state.current == "1.0.3" && state.confirmed)
        precondition(state.blocked.contains("1.0.6"))
        state.prepare(automatic: false) { _ in false }
        precondition(state.current == "1.0.0")
        let rules = ["minShellVersion": "1.0.9", "maxShellVersion": "1.0.10", "bridgeVersion": 1] as [String: Any]
        let latest: [String: Any] = ["compatibility": rules, "rollout": 25]
        precondition(BundleState.policy(latest, shell: "1.0.10", bucket: 24) == nil)
        precondition(BundleState.policy(latest, shell: "1.0.10", bucket: 25) == "deferred")
        precondition(BundleState.policy(latest, shell: "1.0.11", bucket: 24) == "incompatible")
        precondition(BundleState.policy(["rollout": true], shell: "1.0.10", bucket: 0) != nil)
        precondition(BundleState.policy(["rollout": 101], shell: "1.0.10", bucket: 0) != nil)
        precondition(BundleState.policy([:], shell: "1.0.10", bucket: 99) == nil)
        print("Swift update lifecycle and rules passed")
    }
}
