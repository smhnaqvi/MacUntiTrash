// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "SpaceGlanceAuth",
    platforms: [.macOS(.v12)],
    products: [.library(name: "SpaceGlanceAuth", type: .dynamic, targets: ["SpaceGlanceAuth"])],
    dependencies: [
        .package(url: "https://github.com/firebase/firebase-ios-sdk.git", exact: "13.3.0"),
        .package(url: "https://github.com/google/GoogleSignIn-iOS.git", exact: "10.1.0"),
    ],
    targets: [
        .target(
            name: "SpaceGlanceAuth",
            dependencies: [
                .product(name: "FirebaseAuth", package: "firebase-ios-sdk"),
                .product(name: "FirebaseCore", package: "firebase-ios-sdk"),
                .product(name: "FirebaseFirestore", package: "firebase-ios-sdk"),
                .product(name: "FirebaseMessaging", package: "firebase-ios-sdk"),
                .product(name: "FirebaseRemoteConfig", package: "firebase-ios-sdk"),
                .product(name: "GoogleSignIn", package: "GoogleSignIn-iOS"),
            ],
            swiftSettings: [.swiftLanguageMode(.v5)],
            linkerSettings: [.unsafeFlags(["-Xlinker", "-ObjC"])]
        ),
    ]
)
