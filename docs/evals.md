# Prompt evals

`attest eval` proves that an agent prompt still does its job. Each eval case gives an agent a fixed task in a small project, and code (never a model) checks the answer. A prompt passes when most runs of every case pass, and a weakened copy of the prompt (one rule cut out) fails. The results are signed, so the merge gate can tell a real run from a claim.

This repository proves its own three prompts this way:

| Suite                  | Prompt                              | What a run must do                                                                       |
| ---------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `evals/test-architect` | `claude/agents/test-architect.md`   | Write one Jest test that passes on the real code and fails when a known break is put in. |
| `evals/test-judge`     | `claude/agents/test-judge.md`       | Give each case of a spec the verdict a person labelled it with.                          |
| `evals/spec-grill`     | `claude/skills/spec-grill/SKILL.md` | Find the gap planted in a spec and name it in the judge findings.                        |

## The cheapest model is the floor

Every suite runs on Claude Haiku 5.5 (`claude-haiku-5-5`), the cheapest model. A prompt that passes on the cheapest model also holds on every stronger one, so one pinned model per suite is enough and every run stays cheap.

## Commands

| Command                  | What it does                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `attest eval --check`    | Checks every suite and case in code and prints `<suite>: ready, cases <n>, removals <r>`. Starts no agent and needs no key.                |
| `attest eval`            | Runs every case of every suite `runs` times and writes `.receipts/evals.json`.                                                             |
| `attest eval --sabotage` | Runs each removal instead: its case with the removal text cut from the prompt.                                                             |
| `attest eval --changed`  | Runs only cases (or removals, with `--sabotage`) that have no signed result for the current inputs. A recorded failure is never run again. |
| `--suite <name>`         | Only this suite. Give it more than once for more suites.                                                                                   |
| `--case <name>`          | Only this case. Needs exactly one `--suite`.                                                                                               |

The command exits 0 only when every selected case passed and every selected removal was caught.

## A suite

`evals/<suite>/suite.json`:

```json
{
  "prompt": "claude/agents/test-judge.md",
  "grader": "labelled-verdicts",
  "model": "claude-haiku-5-5",
  "runs": 5,
  "pass": 4,
  "timeoutSeconds": 900,
  "maxCostUsd": 10,
  "removals": [
    {
      "name": "what-makes-a-mismatch",
      "case": "inbox-badge",
      "text": "<a sentence of the prompt>"
    }
  ]
}
```

| Key              | Meaning                                                                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt`         | A file in the repository, reached through no link.                                                                                                                                      |
| `grader`         | `sabotage-proof`, `labelled-verdicts` or `planted-gap`.                                                                                                                                 |
| `model`          | The one model every run uses. A run whose usage line has a `model` field naming another model fails. `claude -p` prints no such field, so for it the pin rests on the `--model` option. |
| `runs`, `pass`   | Each case runs `runs` times and passes when at least `pass` runs pass. `pass` is always below `runs`, so no case needs every run.                                                       |
| `timeoutSeconds` | The longest one agent run may take.                                                                                                                                                     |
| `maxCostUsd`     | Once the runs of one command spent this much on the suite, the rest are recorded as not run.                                                                                            |
| `removals`       | Sentences of the prompt. Each must appear in the prompt exactly once, and its case must fail without it.                                                                                |

Each case is a folder with `case.json`, a `repo/` folder (a complete small project with no links) and any reference file:

| Grader              | `case.json` keys                                                                                   | A run passes when                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sabotage-proof`    | `task`, `test` (`file`, `title`), `testPaths`, `sabotage` (`file`, `find`, `replace`), `reference` | exactly one test with the title passes with an assertion, and fails on an assertion once the sabotage is put in.                                        |
| `labelled-verdicts` | `task`, `feature`, `labels` (case id to `match`, `partial` or `mismatch`)                          | `spec/judgements/<feature>.json` holds the labelled verdict for every case.                                                                             |
| `planted-gap`       | `task`, `feature`, `planted` (`axis`, `words`), `maxFindings`, `reference`                         | `spec/grill/<feature>.judge.findings.json` is valid, holds at most `maxFindings` findings, and one finding has the planted axis and every planted word. |

Before any agent starts, attest checks each case in code: the reference test or findings must pass their own grader, a sabotage text must be in its file exactly once, labels must name real cases, and a planted word must not already be in the task or the case repo.

## The agent

`attest.json` names the command that runs one agent:

