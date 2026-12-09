# What the owner asked for (ATT-017)

The backlog ticket:

> Agent eval harness that proves agents follow the attest skills

The owner's words on handing off (intent/plugin/request.md):

> No, hand off but explain why it is important. If the user allows it, give a continue anyway options and allow it.

The behaviours under eval are the approved cases R:work-skill, R:fresh-agent, R:same-agent-recorded and X:hostile-input of spec/features/portable.json.

The standing rule for every eval attest ships (the owner's global instructions):

> an eval suite per prompt that gates the PR (deterministic assertions first, N-of-M judge thresholds, never 100%)
