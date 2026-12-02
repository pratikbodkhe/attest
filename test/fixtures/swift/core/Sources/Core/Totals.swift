public func add(_ a: Int, _ b: Int) -> Int {
  a + b
}

public func double(_ a: Int) -> Int {
  a * 2
}

public func label(_ a: Int) -> String {
  "total \(a)"
}

public struct ParseError: Error {}

public func parse(_ text: String) throws -> Int {
  guard let value = Int(text) else { throw ParseError() }
  return value
}