```json
"evals": {
  "agent": ["sh", "-c", "ANTHROPIC_API_KEY=\"$ATTEST_EVAL_MODEL_KEY\" exec claude --bare -p \"$ATTEST_EVAL_TASK\" --model \"$ATTEST_EVAL_MODEL\" --append-system-prompt-file \"$ATTEST_EVAL_PROMPT\" --tools Bash,Read,Edit,Write,Glob,Grep --permission-mode dontAsk --allowedTools 'Read,Edit,Write,Glob,Grep,Bash(attest *),Bash(npx jest *),Bash(ls *)' --disallowedTools 'WebFetch,WebSearch,Agent,mcp__*,Bash(curl *),Bash(wget *),Bash(git push *),Edit(package.json),Edit(package-lock.json),Edit(jest.config.*),Edit(babel.config.*),Edit(.babelrc),Edit(node_modules/**),Edit(.git/**)' --settings '{\"sandbox\":{\"enabled\":true,\"autoAllowBashIfSandboxed\":true,\"allowUnsandboxedCommands\":false,\"failIfUnavailable\":true,\"network\":{\"allowedDomains\":[]}}}' --output-format json"],
  "env": ["ATTEST_EVAL_MODEL_KEY"]
}
```

The agent gets only the file tools and Bash, with `--permission-mode dontAsk`: a call outside the allow list (`attest`, `npx jest`, `ls` and the file tools) is refused, web tools, `curl`, `wget` and `git push` are denied, and the file tools may not edit `package.json`, `jest.config.*`, `babel.config.*`, `node_modules/` or `.git/`. Its shell commands run in Claude Code's sandbox with no network and writes limited to the run folder, and the sandbox may not fall back to running a command outside it. The allow list is not a security control: a test the agent writes runs any code under `npx jest`. Only the sandbox limits what that code can reach while the agent works, and it covers shell commands, not the agent's file tools. When attest grades the run, the written test runs under jest with full network. On Linux the sandbox needs `bubblewrap` and `socat`; without them every shell command fails, so the run fails.

Each run starts in a new folder under the system temporary folder, with only these variables: `PATH`, `HOME` (an empty folder of the run), `LANG`, `LC_ALL` and `TMPDIR` when set, `ATTEST_EVAL_PROMPT`, `ATTEST_EVAL_TASK`, `ATTEST_EVAL_MODEL` and the names in `evals.env`. The agent must print a usage line last: one JSON object with `usage.input_tokens`, `usage.output_tokens`, `usage.cache_read_input_tokens` and `total_cost_usd`. `claude -p --output-format json` prints one. attest records the tokens, the cost and the seconds of every run.

## What a run cannot do

- The agent works in a git copy of the case repo. It never sees `case.json`, the labels, the sabotage or the reference files.
- The repository and a copy of its `node_modules` and of attest are checked after every run. A changed file in the repository fails the run and stops the eval. A changed dependency fails the run, and the next run gets a fresh copy.
- A change in the copy outside the grader's output folder fails the run, and so does a changed prompt.
- The receipt key is taken and deleted before anything starts, so neither the agent nor a test can sign results.

attest checks the repository, the toolchain copy, attest's own files, the real `node_modules` and a worktree's git settings again after each grader run, because the agent's test runs inside the grader.

The agent runs as the same user, not in a separate user or container. It can read files it was not given, so give the receipt key through `ATTEST_RECEIPT_KEY_FILE`. A process that leaves its process group, or a write elsewhere (for example in the real home folder), is not caught. The open gaps are listed in [Trust and hardening](trust.md#threat-model).

## The gate

List suites in `requireEvals` in `attest.json`. `attest gate --merge` then fails with:

| Line                                                                   | Meaning                                                                                  |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `NOT EVALUATED <suite>: ...`                                           | No result signed with the receipt key.                                                   |
| `STALE EVAL <suite>: <path> changed since the eval ran; ...`           | The prompt, a file of the suite, `evals` in `attest.json` or attest's eval code changed. |
| `NOT EVALUATED <suite> <case>: ...`                                    | The case has no result.                                                                  |
| `EVAL FAILED <suite> <case>: <p> of <runs> runs passed (needs <pass>)` | Too few runs passed.                                                                     |
| `PROMPT SABOTAGE SURVIVED <suite> <removal>: ...`                      | The prompt still passed with the text cut out.                                           |
| `PROMPT SABOTAGE NOT RUN <suite> <removal>: ...`                       | The removal has no finished result.                                                      |

A plain `attest gate` prints the same lines without failing. `gate --base <ref>` prints a `WEAKENED` line when a suite is removed, runs or pass go down, more failures are allowed, the model or grader changes, a case or removal is removed or changed, a case's answers change, a suite leaves `requireEvals`, or `evals.agent` changes.

## In CI

One Ubuntu job, `evals`, runs `node cli.mjs eval --changed` and then `node cli.mjs eval --sabotage --changed`, writing the receipt key file before each. The signed results are kept in the actions cache, so a paid run happens only for a suite whose inputs changed. A weekly workflow on `main` runs every suite again in full, so a change in the model shows up. Pull requests from forks get no secrets and start no paid run. Every job that runs `gate --merge` downloads the results first.

Secrets: `ATTEST_RECEIPT_KEY` signs the results, `ATTEST_EVAL_MODEL_KEY` is the API key the agent uses.
