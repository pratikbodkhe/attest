# A dropped sentence must not pass

The owner wrote this on 2026-12-30, after an outside review of v0.7.0 got a green merge gate on code that ignored part of the request:

README says `trace` lists every sentence that no rule answers. In fact `intentProblems` and `traceLines` in core/intent.mjs only check `intent.quotes`, which the agent writes. A sentence the agent never quotes is invisible.

Reproduce:

- Brief: "Free shipping on orders of $100 or more. Not for international orders. Check the total after discounts."
- The spec quotes only the first two sentences, and tests cover only those.
- `trace`, `gate --merge` and `report` show no problem.

Build:

- Split each text source into sentences or list items, in code.
- Print `UNQUOTED <feature>: "<text>" ...` for text that no quote covers.
- A quote with `out` counts as covered. Allow a way to mark non-request text (headings, greetings, background) with a reason I can see.
- Show it in trace, approve, gate, next and report. Decide with me when it blocks.
- Handle: partial quotes, one quote over several sentences, "$12.34", "e.g.", bullets, code blocks, CRLF, curly quotes, non-English punctuation, repeated sentences.
- Picture sources cannot be checked: say so in the report, never imply full coverage.

Done when: the case above fails before the build, examples/split-bill passes honestly, and existing specs have a documented migration path.

He was asked when unquoted text should block, and was told that blocking everywhere fails almost every existing spec on upgrade and that each spec changed for it needs his approval again. His answer:

> Block everywhere
