import CoreLocation

/// 只申请「使用期间」定位。CLLocationManager 的结果走代理回调，所以这里持有一个管理器直到回调。
final class LocationPermission: NSObject, ShellPermission, CLLocationManagerDelegate {
    let name = "location"
    private let manager = CLLocationManager()
    private var pending: [(String) -> Void] = []

    override init() {
        super.init()
        self.manager.delegate = self
    }

    private static func state(_ status: CLAuthorizationStatus) -> String {
        switch status {
        case .authorizedAlways, .authorizedWhenInUse: "granted"
        case .denied: "denied"
        case .restricted: "unsupported"
        case .notDetermined: "prompt"
        @unknown default: "prompt"
        }
    }

    func check(_ done: @escaping (String) -> Void) {
        done(Self.state(self.manager.authorizationStatus))
    }

    func request(_ done: @escaping (String) -> Void) {
        let start = {
            let status = self.manager.authorizationStatus
            if status != .notDetermined {
                done(Self.state(status))
                return
            }
            let shouldRequest = self.pending.isEmpty
            self.pending.append(done)
            if shouldRequest {
                self.manager.requestWhenInUseAuthorization()
            }
        }
        if Thread.isMainThread { start() } else { DispatchQueue.main.async(execute: start) }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        guard status != .notDetermined else { return }
        let finish = {
            guard !self.pending.isEmpty else { return }
            let callbacks = self.pending
            self.pending.removeAll()
            let resolved = Self.state(status)
            callbacks.forEach { $0(resolved) }
        }
        if Thread.isMainThread { finish() } else { DispatchQueue.main.async(execute: finish) }
    }
}
