# What the owner asked for (ATT-043, from the owner's backlog)

The ticket, as the owner wrote it in his backlog:

> Publish attest to npm: installability unblocked

> npx github:pratikbodkhe/attest is a credibility barrier; the blocker is "private": true in package.json.

Acceptance criteria, as written in the ticket:

> package.json private flag removed; files list reviewed so only the intended surface publishes

> published package installs via npx attest and runs a full gate with no repo-local checkout

> version scheme aligned with the plugin marketplace pin (ATT-003 contract still holds)

> README's install section lists npm first, github pin still documented (extends ATT-015)

## The package name (2026-12-10)

The name `attest` is already taken on npm by another package, so `npx attest` would fetch that package, not this one. On hearing that, the owner said in chat:

> ours is indeed a cli, so attest-cli makes sense

So the npm package is named `attest-cli`, and the command it installs stays `attest` (the bin name). A person with no install runs `npx attest-cli <command>`; in a project where attest-cli is installed, `npx attest <command>` runs it.

## Out of scope

Decided for the owner by the delegated approver on 2026-12-10 (not the owner's words):

> Publishing to the npm registry is not part of this story. It is an outward step the owner takes himself with his own npm login (`npm publish`). The tests prove the package by packing it locally with `npm pack` and installing that tarball into an empty folder, so no test publishes and no test needs the network.

> The pin hints stay on the github form for now. An npm-installed Jest setup that replaces attest-jest is a separate story.
