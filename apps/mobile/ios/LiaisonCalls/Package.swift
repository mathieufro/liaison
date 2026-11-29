// swift-tools-version: 5.9
import PackageDescription

// SPIKE (branch spike/ios-calls, never landed): native calls on iOS.
// PushKit + CallKit + LiveKit Swift SDK, transcript chunks from the local
// audio track renderer. Findings only.
let package = Package(
    name: "LiaisonCalls",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [
        .library(name: "LiaisonCalls", targets: ["LiaisonCalls"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.5.2"),
        .package(url: "https://github.com/livekit/client-sdk-swift.git", exact: "2.20.1")
    ],
    targets: [
        .target(
            name: "LiaisonCalls",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm", condition: .when(platforms: [.iOS])),
                .product(name: "LiveKit", package: "client-sdk-swift")
            ]
        )
    ]
)
