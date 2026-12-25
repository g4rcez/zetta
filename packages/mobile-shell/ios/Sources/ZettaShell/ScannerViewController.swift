import AVFoundation
import UIKit

/// What the camera looks for. One at a time: a package often has a QR code beside its barcode.
enum ScanKind: String {
    case qr, product

    var types: [AVMetadataObject.ObjectType] {
        switch self {
        case .qr: return [.qr]
        // A UPC-A is read as the EAN-13 it is.
        case .product: return [.ean13, .ean8]
        }
    }
}

/// The camera screen that reads one code and closes. It returns the code's text, or nil when the person closes it.
final class ScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    enum Failure: Error { case unavailable }

    private let session = AVCaptureSession()
    private var done: ((Result<String?, Error>) -> Void)?
    private var preview: AVCaptureVideoPreviewLayer?

    static func present(from host: UIViewController, kind: ScanKind, done: @escaping (Result<String?, Error>) -> Void) {
        AVCaptureDevice.requestAccess(for: .video) { granted in
            DispatchQueue.main.async {
                guard granted, let device = AVCaptureDevice.default(for: .video),
                      let input = try? AVCaptureDeviceInput(device: device) else {
                    return done(.failure(Failure.unavailable))
                }
                let scanner = ScannerViewController()
                scanner.done = done
                guard scanner.session.canAddInput(input) else { return done(.failure(Failure.unavailable)) }
                scanner.session.addInput(input)
                let output = AVCaptureMetadataOutput()
                guard scanner.session.canAddOutput(output) else { return done(.failure(Failure.unavailable)) }
                scanner.session.addOutput(output)
                output.setMetadataObjectsDelegate(scanner, queue: .main)
                output.metadataObjectTypes = kind.types
                scanner.modalPresentationStyle = .fullScreen
                host.present(scanner, animated: true)
            }
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.addSublayer(layer)
        preview = layer

        var config = UIButton.Configuration.filled()
        config.title = LockCover.text("Close", "Fechar")
        config.buttonSize = .large
        let close = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in self?.finish(nil) })
        close.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(close)
        NSLayoutConstraint.activate([
            close.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            close.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24)
        ])
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard let code = objects.first as? AVMetadataMachineReadableCodeObject, let text = code.stringValue else { return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        finish(text)
    }

    private func finish(_ text: String?) {
        guard let done else { return }
        self.done = nil
        session.stopRunning()
        dismiss(animated: true) { done(.success(text)) }
    }
}
