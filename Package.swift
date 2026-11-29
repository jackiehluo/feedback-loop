// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "FeedbackLoop",
  platforms: [.iOS(.v18)],
  products: [.library(name: "FeedbackLoop", targets: ["FeedbackLoop"])],
  targets: [
    .target(name: "FeedbackLoop", path: "Sources/FeedbackLoop"),
    .testTarget(name: "FeedbackLoopTests", dependencies: ["FeedbackLoop"], path: "Tests/FeedbackLoopTests"),
  ]
)
