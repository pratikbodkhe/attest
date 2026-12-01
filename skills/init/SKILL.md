---
name: init
description: Use when a person asks to set up attest in this repository. Runs the one command attest init, which pins the attest release and offers the plugin to teammates, and makes no other edit.
---

# Set up attest in this repository

Run this one command from anywhere in the repository, and nothing else:

```bash
node "${CLAUDE_PLUGIN_ROOT}/cli.mjs" init
```

Then show the person every line it printed, word for word. Make no other edit: no spec, no test, no change to attest.json or .claude/settings.json. If it exits 1, the line it printed says what the person must do; stop there.
