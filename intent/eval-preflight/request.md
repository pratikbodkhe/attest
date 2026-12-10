# What was asked for (ATT-060)

Decided for the owner by the delegated approver on 2026-12-10 (not the owner's words):

> before attest eval starts any agent, refuse to run when something outside attest's control would load into the agent and be graded with it.

> exiting before any agent starts, with no partial results written.

> Keep it the leanest that closes the gap

What Claude Code loads whatever the eval agent's flags say, from its docs read on 2026-12-10. The agent SDK features page says endpoint-managed policy, such as a:

> managed settings file, loads from the host.

The managed settings page names, on macOS in `/Library/Application Support/ClaudeCode/` and on Linux in `/etc/claude-code/`:

> `managed-settings.json`, an optional `managed-settings.d/` directory, and `managed-mcp.json` in the system directory

The memory page says CLAUDE.md and CLAUDE.local.md:

> files in the directory hierarchy above the working directory are loaded at launch
