# Trust and hardening

attest catches the mistakes of an agent: a missing case, a skipped test, an empty test, proof older than the code, or a weak test. It is not a sandbox. An agent that can write the spec, `attest.json`, the receipts or the CI workflow can make the gate pass without proof.

This page describes the controls that make those changes visible. Most controls are opt-in.

## Checklist for agents without supervision

Use all of these controls when an agent works without a person present:

1. Register the [Claude Code hooks](#claude-code-hooks).
2. In CI, run `npm test`, `sabotage`, `gate --merge` and `gate --merge --base <target branch>`, with a receipt key.
3. Set `signedReceipts`, `requireSabotage` and `requireJudge` in `attest.json`.
4. Put `spec/`, `sabotage/`, `attest.json`, `tools/attest/`, `.claude/` and `.github/` under CODEOWNERS.
5. Let only a person add the label that accepts a new weakening.

## Signed receipts

Receipts are files. A process in the CI job can write a receipt manually. With a receipt key, only receipts signed with that key count.

- The Jest reporter and `sabotage` (also `sabotage --check` and `--changed`) read the key from `ATTEST_RECEIPT_KEY_FILE` (or `ATTEST_RECEIPT_KEY`) before a test, a case or a Swift `Package.swift` runs. Then they delete the file and both variables. Project code that starts later cannot read the key.
- Use the key file, not the variable. On Linux, a process can read the start environment of its parent.
- They sign `.receipts/receipts.json` and `.receipts/sabotage.json` with HMAC-SHA256. They drop each entry in an existing file that they cannot verify. They never sign such an entry.
- `collect` signs with `ATTEST_RECEIPT_KEY`. Run it in a step after the tests. Do not give the key to the test step.
- With the key set, `gate` refuses receipts that have no signature or an incorrect signature (`UNSIGNED RECEIPTS`). It ignores sabotage results without a signature.

The reporter reads the key when it starts. Code that Jest runs before the reporter can read the key file. This includes `jest.config.js`, `globalSetup`, `setupFiles` and npm `pretest` scripts. Add those files and `package.json` to `protect.paths`, so that an agent cannot change them without a review.

### In CI

1. Keep the key in a secret.
2. Write the key to a file immediately before `npm test`. Do this again immediately before `sabotage`. Every command that takes the key deletes the file, `sabotage --check` and `--changed` included, so write it again before each one.
3. Give the key to `gate --merge` as `ATTEST_RECEIPT_KEY`.

The workflow of this repository, [`.github/workflows/test.yml`](https://github.com/pratikbodkhe/attest/blob/main/.github/workflows/test.yml), shows the steps.

### What signatures do not stop

Test code can still write event lines during the run. It can claim assertions or layers for a test that Jest reports as passed. Sabotage cases and the forgery guard cover that risk.

## Claude Code hooks

`sync` installs two hooks in `.claude/hooks/`. `doctor` reports an edit to either hook. Register the hooks in `.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit|NotebookEdit|Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/attest-guard.mjs"
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/attest-stop.mjs"
          }
        ]
      }
    ]
  }
}
```

### attest-guard.mjs

The guard hook stops edits to protected paths.

- It denies an Edit, Write, MultiEdit or NotebookEdit on a protected path. Letter case and links do not change the result.
- For Bash, it finds what the command writes, moves or deletes. It reads redirect targets and the arguments of `rm`, `mv`, `cp`, `tee` and `touch`. It also reads `sed -i`, `curl -o` and `git checkout -- <file>`.
- It reads scripts in `node -e`, `python -c` and `bash -c`, and commands after `cd` into a protected folder.
- It denies the command only when one of those targets is protected. A command that reads a protected file, or runs attest, always passes.
- The protected paths come from `protect` in `attest.json`.
- A deny from the hook applies in all permission modes.
- To turn off the guard, a person starts Claude with `ATTEST_GUARD=off`.

The guard is a safety rail, not a sandbox. The gate and CI make the decision.

### attest-stop.mjs

The stop hook keeps the agent at work until its part is done.

- When the agent tries to stop, the hook runs `attest next`.
- If the agent has steps of its own, the hook blocks the stop. Examples are failing tests, cases to judge, sabotage to run or a spec to set to `done`. The hook shows the gate lines and the next steps of the agent.
- The hook lets the agent stop when only a step for the person is left, for example an approval.
- The hook blocks the same stop only one time, so it cannot loop.
- It runs only a vendored attest, or the attest repository.

The `test-architect` agent runs the stop hook from its own settings. It cannot return while the gate fails.

The hooks protect files that a diff does not show well: receipts, the vendored tool, `attest.json`, CI and `.claude/`. `gate --base` covers specs and sabotage maps.

## Threat model

attest expects that a person reviews the files that it trusts. An agent that can write all of those files can make the gate pass without proof. Each control below makes that gap smaller.

An independent review of v0.2.0 found each bypass below. A test now covers each fix. The test starts from a passing spec and shows that the change makes it fail.

| Bypass                                                                                                                                                                                 | Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Condition                                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A spec goes back to `grilling`.                                                                                                                                                        | `DRAFT` under `--merge`. `WEAKENED ... status` under `--base`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | always                                              |
| A typo in an option, or an empty value, runs a weaker gate.                                                                                                                            | `UNKNOWN OPTION`, `MISSING VALUE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | always                                              |
| A change to SQL, YAML or another non-JavaScript file does not make proof stale.                                                                                                        | The tree includes each tracked file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | always                                              |
| A test asserts something that cannot fail.                                                                                                                                             | `NOT SABOTAGED`. A Jest case must be caught on the current test and code of the rule. attest refuses a case that breaks a test file. A `cmd` case never counts.                                                                                                                                                                                                                                                                                                                                                                                                                                      | `requireSabotage` names the spec                    |
| Someone writes `.receipts/receipts.json` manually.                                                                                                                                     | `UNSIGNED RECEIPTS`. The guard hook denies the write.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | a receipt key is set, and the hook is registered    |
| Waivers, rewritten rules or promises, tests that point to a different case, a looser `attest.json`, or changed sabotage cases.                                                         | `WEAKENED` under `--base`, line by line. An accepted line needs a label from a person on that push.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | CI runs `--base`                                    |
| Someone edits the vendored copy and calculates the `VERSION` hashes again.                                                                                                             | The guard hook denies edits to `tools/attest/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | in Claude Code only                                 |
| Code reads the receipt key before the reporter takes it.                                                                                                                               | Protect `jest.config.js`, `globalSetup` files and `package.json` with `protect.paths`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | the project lists them                              |
| A test records a layer through a computed recorder name.                                                                                                                               | **Open.** The forgery guard reads source text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |                                                     |
| Test code writes records into the Swift event stream.                                                                                                                                  | **Open.** The stream file lives in a temporary folder that the test process can reach, so a Swift test can write its own records before attest reads them. A written record never proves a test: a passing Swift test counts only through a caught sabotage case, and a case is caught only when the test passes on the real code and fails on the broken code, which is a check of the code. The same holds for the receipts the sabotage copy writes. What is left is a test that reads the source text and looks for the break, the same gap Jest has.                                            |                                                     |
| A Swift test delegates its check to a function in a production target.                                                                                                                 | **Open.** The inputs of a Swift proof cover every file under the package folder except the folders of production targets. A check that lives in a function of a production target is not in them, so editing that function leaves the case caught.                                                                                                                                                                                                                                                                                                                                                   |                                                     |
| A Swift test uses a helper from another local package (`.package(path:)`).                                                                                                             | **Open.** That package is outside the package folder, so editing the helper is outside the inputs of the proof and leaves the case caught.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |                                                     |
| A Swift source file is not added to git.                                                                                                                                               | **Open.** The stamps cover the files git tracks, for Swift as for Jest, so an untracked Swift source is not in them. Run `git add` for each new file.                                                                                                                                                                                                                                                                                                                                                                                                                                                |                                                     |
| SwiftPM does not rebuild a source whose content changed while its modification time was set back (measured on Swift 6.4).                                                              | **Open.** `attest run` in the repo can test an older build. A sabotage run is not affected, because its copy builds from nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |                                                     |
| A pytest test catches its own failed assert with `try` and `except AssertionError`.                                                                                                    | **Open.** The asserts that passed before it still count, and the test stays passed. A count above 0 shows that an assert ran and passed, not that it can fail: add a sabotage case for a test that matters.                                                                                                                                                                                                                                                                                                                                                                                          |                                                     |
| Test code writes records into the pytest report.                                                                                                                                       | **Open.** The report lives in a private temporary folder, and the plugin keeps its path out of the environment of the tests, but a test process can find a folder it can read. A written record never proves a test beyond what the checks of the code do, and the same holds as for Swift.                                                                                                                                                                                                                                                                                                          |                                                     |
| An eval agent reads files it was not given: the case answers in the repository, or the receipt key in the environment its parent started with.                                         | **Open.** The agent runs as the same user in a folder outside the repository, with a clean environment, and attest checks what it writes, never what it reads (on Linux it can find the repository through `/proc`). Give the key through `ATTEST_RECEIPT_KEY_FILE`, never `ATTEST_RECEIPT_KEY`: attest deletes the file before any agent starts. Only an OS sandbox closes this.                                                                                                                                                                                                                    |                                                     |
| An eval agent reaches the network or runs any program.                                                                                                                                 | **Open.** The allow list in `evals.agent` is not a security control: a test the agent writes runs any code under `npx jest`. Claude Code's sandbox (on for eval runs, no fallback) limits that code's writes to the run folder and gives it no network, but it covers shell commands only, not the agent's own file tools, and it still lets that code read most of the machine. A separate user, no `/proc`, the model API as the only network for the agent itself, and agent runs on their own CI runner away from the steps that hold the receipt key need an OS sandbox around the whole agent. |                                                     |
| An eval agent leaves a process running outside its process group (for example through `setsid`).                                                                                       | **Open.** attest kills the whole group when a run ends and closes the pipes, but a process that left the group keeps running until the job ends, and can read a receipt key file written later in the same job. Only an OS sandbox closes this.                                                                                                                                                                                                                                                                                                                                                      |                                                     |
| An eval agent edits a file outside the repository, the toolchain copy, attest's own files, the real `node_modules` and a worktree's git settings, for example in the real home folder. | **Open.** attest checks those folders after each agent run and after each grader run, and nothing else.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |                                                     |
| An architect eval test checks the source text of the code instead of its behaviour.                                                                                                    | **Open.** The grader proves that the test passes on the real code and fails on the one sabotage, so a test that reads the source text for that one break passes.                                                                                                                                                                                                                                                                                                                                                                                                                                     |                                                     |
| Someone changes the CI workflow.                                                                                                                                                       | The guard hook protects `.github/`. Branch protection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | the hook is registered, and branch protection is on |

Code cannot tell an edit by a person from an edit by a model. Thus the controls make a weakening visible and give the decision to a person. They do not make a weakening impossible.

## Provenance

`tools/attest/VERSION` records the tag, the commit and the sha256 of each vendored file. `doctor` and the vendored `gate` fail when someone changes, adds or deletes a file.

To report a way around the gate, read [SECURITY.md](https://github.com/pratikbodkhe/attest/blob/main/SECURITY.md).
