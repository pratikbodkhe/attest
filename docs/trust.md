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

A branch of the same repository can read a key that CI gives to its runs. The branch brings its own workflow file, and it can change a file that runs before the reporter. A key that was read once signs forged receipts until you replace it. If a branch that you do not trust ran in CI, replace the secret.

### The machine in receipts

Each file entry in `.receipts/receipts.json` records the system and the node version of the run. It records the swift version too, when a spec names a swift condition. The signature covers the machine, so editing it gives `UNSIGNED RECEIPTS`. The gate judges a `needs` condition by this record, never by the machine that runs the gate.

### Receipts from other CI jobs

A test that needs another machine can pass only in the job that runs on that machine. `gate --merge` reads `.receipts/jobs/<name>/receipts.json` for each folder `<name>` in that place, and uses it only to find a pass of a test with `needs`.

- The plain `gate` never reads these files.
- With a receipt key set, each file must be signed with it. An unsigned file gives `UNSIGNED RECEIPTS`, and the gate takes no pass from it.
- A file that is not JSON, or has no `files`, or a folder with no `receipts.json` at all, gives `INVALID ... malformed`.
- A pass counts only for the current code and the current test file, on a machine that meets every condition.
- In CI, the merge job puts the receipts of each machine into one folder each. The workflow of this repository does this.

### Split a run over machines

`attest join <folder>...` puts the parts of one run together. Each folder holds the `receipts.json`, the `sabotage.json` or both that one machine wrote, from `jest --shard` or `attest sabotage --shard`.

```bash
attest join part-1 part-2
attest gate
```

- Each entry stays exactly as its machine recorded it, so a result that was out of date before the join is out of date after it. When a folder holds `attest-versions.json`, the attest version of each test file travels too. A pinned project needs that file.
- `join` writes `.receipts/receipts.json` only when a folder holds receipts, and `.receipts/sabotage.json` only when a folder holds verdicts.
- With a receipt key set, every file must be signed with it, and `join` signs what it writes. An unsigned or edited file gives `UNSIGNED RECEIPTS`.
- A folder with neither file, a malformed file, or a test file or case that two folders hold gives `INVALID`. `join` then changes nothing and exits 1.
- `join` cannot know how many parts there should be. Name every part in the command, so a missing one fails.

### In CI

1. Keep the key in a secret.
2. Write the key to a file immediately before `npm test`. Do this again immediately before `sabotage`. Every command that takes the key deletes the file, `sabotage --check` and `--changed` included, so write it again before each one.
3. Give the key to `gate --merge` as `ATTEST_RECEIPT_KEY`.

