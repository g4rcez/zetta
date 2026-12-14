// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ZettaMobileShell",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "ZettaMobileShell",
            targets: ["ZettaShell"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../../apps/mobile/ios/App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .target(
            name: "ZettaShell",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios")
            ],
            path: "ios/Sources/ZettaShell")
    ]
)
