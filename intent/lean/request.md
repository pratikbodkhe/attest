# What the owner asked for (from the session that planned ATT-031)

> also, we need to make the attest lean towards AI usage, without compromising the quality. currently it takes a lot of time and tokens

> Find inefficiencies. Repeated context etc. one feature took 5k loc total with design json, tests, spec and answers. The feature code was just 233 lines. Thats huge. Not saying attest not doing its job it it makes PRs super bulky.

> I am sleeping. Finish the job, use recommendations from fable

The measured baseline (docs/design/lean-baseline.md) found each approval file is a byte-identical copy of the spec it approves: 270 lines for swift-testing, 436 for pytest. The owner's delegate chose to replace the copy with one fingerprint per approved item, so the gate still names exactly what changed.
