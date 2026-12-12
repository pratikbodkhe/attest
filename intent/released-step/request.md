# What the owner asked for (ATT-074)

From the owner's backlog.

Title:

> The released-attest CI step has a spec and tests that own its excuses

Description:

> the test.yml step that runs the last released attest now carries three excuses (unknown attest.json key, fingerprint approvals a release cannot read, stale verdicts from the 120-line cut) and no spec, test or sabotage map owns them. Give the step a spec with exact lines, tests that feed it recorded outputs, and delete the cut excuse once a release with whole-test hashing ships.
