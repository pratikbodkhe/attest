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

A security review of the first spec draft, relayed by the coordinator of this work on 2026-12-09, found that a node_modules link back to the repository would let an agent under eval edit Jest or attest and grade itself. It asked for:

> the grader runs from a node_modules and attest copy the agent cannot write to

> the agent's run folder holds no link into the repository

> If a full OS sandbox (separate user or container) is out of scope, say so

The owner's own words in chat on 2026-12-10, after PRs 19 and 26 stayed red because CI holds no model key:

> actually use local eval execution as proof.

Asked where the eval signing key should live (Keychain or a plain file), the owner's words in chat on 2026-12-10:

> keychain

Asked on 2026-12-16 whether evals should be required per release instead of for every product change, since any change to the code of attest made every signed result stale, the owner answered in chat:

> Per release

Asked on 2026-12-16 whether the grader may also accept "31" and "31st" for the `monthly-billing` eval, since it rejected findings that name the gap without the word "February", the owner answered in chat:

> Yes, accept them
