import Capacitor
import CoreLocation

@objc(ShellLocationPlugin)
final class ShellLocationPlugin: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate {
    let identifier = "ShellLocationPlugin"
    let jsName = "ShellLocation"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getCurrentPosition", returnType: CAPPluginReturnPromise),
    ]
    private var active: CLLocationManager?
    private var pending: CAPPluginCall?
    private var timeout: DispatchWorkItem?
    private var timeoutMs = 15000
    private var started = false

    @objc func getCurrentPosition(_ call: CAPPluginCall) {
        let ms = call.getInt("timeoutMs") ?? 15000
        guard (1000...60000).contains(ms) else { return call.reject("定位时限无效", "INVALID_ARGUMENT") }
        DispatchQueue.main.async { [self] in
            guard self.pending == nil else { return call.reject("正在定位", "BUSY") }
            let manager = CLLocationManager()
            self.active = manager
            self.pending = call
            self.timeoutMs = ms
            self.started = false
            manager.desiredAccuracy = call.getBool("enableHighAccuracy") == true ?
                kCLLocationAccuracyBest : kCLLocationAccuracyHundredMeters
            manager.delegate = self
            if manager.authorizationStatus == .notDetermined { manager.requestWhenInUseAuthorization() }
            else { self.locationManagerDidChangeAuthorization(manager) }
        }
    }

    private func finish(_ manager: CLLocationManager) -> CAPPluginCall? {
        guard manager === active else { return nil }
        timeout?.cancel()
        timeout = nil
        manager.delegate = nil
        manager.stopUpdatingLocation()
        active = nil
        defer { pending = nil }
        return pending
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager === active else { return }
        switch manager.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse:
            if !started {
                started = true
                let task = DispatchWorkItem { [weak self] in
                    self?.finish(manager)?.reject("定位超时", "TIMEOUT")
                }
                self.timeout = task
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: task)
                manager.startUpdatingLocation()
            }
        case .notDetermined: break
        default: finish(manager)?.reject("未允许定位", "PERMISSION_DENIED")
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let point = locations.last(where: { $0.horizontalAccuracy >= 0 }) else {
            return
        }
        finish(manager)?.resolve(["latitude": point.coordinate.latitude, "longitude": point.coordinate.longitude,
                                 "accuracy": point.horizontalAccuracy, "timestamp": Int(point.timestamp.timeIntervalSince1970 * 1000)])
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .locationUnknown { return }
        let denied = (error as? CLError)?.code == .denied
        finish(manager)?.reject("无法获取位置", denied ? "PERMISSION_DENIED" : "UNAVAILABLE")
    }
}
