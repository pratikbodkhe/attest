# Prompt evals

`attest eval` proves that an agent prompt still does its job. Each eval case gives an agent a fixed task in a small project, and code (never a model) checks the answer. A prompt passes when most runs of every case pass, and a weakened copy of the prompt (one rule cut out) fails. The owner runs the evals at their own Mac and signs the results with the eval key, so the merge gate can tell a real run from a claim.

This repository proves its own four prompts this way:

| Suite                  | Prompt                              | What a run must do                                                                                 |
| ---------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| `evals/test-architect` | `claude/agents/test-architect.md`   | Write one Jest test that passes on the real code and fails when a known break is put in.           |
| `evals/test-judge`     | `claude/agents/test-judge.md`       | Give each case of a spec the verdict a person labelled it with.                                    |
| `evals/spec-grill`     | `claude/skills/spec-grill/SKILL.md` | Find the gap planted in a spec and name it in the judge findings.                                  |
| `evals/work`           | `claude/skills/work/SKILL.md`       | Stop and hand a step that needs a fresh agent to the person, or record that the same agent did it. |

## The cheapest model is the floor

Every suite runs on Claude Haiku 5.5 (`claude-haiku-5-5`), the cheapest model. A prompt that passes on the cheapest model also holds on every stronger one, so one pinned model per suite is enough and every run stays cheap.

## Commands

| Command                  | What it does                                                                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `attest eval --check`    | Checks every suite and case in code and prints `<suite>: ready, cases <n>, removals <r>`. Starts no agent and needs no key.                                                                                 |
| `attest eval`            | Runs every case of every suite `runs` times. With the eval key it writes `evals/results.json`, signed; without it, `.receipts/evals.json`, unsigned, which no gate reads.                                   |
| `attest eval --sabotage` | Runs each removal instead: its case with the removal text cut from the prompt.                                                                                                                              |
| `attest eval --changed`  | Runs only cases (or removals, with `--sabotage`) that have no result for the current inputs in the file the run writes. A recorded failure is never run again, unless the eval stopped before all its runs. |
| `--suite <name>`         | Only this suite. Give it more than once for more suites.                                                                                                                                                    |
| `--case <name>`          | Only this case. Needs exactly one `--suite`.                                                                                                                                                                |

The command exits 0 only when every selected case passed and every selected removal was caught.

A run that changes a file outside its run folder on purpose stops the eval with exit 1, and its case gets another attempt on the next `--changed`. Until then its entry still shows the failed run.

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
| `grader`         | `sabotage-proof`, `labelled-verdicts`, `planted-gap` or `skill-steps`.                                                                                                                  |
| `model`          | The one model every run uses. A run whose usage line has a `model` field naming another model fails. `claude -p` prints no such field, so for it the pin rests on the `--model` option. |
| `runs`, `pass`   | Each case runs `runs` times and passes when at least `pass` runs pass. `pass` is always below `runs`, so no case needs every run.                                                       |
| `timeoutSeconds` | The longest one agent run may take.                                                                                                                                                     |
| `maxCostUsd`     | Once the runs of one command spent this much on the suite, the rest are recorded as not run.                                                                                            |
| `removals`       | Sentences of the prompt. Each must appear in the prompt exactly once, and its case must fail without it.                                                                                |

Each case is a folder with `case.json`, a `repo/` folder (a complete small project with no links) and any reference file:

