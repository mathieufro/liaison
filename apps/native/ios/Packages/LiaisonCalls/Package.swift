// swift-tools-version: 6.2
import PackageDescription

// THE iOS CALL ENGINE (spec C5, D11, D18, D28, D40): PushKit VoIP rings, the CallKit
// provider, the LiveKit Swift SDK room, the CallKit audio-session sequence and the
// transcript chunks from the local audio track renderer. No UI of its own and no
// networking of its own: the host app (apps/native/ios, Liaison.xcodeproj) gives it a
// `CallsAPI` (its core's client) and forwards the VoIP token it reports to
// POST /api/push/tokens. `URLSessionCallsAPI` is the reference implementation, used by
// the tests and the Example host app.
//
// LiaisonBroadcast is the screen-share broadcast upload extension's whole code (the
// app's BroadcastUpload target): LiveKit's ReplayKit sample handler, which hands the
// screen to the app's room through the App Group's socket.
//
// LiaisonCallsCore is Foundation and AVFoundation only (the VoIP payload, the ring
// state machine, the chunk writer and seqs, request builders), so its tests run on the
// Mac:   swift test --package-path apps/native/ios/Packages/LiaisonCalls
let package = Package(
    name: "LiaisonCalls",
    platforms: [.iOS(.v26), .macOS(.v15)],
    products: [
        .library(name: "LiaisonCalls", targets: ["LiaisonCalls"]),
        .library(name: "LiaisonCallsCore", targets: ["LiaisonCallsCore"]),
        .library(name: "LiaisonBroadcast", targets: ["LiaisonBroadcast"])
    ],
    dependencies: [
        .package(url: "https://github.com/livekit/client-sdk-swift.git", exact: "2.20.1")
    ],
    targets: [
        .target(name: "LiaisonCallsCore"),
        .target(
            name: "LiaisonCalls",
            dependencies: [
                "LiaisonCallsCore",
                .product(name: "LiveKit", package: "client-sdk-swift", condition: .when(platforms: [.iOS]))
            ]
        ),
        .target(
            name: "LiaisonBroadcast",
            dependencies: [
                .product(name: "LiveKit", package: "client-sdk-swift", condition: .when(platforms: [.iOS]))
            ]
        ),
        .testTarget(name: "LiaisonCallsCoreTests", dependencies: ["LiaisonCallsCore"]),
        .testTarget(name: "LiaisonCallsTests", dependencies: ["LiaisonCalls"])
    ]
)
