# Security policy

attest is a gate: its job is to fail when a case is not really proven. A way to make it pass when it should fail is a security bug, even when nothing is "hacked".

## Supported versions

Only the newest release tag gets fixes. Upgrade with `node tools/attest/cli.mjs sync <tag>`.

## Reporting a vulnerability

Report privately through GitHub: go to the repository's **Security** tab and choose **Report a vulnerability**. Please do not open a public issue for a bypass until a fix is released.

Include:

- the attest version (`node tools/attest/cli.mjs --version`)
- the smallest repo, spec or command that shows the problem
- what attest printed, and what you expected it to print

You should get a first answer within 7 days. Once the bug is confirmed, a fix and a release follow, and you are credited in the release notes unless you would rather not be.

## What counts

attest catches an AI agent's mistakes. It does not stop a determined attacker who controls the repo. The [threat model](docs/reference.md#threat-model) lists what must stay out of an agent's reach (the spec, `attest.json`, the receipts, the vendored copy, the CI workflow).

| In scope | Out of scope |
|---|---|
| A gate that passes on a test that was skipped, failed, never ran, asserted nothing or ran before the last edit | Bypasses that need write access to something the threat model says to protect |
| A forged receipt that the gate accepts | Weaknesses in Jest, Node or GitHub Actions themselves |
| `--base` missing a weakening, or `doctor` missing a changed vendored file | Social engineering of the person who approves specs |
| `sync` writing outside `tools/attest/` and `.claude/`, or following a link out of the repo | |
| Signed receipts accepted without the key | |
