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

## The evals package (2026-12-18)

Asked where the evals should live (their own package, kept in attest, or dropped), the owner chose:

> Own package

and asked:

> If someone else wants to run the evals then? Should they clone another one?

The answer he was given (not his words): no second clone. The eval runner stays in the attest repository under `packages/attest-evals` and is published to npm as its own package; `attest eval` keeps working by handing off to it, and an attest installed from npm without it says which package to install. An attest-cli and attest-evals of different versions are kept apart by the peer pin alone; anything past that is out of scope.

Decided for the owner by the delegated approver on 2026-12-18 after a security review (not the owner's words): the eval runner holds the eval key, so an attest installed from npm takes attest-evals only from beside its own install, never from the project being evaluated, and the runner loads only attest's own code, never a `core/` folder of that project.

## Out of scope

Decided for the owner by the delegated approver on 2026-12-10 (not the owner's words):

> Publishing to the npm registry is not part of this story. It is an outward step the owner takes himself with his own npm login (`npm publish`). The tests prove the package by packing it locally with `npm pack` and installing that tarball into an empty folder, so no test publishes and no test needs the network.

> The pin hints stay on the github form for now. An npm-installed Jest setup that replaces attest-jest is a separate story.
