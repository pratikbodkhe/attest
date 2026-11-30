import Foundation
import Testing

private let environment = ProcessInfo.processInfo.environment

@Suite(.enabled(if: environment["FIXTURE_CRASH"] == "1")) struct Crash {
  @Test func crashes() {
    fatalError("the test crashed")
  }
}

@Suite(.enabled(if: environment["FIXTURE_TOUCH"] != nil)) struct Touch {
  @Test func putsSourceBack() throws {
    let url = URL(fileURLWithPath: environment["FIXTURE_TOUCH"] ?? "")
    let bytes = try Data(contentsOf: url)
    try bytes.write(to: url)
    #expect(bytes.count > 0)
  }
}
