# What the owner asked for (from the session that designed the Claude Code plugin)

The proposal the owner chose to start with:

> Package the agents, the skill and the hooks as a Claude Code plugin, so install is one marketplace command

> start the Claude Code plugin work. gather information first.

On a design that commits a copy of attest into each repository:

> People would not like some other code in their repo, is what I feel, though its output like intent and rules should be commited. I am not able to decide. How other plugins work? I dont see their code in my repo

The shape the owner asked for:

> Hmm. any way to make it claude global config and keep the repo relevant files in the repo? winwin on local and CI.
> attest code lives outside repo known to global claude with per repo enable toggle, intent and tests in the repo (along with other relevant files)

On other coding agents:

> I am ok to lock. just one thing to confirm, is it compatible with other coding agents? like skills? Or should be package it as skill?

The answer the owner accepted: the skills are the shared part (the Agent Skills format), and each agent gets a thin manifest. Hooks and subagents are Claude Code extras for now.

## Answers from the spec grill (2026-11-29)

When the plugin's version differs from a repository's pin, which attest runs on the person's machine? Chosen:

- The plugin's version

How does a project's Jest connect to attest with no attest folder in the repository? Chosen:

- Tiny dev dependency

Does a pull request that changes the pinned version need the approval label? Chosen:

- Only a downgrade

On a coding agent that cannot start a separate helper agent, may the same agent write and judge the tests? Answer:

> No, hand off but explain why it is important. If the user allows it, give a continue anyway options and allow it.
