# What the owner asked for (from the session that built attest init)

After attest init, the owner asked for the next adapter:

> after this is done, lets do an adapter for XCTest

On learning that jeera's tests are mostly Swift Testing (76 files, about 1,360 #expect and #require) and only 20 XCTest files:

> Adapter should cover swift testing first to be used with Jeera.

On how a Swift test proves it checks something, after hearing that Swift Testing never reports a passing #expect, so attest can either count checks by swapping Xcode's built-in Swift Testing for a source copy, or prove each named test by breaking the code and watching that test fail:

> I am not sure

The owner left the choice to the agent and Fable. Both chose proving by breaking the code, because jeera's tests stay unchanged, it carries over to Xcode later, and it catches a test whose only check is #expect(true).
