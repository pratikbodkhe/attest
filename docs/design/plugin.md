# Design: attest as a Claude Code plugin

Status: locked by the owner on 2026-11-29. Specs: `spec/features/plugin.json`, `spec/features/pinned-run.json`, `spec/features/portable.json` (all grilling). Request: `intent/plugin/request.md`.

## The decision

attest code lives outside the repository. The project keeps only the files that a person writes or reads.

| Where           | What                                                                             | Committed |
| --------------- | -------------------------------------------------------------------------------- | --------- |
| Your machine    | The attest plugin: the CLI, the agents, the skills, the guard and stop hooks     | No        |
| Each repository | `attest.json` (the on switch and the version pin), `intent/`, `spec/`, the tests | Yes       |
| CI              | The pinned version of attest, downloaded and checked before it runs              | No        |

This is the model that tools like ESLint use: the repository holds a pinned version, and the tool's code stays out of git.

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
| Plugin with its own copy and no pin      | Your machine and CI can run different versions.                                              |
| Skill only                               | A skill cannot enforce anything.                                                             |

The cost of the decision: the guard on your machine is outside the repository, so `doctor` cannot check it. It is a guard rail. CI, which runs the pinned commit, is the check that a person can trust.

## Questions to answer when the specs are grilled

1. **Jest without a path.** Jest configs today name `tools/attest/adapters/jest/...`. Options: an `attest run -- jest` wrapper that adds `--setupFilesAfterEnv` and `--reporters`, or a small package that the project installs. Rule: `jest-no-path`.
2. **How CI proves the commit.** `npx github:pratikbodkhe/attest#<commit>` downloads a tarball without git. The run must still prove which commit it has. Rule: `ci-exact`.
3. **Plugin version and pin differ.** Show both versions and continue, or block? Rule: `local-mismatch`.
4. **Upgrades.** The guard denies an agent's change to the pin. A person runs `attest pin <tag>`. Rule: `pin-protected`.
5. **Plugin agents ignore frontmatter hooks.** The stop hook for test-architect moves to the plugin's `SubagentStop` hook. Rule: `architect-stop`.
6. **Existing users.** Repositories that have `tools/attest/` keep working, and `doctor` shows the move to a pin. Rule: `vendored-still-works`.

## Facts this design depends on

From the Claude Code docs (checked 2026-11-29):

- One repository can be both the marketplace and the plugin (`"source": "./"`).
- Plugin hooks run in every project while the plugin is on.
- Plugin agents ignore `hooks`, `permissionMode` and `mcpServers` in their frontmatter.
- `bin/` in a plugin goes on the Bash tool PATH. claude.ai and Cowork refuse a plugin that has a top-level `bin/`.
- A committed `.claude/settings.json` can name marketplaces and plugins. Teammates get them after they trust the folder.
- The one-line install `claude plugin install attest --marketplace pratikbodkhe/attest` needs Claude Code 2.1.292 or newer.
