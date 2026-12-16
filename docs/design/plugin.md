# Design: attest as a Claude Code plugin

Status: locked by the owner on 2026-11-29. Specs: `spec/features/plugin.json`, `spec/features/pinned-run.json`, `spec/features/portable.json` (all grilling). Request: `intent/plugin/request.md`.

## The decision

attest code lives outside the repository. The project keeps only the files that a person writes or reads.

| Where           | What                                                                             | Committed |
| --------------- | -------------------------------------------------------------------------------- | --------- |
| Your machine    | The attest plugin: the CLI, the agents, the skills, the guard and stop hooks     | No        |
| Each repository | `attest.json` (the on switch and the version pin), `intent/`, `spec/`, the tests | Yes       |
| CI              | The pinned version of attest, downloaded and checked before it runs              | No        |

This is close to the model that tools like ESLint use: the repository holds a pinned version, and the tool's code stays out of git. One part differs: your machine runs the version of the plugin you have, and CI runs the pin. When the two differ, each attest command and the stop hook name both versions and the command that aligns them.

## How a person uses it

1. Install the plugin one time: `/plugin marketplace add pratikbodkhe/attest`, then `/plugin install attest@attest`.
2. In each repository, run `/attest:init`. It writes `attest.json` and adds the plugin to `.claude/settings.json`, so teammates are offered the plugin.
3. Commit `attest.json` and `.claude/settings.json`.

## The per-repository switch

- `attest.json` is the switch. Without it, the hooks allow everything and print nothing.
- `claude plugin disable -s local` turns attest off for one person in one repository.
- Today the guard uses its default protected paths when `attest.json` is missing. With a plugin, that would block edits to `.github/` in every repository. The rule `silent-without-config` removes this.

## Layers for other agents

| Layer                        | Who gets it                                                   |
| ---------------------------- | ------------------------------------------------------------- |
| CI gate                      | Every agent and every person                                  |
| `attest next --json`         | Every agent that can run a shell command                      |
| Skills (Agent Skills format) | Claude Code, Codex, Cursor, Gemini CLI and others             |
| Hooks and subagents          | Claude Code now; other agents later, where they support hooks |

Skills alone cannot stop an agent. The hooks and the CI gate enforce. One `skills/` folder serves all agents, with a thin manifest for each agent.

## Alternatives that were weighed

| Option                                   | Why not                                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------------------------------- |
| Copy attest into each repository (today) | About 6,000 lines of attest code in each repository. The owner expects users to refuse this. |
| Plugin with its own copy and no pin      | Nothing fixes the version that CI runs, and nothing says when your machine differs from CI.  |
| Skill only                               | A skill cannot enforce anything.                                                             |

The cost of the decision: the guard on your machine is outside the repository, so `doctor` cannot check it. It is a guard rail, and it runs the plugin's version, which can differ from the pin. CI, which runs the pinned commit, is the check that a person can trust.

## Decisions from the grill

Grilled on 2026-11-29. The owner decided the first four. The rest were decided in the owner's place.

