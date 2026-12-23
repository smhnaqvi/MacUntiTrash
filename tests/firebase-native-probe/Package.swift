// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "SpaceGlanceFirebaseNativeProbe",
    platforms: [.macOS(.v12)],
    products: [
        .library(name: "session_probe", type: .dynamic, targets: ["SessionProbe"]),
    ],
    dependencies: [
        .package(url: "https://github.com/firebase/firebase-ios-sdk.git", exact: "13.3.0"),
        .package(url: "https://github.com/google/GoogleSignIn-iOS.git", exact: "10.1.0"),
    ],
    targets: [
        .target(
            name: "SessionProbe",
            dependencies: [
                .product(name: "FirebaseAuth", package: "firebase-ios-sdk"),
                .product(name: "FirebaseFirestore", package: "firebase-ios-sdk"),
                .product(name: "FirebaseRemoteConfig", package: "firebase-ios-sdk"),
                .product(name: "GoogleSignIn", package: "GoogleSignIn-iOS"),
            ],
            path: ".",
            exclude: ["README.md", "probe.rs", "run.sh", "run-sdk.sh"],
            sources: ["Session.swift", "SDKLink.swift"],
            linkerSettings: [.unsafeFlags(["-Xlinker", "-ObjC"])]
        ),
    ]
)
