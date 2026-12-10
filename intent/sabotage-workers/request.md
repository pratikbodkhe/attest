# What the owner asked for (ATT-038)

> also, we need to make the attest lean towards AI usage, without compromising the quality. currently it takes a lot of time and tokens

> later, work on the next queue for lossless optimization of attest.

Offered: build ATT-038 (sabotage runs its cases on two workers) in this session, or start it as a cloud session. The owner answered:

> ATT-038 here now

The measured baseline (docs/design/lean-baseline.md) found a full sabotage run takes about 46 seconds, one case at a time, and estimated about 25 seconds on two workers, each with its own copy, with the output kept in case order.
