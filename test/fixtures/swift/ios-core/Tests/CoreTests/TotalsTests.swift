import Testing
@testable import Core

struct Totals {
  @Test("adds two prices") func adds() {
    #expect(add(2, 3) == 5)
  }
}
