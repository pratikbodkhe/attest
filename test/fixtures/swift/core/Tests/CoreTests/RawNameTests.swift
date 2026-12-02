import Testing
@testable import Core

#if compiler(>=6.2)
struct RawNames {
  @Test func `adds with tax`() {
    #expect(add(10, 1) == 11)
  }
}
#endif