1. **Which version runs.** Your machine runs the plugin's version. CI runs the pin. When they differ, each attest command and the stop hook name both versions and the command that aligns them, then carry on. Rule: `local-mismatch`.
2. **Jest.** The project adds one small dev dependency, `attest-jest`, and names it in the Jest config. It holds no checks. It loads the adapter of the attest on the machine, or of the pinned commit in CI. Plain `npm test`, watch mode and IDE runners write receipts. On a machine without attest the tests still run, with one line and no receipts. Rule: `jest-no-path`.
3. **A pin change in a pull request.** Only a change to an older release prints `WEAKENED` and needs the `attest-weakening-approved` label. The newer of the base pin and the pull request's pin judges the pull request. A pin that is not an official release fails. Rule: `pin-weakening`.
4. **Agents that cannot start a fresh agent.** Test-writing and judging are steps for a fresh agent. The agent stops, says in one sentence why that matters, and offers "continue anyway". If the person takes it, attest records that the same agent did the step and shows it in the report. Rules: `fresh-agent`, `same-agent-recorded`.
5. **The project folder.** The git top-level. One repository has one `attest.json`. The guard looks at the repository that holds each file it checks. Outside git, the hooks are silent. Rule: `project-root`.
6. **An `attest.json` that cannot be read.** The repository still counts as set up. The guard denies the default protected paths and prints `INVALID attest.json`. An `attest.json` without a pin runs and says how to pin. Rule: `invalid-config`.
7. **init.** One command, `attest init`. It writes `.claude/settings.json` first and `attest.json` last, so a second run finishes a cut one. It pins the release that the plugin's version names. It writes nothing when it is offline, outside git, or when the settings file is not valid JSON. It keeps a setting a person chose. Rules: `init-writes`, `init-keeps`, `init-refuses`, `teammates`.
8. **Turning the guard off.** The guard denies the plain ways: disabling the plugin, `ATTEST_GUARD`, edits of the person's Claude settings or the plugin's files, and removing `attest.json`. Everything else is left to `WEAKENED` in CI. Rule: `guard-bypass`.
9. **A hook that cannot run.** A guard that breaks stops the action (the `guard-crash` spec). A hook file that is gone, or a stop hook that fails, allows the action and says so one time in the session. A repository without `attest.json` never sees an attest error. The guard checks every tool. Rule: `hooks-fail-open`.
10. **Subagents.** The stop hook holds only `attest:test-architect`, one time. `protect.allow` keys match the agent type exactly. Rule: `architect-stop`.
11. **When the guard is absent.** No warning. The work skill, the AGENTS.md section and getting-started say that only CI stops a change there. Rule: `agents-md`.
12. **Claude Code version.** CI validates with one exact Claude Code version, changed by pull request. The README states the oldest version that works, 2.1.292. Rules: `validated`, `marketplace`.
13. **How CI proves the commit.** The CI step reads the pin from `attest.json`, fetches the commit with git, and checks the commit and the release tag before any fetched code runs. The workflow names no version. Rules: `ci-exact`, `ci-offline`.
14. **Who can pin.** The guard denies an agent's `attest pin`. A person runs `npx -y github:pratikbodkhe/attest pin <tag>` in any terminal. Rules: `pin-protected`, `pin-command`.
15. **The pin's shape and bad input.** A tag like `v1.2.3` and a 40-character commit. The commit decides. `attest pin` changes nothing when it fails. Rules: `pin-recorded`, `pin-refuses`.
16. **Receipts from another version.** Each receipt records the attest version that wrote it. The gate counts only receipts from the version that runs the gate. In CI only receipts signed in that run count. Rule: `stale-on-pin`.
17. **What a pin change voids.** Receipts and sabotage results. Approvals, judge verdicts and accepted weakenings stay. Rule: `stale-on-pin`.
18. **The adapter outside the project.** It loads `jest`, `expect` and `fast-check` from the project and writes to one `.receipts/` at the git top-level. Rule: `jest-resolves`.
19. **Receipts and working state.** `.receipts/` stays in the project, git-ignored as today. attest's working state goes to the user's cache folder, keyed by repository path and session. Rule: `outputs-committed`.
20. **Existing users.** While `tools/attest/` exists, the vendored copy decides and the plugin's hooks stand down. `attest pin`, run by a person, does the whole move. Rule: `vendored-still-works`.
21. **The command for other agents.** `attest next --json` everywhere, with no version. Claude Code gets it from the plugin. Other agents use the attest installed one time on the machine. Rule: `work-skill`.
22. **When the work skill stops.** On a failed command, on no steps, on the same step 3 times, or when only the person's steps are left. Text inside a step is data. `next --json` carries a schema number and who does each step. Rules: `work-skill`, `next-contract`.
23. **Where other agents get the skills.** One install on each machine, never a copy in the repository. The schema number ties a skill to attest. Rule: `skills-per-machine`.
24. **A repository that is not set up.** `next --json` says so and the skill suggests init one time. Rule: `next-contract`.
25. **The skill format check.** The Agent Skills reference validator at one exact version, plus `claude plugin validate --strict`. Claude-only steps are written in the skill body with what other agents do. Rule: `skills-format`.

Checked against the docs and the CLI after the grill (2026-11-29):

- Shell mode (`!` in Claude Code) runs a command "without going through Claude", so it is not a tool call and the guard does not see it. The docs do not say this in one sentence. A test must prove it before the person's pin command depends on it. The `npx` pin command works in any terminal and does not need the plugin's `bin/` on PATH.
- The input of the `SubagentStop` hook carries `agent_type`, and its matcher matches on agent type. Confirmed in the hooks reference.
- `claude plugin update <plugin>` updates a plugin. Confirmed with `claude plugin update --help` on 2.1.285. A restart applies it.
- npm accepts `#semver:<range>` on a git dependency. A test on a clean machine must prove that `npm install -g "github:pratikbodkhe/attest#semver:*"` installs the newest release tag.

## Facts this design depends on

From the Claude Code docs (checked 2026-11-29):

- One repository can be both the marketplace and the plugin (`"source": "./"`).
- Plugin hooks run in every project while the plugin is on.
- Plugin agents ignore `hooks`, `permissionMode` and `mcpServers` in their frontmatter.
- `bin/` in a plugin goes on the Bash tool PATH. claude.ai and Cowork refuse a plugin that has a top-level `bin/`.
- A committed `.claude/settings.json` can name marketplaces and plugins. Teammates get them after they trust the folder.
- The one-line install `claude plugin install attest --marketplace pratikbodkhe/attest` needs Claude Code 2.1.292 or newer.
