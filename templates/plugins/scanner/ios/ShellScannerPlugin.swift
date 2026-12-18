import AVFoundation
import Capacitor
import UIKit

@objc(ShellScannerPlugin)
final class ShellScannerPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "ShellScannerPlugin"
    let jsName = "ShellScanner"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise)]
    private var busy = false

    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard !self.busy else { return call.reject("扫码进行中", "BUSY") }
            guard let camera = AVCaptureDevice.default(for: .video) else { return call.reject("相机不可用", "UNAVAILABLE") }
            self.busy = true
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    guard granted else {
                        self.busy = false
                        return call.reject("未允许使用相机", "PERMISSION_DENIED")
                    }
                    guard let host = self.bridge?.viewController, host.presentedViewController == nil,
                          host.viewIfLoaded?.window != nil else {
                        self.busy = false
                        return call.reject("暂时无法打开扫码界面", "BUSY")
                    }
                    let reader = ShellCodeReader()
                    reader.modalPresentationStyle = .fullScreen
                    reader.finished = { text, format, code in
                        self.busy = false
                        if let text, let format { call.resolve(["text": text, "format": format]) }
                        else { call.reject(code == "CANCELLED" ? "已取消扫码" : "扫码不可用", code) }
                    }
                    host.present(reader, animated: true) { reader.start(camera) }
                }
            }
        }
    }
}

private final class ShellCodeReader: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var finished: ((String?, String?, String) -> Void)?
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "appshell.scan")
    private let stateLock = NSLock()
    private var stopped = false
    private lazy var preview = AVCaptureVideoPreviewLayer(session: session)
    private let formats: [AVMetadataObject.ObjectType: String] = [
        .qr: "QR_CODE", .code128: "CODE_128", .code39: "CODE_39", .ean8: "EAN_8", .ean13: "EAN_13",
        .upce: "UPC_E", .aztec: "AZTEC", .dataMatrix: "DATA_MATRIX", .pdf417: "PDF_417",
    ]

    private func markStopped() {
        stateLock.lock()
        stopped = true
        stateLock.unlock()
    }

    private func isStopped() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return stopped
    }

    deinit {
        markStopped()
        NotificationCenter.default.removeObserver(self)
        let session = self.session
        queue.async { if session.isRunning { session.stopRunning() } }
        if let callback = finished {
            finished = nil
            DispatchQueue.main.async { callback(nil, nil, "CANCELLED") }
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || presentingViewController == nil {
            cleanupAndDeliver(code: "CANCELLED")
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        preview.videoGravity = .resizeAspectFill
        view.layer.addSublayer(preview)
        let close = UIButton(type: .system)
        close.configuration = .filled()
        close.setTitle("取消扫码", for: .normal)
        close.addTarget(self, action: #selector(cancel), for: .touchUpInside)
        close.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(close)
        NSLayoutConstraint.activate([
            close.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            close.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            close.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview.frame = view.bounds
        guard let connection = preview.connection, let scene = view.window?.windowScene else { return }
        if #available(iOS 17, *) {
            let angle: CGFloat
            switch scene.interfaceOrientation {
            case .portraitUpsideDown: angle = 270
            case .landscapeLeft: angle = 180
            case .landscapeRight: angle = 0
            default: angle = 90
            }
            if connection.isVideoRotationAngleSupported(angle) { connection.videoRotationAngle = angle }
        } else if let orientation = AVCaptureVideoOrientation(rawValue: scene.interfaceOrientation.rawValue),
                  connection.isVideoOrientationSupported {
            connection.videoOrientation = orientation
        }
    }

    func start(_ camera: AVCaptureDevice) {
        guard !isStopped() else { return }
        NotificationCenter.default.addObserver(self, selector: #selector(failed), name: .AVCaptureSessionRuntimeError, object: session)
        queue.async {
            guard !self.isStopped() else { return }
            let output = AVCaptureMetadataOutput()
            guard let input = try? AVCaptureDeviceInput(device: camera), self.session.canAddInput(input)
            else { return self.failOnMain() }
            self.session.addInput(input)
            guard self.session.canAddOutput(output) else { return self.failOnMain() }
            self.session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main)
            let supported = output.availableMetadataObjectTypes.filter { self.formats[$0] != nil }
            guard !supported.isEmpty else { return self.failOnMain() }
            output.metadataObjectTypes = supported
            guard !self.isStopped() else { return }
            self.session.startRunning()
            DispatchQueue.main.async { self.view.setNeedsLayout() }
        }
    }

    private func failOnMain() { DispatchQueue.main.async { self.finish(code: "UNAVAILABLE") } }
    @objc private func failed() { failOnMain() }
    @objc private func cancel() { finish(code: "CANCELLED") }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        for case let object as AVMetadataMachineReadableCodeObject in objects {
            if let text = object.stringValue, let format = formats[object.type] {
                finish(text, format)
                return
            }
        }
    }

    private func cleanupAndDeliver(_ value: String? = nil, _ format: String? = nil, code: String = "") {
        guard let callback = finished else { return }
        finished = nil
        markStopped()
        NotificationCenter.default.removeObserver(self)
        let session = self.session
        queue.async { if session.isRunning { session.stopRunning() } }
        callback(value, format, code)
    }

    private func finish(_ value: String? = nil, _ format: String? = nil, code: String = "") {
        guard let callback = finished else { return }
        finished = nil
        markStopped()
        NotificationCenter.default.removeObserver(self)
        let session = self.session
        queue.async { if session.isRunning { session.stopRunning() } }
        if presentingViewController != nil {
            dismiss(animated: true) { callback(value, format, code) }
        } else {
            callback(value, format, code)
        }
    }
}
