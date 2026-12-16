---
name: spec-grill
description: Use before writing tests for any feature, and whenever a spec changes after its cases were listed. Two agents argue the spec (one defends, one attacks), a judge keeps real gaps, then the author is grilled until every requirement is exact. Output is spec/features/<feature>.json with every case answered, ready for the test-architect agent.
---

# Grill the spec before any test

Reviewers used to find the missing rules after the code was written. This skill finds them while the spec is still a file.

Commands here start with `attest`. If the project keeps a copy in `tools/attest`, run `node tools/attest/cli.mjs` in its place. Run each one alone, with nothing joined to it, such as `; echo $?`: a joined command can be refused, and what attest prints already says if it failed.

## Inputs

- `spec/features/<feature>.json` in `grilling` status: rules in EARS form, facts with their states and screens, dependencies, writes. Format and checks: `attest cases spec/features/<feature>.json`.
- `spec/hostile-axes.json`: the axes every spec is attacked on, each with the question it asks. Each escape found later adds an axis here. Layer rules per axis live in `attest.json`. A project without this file uses the attest default:
  - `unknown-state`: What does the person see on every screen while each value this feature reads has not loaded, failed, or was never set?
  - `many-screens`: Which other screens, reads, pushes or shares show the same fact, and do they all say the same thing in every state?
  - `day-boundary`: What happens across local midnight, a time zone change, a phone zone that differs from the profile zone, a late entry, 29 Feb and month ends?
  - `two-writers`: What happens when two phones, two screens or a retry write the same thing at once, or a screen shows data older than the last save?
  - `not-stored`: For every save: what does the person see when it is refused, accepted but no row changed, or the app closes before it lands?
  - `offline-interrupted`: What does the person see and keep when they go offline, cancel, background the app or get a call halfway through?
  - `release-config`: What differs in the release build: fixtures, seed data, keys, flags, prompts, permissions or a missing migration?
- The feature plan the spec came from.

## Round 1: with and against (parallel, fresh agents, no code)

Give both agents the spec, the case list from `attest cases`, the axes file and the plan. Never the code: they judge the spec, not the build.

If you cannot start fresh agents, hand this step to the person.

- **For (advocate, mid-tier model):** argue the spec is complete. For every axis, cite the rule id or case id that answers it. Where nothing can be cited, concede the gap as a finding. Write `spec/grill/<feature>.for.findings.json`.
- **Against (adversary, strongest model you have):** for each axis, walk every fact state, dependency state and write failure and name a concrete scenario the spec does not decide: who, which screen, what moment, what they would see under each reading. Enumerate by structure (state x screen x moment), not free brainstorming; models skip in-between states when they brainstorm. Write `spec/grill/<feature>.against.findings.json`.

Every findings file, the judge's too, has this shape and must pass `attest findings <file>`. Run it after you write the file, fix the line it prints, and run it again until it prints `<n> findings valid`:

```json
{
  "side": "for, against or judge",
  "findings": [
    {
      "axis": "the id of one axis: an X: line of attest cases, without the X:",
      "scenario": "who, which screen, what moment, what they would see",
      "missing": "the decision nobody made",
      "severity": "high, medium or low",
      "routeTo": "owner or fable"
    }
  ]
}
```

Grill notes stay on the machine that ran the grill. The first `findings` check makes git ignore `spec/grill/`, so the notes never reach a PR. If it prints that a file is in git or not ignored, follow the command it gives.

## Round 2: judge

A separate judge agent reads both files and the spec, and keeps a finding only when its scenario is reachable and the spec gives two or more readings of it. It merges duplicates and writes `spec/grill/<feature>.judge.findings.json` with the kept findings sorted by impact x uncertainty, each turned into one question with a recommended answer.

## Round 3: grill the author

Ask the judge's questions one at a time, highest first:

- `routeTo: owner` only for intent, UI or system design. One question to the owner at a time, with the recommended answer as the first option.
- `routeTo: fable` for everything else: a judge agent answers in the owner's place.
- Keep asking until each answer is exact enough to assert: an exact string, number, screen and moment. "Show something sensible" is not an answer.

Write every answer back into the spec as a rule (EARS) or a `cases` entry with `sees` (what the person sees, in their words). New facts, states or writes re-run round 1 for what they touch.

## Done

- Every generated case has `sees`, or a waiver naming the selector whose type makes it impossible, or the test proving it unreachable.
- Hand the spec to the `test-architect` agent (`.claude/agents/test-architect.md`): it writes the tests from the cases (each `tests` entry is `"path > exact test title"`) before any code, sets `status` to `building` and gets `attest gate` passing; the implementer sets `done` once no named test is still `.failing`. Implementers never write those tests.
- The project's test run passes, then `attest gate`, which reads what each test recorded while it ran.
- Put one counts line in the PR description: findings per side, kept by the judge, questions asked, how many went to the owner. The notes themselves stay out of the repository.

## Kill check

After three features: if round 1 and 2 together catch under one real gap per feature, drop the round that caught least.
