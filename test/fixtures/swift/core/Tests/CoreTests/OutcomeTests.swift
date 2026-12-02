import Foundation
import Testing
@testable import Core

private let outcomes = ProcessInfo.processInfo.environment["FIXTURE_OUTCOMES"] == "1"

struct Boom: Error {}

final class Runs: @unchecked Sendable {
  private let lock = NSLock()
  private var count = 0

  func next() -> Int {
    lock.lock()
    defer { lock.unlock() }
    count += 1
    return count
  }
}

private let runs = Runs()

@Suite(.enabled(if: outcomes)) struct Outcomes {
  @Test func failsCheck() {
    #expect(add(1, 1) == 3)
  }

  @Test func failsRequire() throws {
    try #require(add(1, 1) == 3)
  }

  @Test func throwsError() throws {
    throw Boom()
  }

  @Test func recordsIssue() {
    Issue.record("recorded by hand")
  }

  @Test func checkThenThrow() throws {
    #expect(add(1, 1) == 3)
    throw Boom()
  }

  @Test func knownIssueMissing() {
    withKnownIssue {
      _ = add(1, 1)
    }
  }

  @Test func knownOnlyPasses() {
    withKnownIssue {
      #expect(add(1, 1) == 3)
    }
  }

  #if compiler(>=6.2)
  @Test func warnsOnly() {
    Issue.record("only a note", severity: .warning)
  }
  #endif

  @Test func failsOnSecondRepeat() {
    if runs.next() == 2 {
      #expect(add(1, 1) == 3)
    }
  }

  @Test(arguments: [1, 2]) func allArgumentsPass(_ x: Int) {
    #expect(add(x, 0) == x)
  }

  @Test(arguments: [1, 2]) func oneArgumentFails(_ x: Int) {
    #expect(add(x, 0) == 1)
  }

  @Test(arguments: [Int]()) func noArguments(_ x: Int) {
    #expect(add(x, 0) == x)
  }

  #if compiler(>=6.3)
  @Test func cancelled() throws {
    try Test.cancel("stopped on purpose")
  }
  #endif

  @Test(.disabled("not yet")) func disabled() {
    #expect(add(1, 1) == 2)
  }
}

#if compiler(>=6.3)
@Suite(.enabled(if: ProcessInfo.processInfo.environment["FIXTURE_CANCEL"] == "1"))
struct CancelsArgument {
  @Test(arguments: [1, 2]) func cancelsSecond(_ x: Int) throws {
    if x == 2 { try Test.cancel("second argument stopped on purpose") }
    #expect(add(x, 0) == x)
  }
}
#endif

@Suite(.enabled(if: ProcessInfo.processInfo.environment["FIXTURE_TIME_LIMIT"] == "1"))
struct OverTime {
  @Test(.timeLimit(.minutes(1))) func sleepsPastLimit() async throws {
    try await Task.sleep(nanoseconds: 75_000_000_000)
  }
}
