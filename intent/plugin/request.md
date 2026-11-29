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
