// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "Broken",
  dependencies: [.package(path: "../NoSuchPackage")],
  targets: [
    .target(name: "Broken"),
    .testTarget(name: "BrokenTests", dependencies: ["Broken"]),
  ]
)
