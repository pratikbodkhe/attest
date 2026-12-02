import Testing
@testable import Core

struct Totals {
  @Test("adds two prices") func adds() {
    #expect(add(2, 3) == 5)
  }

  @Test(arguments: [1, 2]) func adds(_ x: Int) {
    #expect(add(x, 0) == x)
  }

  @Test(arguments: ["1"]) func adds(_ x: String) throws {
    #expect(try parse(x) == 1)
  }

  @Test func checksNothing() {
    #expect(true)
  }

  @Test func usesFixture() {
    #expect(Fixtures.ok)
  }

  @Test func knownOnly() {
    withKnownIssue {
      #expect(add(1, 1) == 3)
    }
  }

  @Test(.disabled("later")) func later() {
    #expect(add(1, 1) == 2)
  }

  struct Rounding {
    @Test func keepsWholeNumbers() {
      #expect(add(1, 1) == 2)
    }
  }
}

@Test func doubles() {
  #expect(double(2) == 4)
}

struct Parsing {
  @Test func parses() throws {
    let value = try parse("7")
    #if compiler(>=6.2)
    Attachment.record("7", named: "parsed.txt")
    #endif
    #expect(value == 7)
  }
}

@Suite("Café") struct Labels {
  @Test("totals > labels") func labels() {
    #expect(label(3) == "total 3")
  }
}
