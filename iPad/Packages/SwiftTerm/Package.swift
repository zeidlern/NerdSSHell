// swift-tools-version: 6.2
import PackageDescription

// iPad-only subset. Tools/swiftterm.py verifies the upstream and prepared trees.
let package = Package(
    name: "SwiftTerm",
    platforms: [.iOS(.v18)],
    products: [.library(name: "SwiftTerm", targets: ["SwiftTerm"])],
    targets: [.target(name: "SwiftTerm", path: "Sources")],
    swiftLanguageModes: [.v6]
)
