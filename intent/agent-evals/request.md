# What the owner asked for (ATT-042)

After the lean queue, the owner said:

> Eval suite seems next better step. Let eval be also attest style

The backlog item, as decided with the owner on 2026-12-09:

> Cover claude/agents/test-architect.md, claude/agents/test-judge.md and claude/skills/spec-grill.

> Eval cases are fixed inputs with a code grader per case, deterministic first: test-architect must write a test that passes on the real code and fails under a known sabotage; test-judge verdicts must match labelled examples; spec-grill findings must name the planted gap.

> Model runs are graded N of M, never 100 percent, with cost and tokens recorded.

> Eval runs write receipts so the gate can tell a run from a claim.

> Sabotage: a weakened prompt (rule removed) must fail its eval.

> Eval suite gates the PR in CI.

> Open question for the spec grill: which model and how many runs per case, and where the paid runs execute.