The workflow of this repository, [`.github/workflows/test.yml`](https://github.com/pratikbodkhe/attest/blob/main/.github/workflows/test.yml), shows the steps.

That workflow splits the tests of each machine over 2 jobs and the sabotage cases over 4, joins the parts, and runs the plain gate for each machine before `gate --merge`. Adding or removing a label changes no code, so it judges the results of the same merge commit again and runs no test. When a pull request changes only documents, specs, intent files or sabotage maps, the tests run on Ubuntu with Node 22 only. Every push to main runs every machine.

On a pull request that workflow reuses the verdicts of the latest run on main only when every changed file is a document, a spec, an intent file or a sabotage map, and then runs again only the cases those files touch. Any other change runs every case, because a stamp covers a case's own files, not the code they import. Every push to main runs every case. A test that reads a document or spec file that no case names is caught by the next run on main, not on the pull request.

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
- It denies the command when one of those targets is protected.
- For Bash, a command that names a protected path is denied unless it is a read-only form: cd, cat, head, tail, grep, rg, ls, wc, stat, file, diff, pwd, echo, jq, the sha and md5 sums, find without -delete, sed -n with line numbers, git status, diff, show, log, add and commit, a copy out with cp, and attest's own commands.
- It does not read script files, so `sh x.sh` or `node x.js` passes when the command names no protected path. It cannot see a path that a program builds while it runs, an environment variable, git or tool settings, or a command aimed at the whole project from its root, such as `rm -rf .`. A line that names no protected path can still load other code through a variable or a script; the guard only promises that a line naming a protected path is denied unless it only reads.
- With or without a pin in `attest.json`, no Bash command may change `attest.json`, whatever `protect` says. An agent that `protect.allow` lets change it does so with Edit, Write or MultiEdit, which refuse adding, moving or dropping the pin, so only a person's `attest pin` sets it. CI catches a pin moved to a changed copy or to an older release, not one moved to another real release, nor a first pin set to an old release.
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

gate --base reads the base from the repository's real history: it ignores git replace refs, grafts and GIT_ settings it inherits, so a branch cannot hand it a forged base.

A branch combined with commits main gained later is covered only by main's own full run after merge.

## Threat model

attest expects that a person reviews the files that it trusts. An agent that can write all of those files can make the gate pass without proof. Each control below makes that gap smaller.

An independent review of v0.2.0 found each bypass below. A test now covers each fix. The test starts from a passing spec and shows that the change makes it fail.

| Bypass                                                                                                                         | Control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Condition                                           |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A spec goes back to `grilling`.                                                                                                | `DRAFT` under `--merge`. `WEAKENED ... status` under `--base`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | always                                              |
| A typo in an option, or an empty value, runs a weaker gate.                                                                    | `UNKNOWN OPTION`, `MISSING VALUE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | always                                              |
| A change to SQL, YAML or another non-JavaScript file does not make proof stale.                                                | The tree includes each tracked file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | always                                              |
| A test asserts something that cannot fail.                                                                                     | `NOT SABOTAGED`. A Jest case must be caught on the current test and code of the rule. attest refuses a case that breaks a test file. A `cmd` case never counts.                                                                                                                                                                                                                                                                                                                                                                                           | `requireSabotage` names the spec                    |
| Someone writes `.receipts/receipts.json` manually.                                                                             | `UNSIGNED RECEIPTS`. The guard hook denies the write.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | a receipt key is set, and the hook is registered    |
| Waivers, rewritten rules or promises, tests that point to a different case, a looser `attest.json`, or changed sabotage cases. | `WEAKENED` under `--base`, line by line. An accepted line needs a label from a person on that push.                                                                                                                                                                                                                                                                                                                                                                                                                                                       | CI runs `--base`                                    |
| An agent approves a spec: it runs `attest approve --by` or writes `spec/approvals/` itself.                                    | `NEW APPROVAL` under `--base`, one line per new or changed approval file. It passes only with a label from a person on that push.                                                                                                                                                                                                                                                                                                                                                                                                                         | CI runs `--base`                                    |
| Someone edits the vendored copy and calculates the `VERSION` hashes again.                                                     | The guard hook denies edits to `tools/attest/`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | in Claude Code only                                 |
| A script file that the agent wrote changes a protected file.                                                                   | **Open.** The guard does not read script files. Signed receipts and CI catch a forged receipt.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |                                                     |
| Code reads the receipt key before the reporter takes it.                                                                       | **Open** for a branch of the same repository, which can also change the workflow. Replace the key after a branch that you do not trust ran. Against an agent on your machine, protect `jest.config.js`, `globalSetup` files and `package.json` with `protect.paths`.                                                                                                                                                                                                                                                                                      | the project lists them                              |
| A test records a layer through a computed recorder name.                                                                       | **Open.** The forgery guard reads source text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |                                                     |
| Test code writes records into the Swift event stream.                                                                          | **Open.** The stream file lives in a temporary folder that the test process can reach, so a Swift test can write its own records before attest reads them. A written record never proves a test: a passing Swift test counts only through a caught sabotage case, and a case is caught only when the test passes on the real code and fails on the broken code, which is a check of the code. The same holds for the receipts the sabotage copy writes. What is left is a test that reads the source text and looks for the break, the same gap Jest has. |                                                     |
| A Swift test delegates its check to a function in a production target.                                                         | **Open.** The inputs of a Swift proof cover every file under the package folder except the folders of production targets. A check that lives in a function of a production target is not in them, so editing that function leaves the case caught.                                                                                                                                                                                                                                                                                                        |                                                     |
| A Swift test uses a helper from another local package (`.package(path:)`).                                                     | **Open.** That package is outside the package folder, so editing the helper is outside the inputs of the proof and leaves the case caught.                                                                                                                                                                                                                                                                                                                                                                                                                |                                                     |
| A Swift source file is not added to git.                                                                                       | **Open.** The stamps cover the files git tracks, for Swift as for Jest, so an untracked Swift source is not in them. Run `git add` for each new file.                                                                                                                                                                                                                                                                                                                                                                                                     |                                                     |
| SwiftPM does not rebuild a source whose content changed while its modification time was set back (measured on Swift 6.4).      | **Open.** `attest run` in the repo can test an older build. A sabotage run is not affected, because its copy builds from nothing.                                                                                                                                                                                                                                                                                                                                                                                                                         |                                                     |
| A pytest test catches its own failed assert with `try` and `except AssertionError`.                                            | **Open.** The asserts that passed before it still count, and the test stays passed. A count above 0 shows that an assert ran and passed, not that it can fail: add a sabotage case for a test that matters.                                                                                                                                                                                                                                                                                                                                               |                                                     |
| Test code writes records into the pytest report.                                                                               | **Open.** The report lives in a private temporary folder, and the plugin keeps its path out of the environment of the tests, but a test process can find a folder it can read. A written record never proves a test beyond what the checks of the code do, and the same holds as for Swift.                                                                                                                                                                                                                                                               |                                                     |
| Someone changes the CI workflow.                                                                                               | The guard hook protects `.github/`. Branch protection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | the hook is registered, and branch protection is on |

Code cannot tell an edit by a person from an edit by a model. Thus the controls make a weakening visible and give the decision to a person. They do not make a weakening impossible.

The label proves a person only as far as the account that adds it: any token with write access can add it, including an agent using your GitHub login on your machine.

The label approves the newest push at the moment it is added, so check that no commit is newer than the run you read. Re-running an old labeled run repeats its approval for that same commit only.

## Provenance

`tools/attest/VERSION` records the tag, the commit and the sha256 of each vendored file. `doctor` and the vendored `gate` fail when someone changes, adds or deletes a file.

To report a way around the gate, read [SECURITY.md](https://github.com/pratikbodkhe/attest/blob/main/SECURITY.md).