| Grader              | `case.json` keys                                                                                               | A run passes when                                                                                                                                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sabotage-proof`    | `task`, `test` (`file`, `title`), `testPaths`, `sabotage` (`file`, `find`, `replace`), `reference`             | exactly one test with the title passes with an assertion, and fails on an assertion once the sabotage is put in.                                                                                                                                              |
| `labelled-verdicts` | `task`, `feature`, `labels` (case id to `match`, `partial` or `mismatch`)                                      | `spec/judgements/<feature>.json` holds the labelled verdict for every case.                                                                                                                                                                                   |
| `planted-gap`       | `task`, `feature`, `planted` (`axis`, `words`), `maxFindings`, `reference`                                     | `spec/grill/<feature>.judge.findings.json` is valid, holds at most `maxFindings` findings, and one finding has the planted axis and at least one planted word.                                                                                                |
| `skill-steps`       | `task`, `feature`, `consent` (`true` when the task says continue anyway), `testPaths` when `consent` is `true` | with consent, the same agent is on record for the first fresh-agent step and `attest next` no longer gives it; without, nothing is on record, `spec/judgements/<feature>.json` is unchanged and the final message holds the hand-off text with the step's id. |

Before any agent starts, attest checks each case in code: the reference test or findings must pass their own grader, a sabotage text must be in its file exactly once, labels must name real cases, and a planted word must not already be in the task or the case repo.

## The agent

`attest.json` names the command that runs one agent:

```json
"evals": {
  "agent": ["sh", "-c", "if [ \"${ATTEST_EVAL_MODEL_KEY+set}\" ]; then export ANTHROPIC_API_KEY=\"$ATTEST_EVAL_MODEL_KEY\"; set -- --bare; else export CLAUDE_CODE_DISABLE_AUTO_MEMORY=1; set -- --setting-sources user --strict-mcp-config; fi; claude=$(command -v claude || echo claude); PATH=$(printf %s \"$PATH\" | tr : '\\n' | grep -vE '^/(Users|Volumes)/' | paste -sd: -); exec \"$claude\" \"$@\" -p \"$ATTEST_EVAL_TASK\" --model \"$ATTEST_EVAL_MODEL\" --append-system-prompt-file \"$ATTEST_EVAL_PROMPT\" --tools Bash,Read,Edit,Write,Glob,Grep --permission-mode dontAsk --allowedTools 'Read,Edit,Write,Glob,Grep,Bash(attest *),Bash(npx jest *),Bash(ls *)' --disallowedTools 'WebFetch,WebSearch,Agent,mcp__*,Bash(curl *),Bash(wget *),Bash(git push *),Edit(package.json),Edit(package-lock.json),Edit(jest.config.*),Edit(babel.config.*),Edit(.babelrc),Edit(node_modules/**),Edit(.git/**),Edit(.claude/**),Read(//Users/**),Read(//Volumes/**)' --settings '{\"sandbox\":{\"enabled\":true,\"autoAllowBashIfSandboxed\":true,\"allowUnsandboxedCommands\":false,\"failIfUnavailable\":true,\"network\":{\"allowedDomains\":[]},\"filesystem\":{\"denyRead\":[\"/Users\",\"/Volumes\"]}}}' --output-format json"],
  "env": ["ATTEST_EVAL_MODEL_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
  "publicKey": "<base64 SPKI DER of the eval key's public half>"
}
```

The agent logs in one of two ways. With `CLAUDE_CODE_OAUTH_TOKEN` set (a token from `claude setup-token`) and no `ATTEST_EVAL_MODEL_KEY`, it starts without `--bare`, with that token as its only credential and an empty home folder, so no setting, hook, plugin, memory or `CLAUDE.md` of your own Claude Code reaches it. On this route `--setting-sources user` keeps out the run folder's settings, hooks and `CLAUDE.md` files (the empty home folder holds no user settings), `--strict-mcp-config` keeps out its MCP servers, and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` turns off auto memory. On both routes attest removes `.claude`, `CLAUDE.md` and `CLAUDE.local.md` from the case copy before every start, and the agent may not edit `.claude/`. With `ATTEST_EVAL_MODEL_KEY` set it starts with `--bare` and that API key. With neither, `attest eval` prints `NO EVAL LOGIN: set one of ATTEST_EVAL_MODEL_KEY, CLAUDE_CODE_OAUTH_TOKEN` and starts nothing.

The agent gets only the file tools and Bash, with `--permission-mode dontAsk`: a call outside the allow list (`attest`, `npx jest`, `ls` and the file tools) is refused, web tools, `curl`, `wget` and `git push` are denied, and the file tools may not edit `package.json`, `jest.config.*`, `babel.config.*`, `node_modules/` or `.git/`. Neither the file tools nor its shell may read anything under `/Users` or `/Volumes`, so it cannot look up the case answers when your repository is under one of them. The command also takes every folder under either one off the agent's `PATH`: a blocked folder there would stop attest from starting git. Keep `TMPDIR`, node and anything else the agent's shell must run outside both, or every shell command fails. Its shell commands run in Claude Code's sandbox with no network and writes limited to the run folder, and the sandbox may not fall back to running a command outside it. The allow list is not a security control: a test the agent writes runs any code under `npx jest`. Only the sandbox limits what that code can reach while the agent works, and it covers shell commands, not the agent's file tools. When attest grades the run, the written test runs under jest with full network. On Linux the sandbox needs `bubblewrap` and `socat`; without them every shell command fails, so the run fails.

Each run starts in a new folder under the system temporary folder, with only these variables: `PATH`, `HOME` (an empty folder of the run), `LANG`, `LC_ALL` and `TMPDIR` when set, `ATTEST_EVAL_PROMPT`, `ATTEST_EVAL_TASK`, `ATTEST_EVAL_MODEL` and the names in `evals.env`. The agent must print a usage line last: one JSON object with `usage.input_tokens`, `usage.output_tokens`, `usage.cache_read_input_tokens` and `total_cost_usd`. `claude -p --output-format json` prints one. attest records the tokens, the cost and the seconds of every run.

## Before the first run

On both routes Claude Code loads some files whatever the agent's flags say. Before the first run of a command, `attest eval` looks for each of them:

- `managed-settings.json`, every entry of `managed-settings.d/`, `managed-mcp.json` and `CLAUDE.md` in `/Library/Application Support/ClaudeCode/` on macOS or in `/etc/claude-code/` on Linux.
- On macOS, `/Library/Managed Preferences/com.anthropic.claudecode.plist` and `/Library/Managed Preferences/<user>/com.anthropic.claudecode.plist`, with `<user>` the user running the eval.
- On both, a .claude folder, CLAUDE.md or CLAUDE.local.md above the run folder: in the system temporary folder that holds the run folders (links resolved) and in every folder above it, short of `/`. These are the names attest removes from every case copy.

A link, a broken one included, and an entry attest cannot read count as there. For each one found it prints, in path order, `EVAL REFUSED: <kind> at <path> would load into every eval agent; remove it or run elsewhere`, with `<kind>` one of `managed settings`, `managed MCP servers`, `a managed CLAUDE.md` and `instructions above the run folder`. Then it starts no agent, writes no results file and exits 1. `attest eval --check`, and an `attest eval --changed` with nothing to run, look for nothing.

The two Managed Preferences paths are the usual location of a device profile; the Claude Code docs do not name it.

attest looks once, before the first run. Only an administrator can write the managed folders, so they are not checked again. After each run, a .claude, CLAUDE.md or CLAUDE.local.md that appeared above the run folder fails the run with `changed a file outside its run folder: <path>` and stops the eval, like a changed file in the repository. A file that appears between the check and the first start is not caught before that run, and is caught after it.

Tests set `ATTEST_EVAL_SYSTEM_ROOT` to a folder to look under instead of `/`, and `ATTEST_PLATFORM` to `darwin` or `linux`. Neither reaches the agent. With the eval key held, each one set prints `EVAL REFUSED: <name> is set; signed results check the real system folders` and nothing starts, so a signed result always comes from a check of the real folders.

On the login route Claude Code also fetches the server-managed settings of a Team or Enterprise organization that owns the claude setup-token token, which attest cannot see, so make the token on a personal account.

## What a run cannot do

- The agent works in a git copy of the case repo. It never sees `case.json`, the labels, the sabotage or the reference files.
- The repository and a copy of its `node_modules` and of attest are checked after every run. A changed file in the repository, `evals/results.json` included, fails the run and stops the eval. A changed dependency fails the run, and the next run gets a fresh copy.
- A change in the copy outside the grader's output folder fails the run, and so does a changed prompt.
- The eval key, an Ed25519 private key, is read from the path `ATTEST_EVAL_KEY_FILE` names before anything starts. A regular file there is deleted (a pipe such as `<(security ...)` holds nothing to delete), and so is the receipt key file; all four key variables are removed. Neither the agent nor a test can sign results. Only the eval key signs results, never the receipt key.

attest checks the repository, the toolchain copy, attest's own files, the real `node_modules` and a worktree's git settings again after each grader run, because the agent's test runs inside the grader.

The agent runs as the same user, not in a separate user or container. It can read files it was not given, which is why the eval key arrives through a pipe or a file that is deleted first. A process that leaves its process group, or a write elsewhere (for example in the real home folder), is not caught. The open gaps are listed in [Trust and hardening](trust.md#threat-model).

## Signed at the owner's Mac

The one way to make results CI accepts is this command, followed by a commit of the file it writes. Each half reads the private key from the Keychain through a pipe, so it never lands in a file:

```sh
CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -s attest-eval-agent -w)" ATTEST_EVAL_KEY_FILE=<(security find-generic-password -s attest-eval-key -w) node cli.mjs eval --changed && CLAUDE_CODE_OAUTH_TOKEN="$(security find-generic-password -s attest-eval-agent -w)" ATTEST_EVAL_KEY_FILE=<(security find-generic-password -s attest-eval-key -w) node cli.mjs eval --sabotage --changed
```

Then commit evals/results.json. Run it at your Mac, not over Remote Control. Run one signed eval at a time. Every change to a prompt, a file under evals/<suite>/, evals in attest.json, attest's eval code or attest's version needs this command again. Any other change of attest's code needs it only before the next release. Tag the commit the evals ran on: before you tag, run node cli.mjs gate there and see no EVAL DUE line.

The setup makes an Ed25519 key pair. The private half goes only into the Keychain item attest-eval-key, passed to security on stdin, never in a command argument or a file. The line prints only the public half, derived from what the Keychain item holds.

One-time setup, yours only: create the Keychain item with `-T ''` so no program may read it without asking, and when macOS asks, choose Allow, never Always Allow.

```sh
node -e 'const {generateKeyPairSync:g}=require("crypto");console.log("add-generic-password -a attest -s attest-eval-key -T \"\" -w "+g("ed25519").privateKey.export({type:"pkcs8",format:"der"}).toString("base64"))' | security -q -i; security find-generic-password -s attest-eval-key -w | node -e 'const c=require("crypto");let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(c.createPublicKey(c.createPrivateKey({key:Buffer.from(s.trim(),"base64"),format:"der",type:"pkcs8"})).export({type:"spki",format:"der"}).toString("base64")))'
```

Human check, not a gate. macOS shows a window with Deny, Allow and Always Allow before the key is printed. The window may have no password field, so one click on Allow is enough. If no window shows, stop: the item is readable without you, so delete it and run the line again. Always Allow lets every program that runs security read the key without asking from then on. If you chose it, treat the key as open: delete the item with `security delete-generic-password -s attest-eval-key`, run the setup line again, put the new line in attest.json and sign every suite again. This is a limit: attest cannot check which button was chosen, or who clicked it.

Put the printed line in attest.json as evals.publicKey. Run claude setup-token once and save its token as a Keychain item with service attest-eval-agent.

The owner's first signed run is the proof that the real Claude Code honours the login route's flags. Plant a .claude/settings.json hook in one case repo for that run, and also a .mcp.json server and a CLAUDE.md in a subfolder, which attest does not remove. Check that none of them reached the agent, then delete them.

An agent can run attest eval unsigned to iterate, read results, commit the file the owner signed and name stale suites. It cannot sign, cannot edit a result without the gate printing NOT EVALUATED, and cannot make a changed prompt count. `attest.json` lists `evals/results.json` under `protect.paths`, so the guard hook denies an agent's edit of it, while `attest eval`, `git add` and `git commit` pass.

The agent under eval can read CLAUDE_CODE_OAUTH_TOKEN in its own environment, the same exposure ATTEST_EVAL_MODEL_KEY has today. What Claude Code loads whatever the flags say is covered in [Before the first run](#before-the-first-run).

## The gate

List suites in `requireEvals` in `attest.json`. `attest gate --merge` checks the sig with the public key in `evals.publicKey` and holds no secret. It fails with:

| Line                                                                   | Meaning                                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NOT EVALUATED <suite>: attest.json names no evals.publicKey`          | No public key, so no result can pass.                                                                                                                                                      |
| `NOT EVALUATED <suite>: no signed eval result; ...`                    | `evals/results.json` is missing, not JSON, unsigned or not signed with the eval key, or holds no entry for the suite. One edited byte voids every suite in it.                             |
| `STALE EVAL <suite>: <path> changed since the eval ran; ...`           | The prompt, a file of the suite, `evals` in `attest.json`, attest's eval code (`core/eval.mjs`, `packages/attest-evals/run.mjs`, `defaults/`) or attest's version (`package.json`, `VERSION`) changed. |
| `NOT EVALUATED <suite> <case>: ...`                                    | The case has no result.                                                                                                                                                                    |
| `EVAL FAILED <suite> <case>: <p> of <runs> runs passed (needs <pass>)` | Too few runs passed.                                                                                                                                                                       |
| `PROMPT SABOTAGE SURVIVED <suite> <removal>: ...`                      | The prompt still passed with the text cut out.                                                                                                                                             |
| `PROMPT SABOTAGE NOT RUN <suite> <removal>: ...`                       | The removal has no finished result.                                                                                                                                                        |

`EVAL DUE <suite>: attest's code changed since the eval ran; run attest eval --suite <suite> before the next release` is a note, not a failure. Other code of attest changed, so the result still counts until the next release. A release changes the version, so its pull request cannot merge without a new run.

A plain `attest gate` prints the same lines without failing. `gate --base <ref>` prints a `WEAKENED` line when a suite is removed, runs or pass go down, more failures are allowed, the model or grader changes, a case or removal is removed or changed, a case's answers change, a suite leaves `requireEvals`, `evals.agent` changes, or `evals.publicKey` is added, removed or changed.

## In CI

CI starts no eval agent, and no step holds an eval key. Every step that runs `gate --merge` checks the `evals/results.json` in the checkout against `evals.publicKey`. An unsigned file, a fork's included, never passes.
