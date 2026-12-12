# What the owner asked for (ATT-057)

From the owner's backlog.

Title:

> attest gate from a subfolder judges no specs and can pass with nothing checked

Description:

> attest gate run from a subfolder of a repository returns specs: [] instead of the top-level verdict, so a person or agent who runs it below the root can see a pass with nothing checked. A gate behaviour in any checkout, not only an npm install. Design change to the gate spec (likely: every command finds the repository root, or refuses outside it).

Acceptance criteria:

> attest gate run from any subfolder gives the same verdict and exit code as from the repository root, or refuses with a line naming the root

> no command reports a pass when it found no attest.json

Owner decided on 2026-12-11 (his words):

> the project is always the git top folder; attest.json stays optional; a package with its own setup passes --root

Restated by the agent that put the question to the owner (not his words):

> whatever folder attest is run from inside a repository, it treats the git top folder as the project unless --root is given

Decided for the owner by the delegated approver on 2026-12-11 (not the owner's words):

> File arguments are read from the top folder, so a spec path works from anywhere and a path that leaves the top folder fails closed.

> docs/commands.md says: attest treats the top folder of the git repository as the project, from any folder inside it. A package with its own attest.json passes `--root <folder>`. Outside a git repository the current folder is the project.

> The example's own instructions run with `--root .` from examples/split-bill.

> Out of scope: the plugin hooks pass --root with the Claude project folder, so a session opened in a subfolder still judges that subfolder. The plugin draft's R:project-root covers that.

So these are not built: refusing to run below the top folder, and failing a command because no attest.json was found. Outside a git repository nothing changes.

## Today (checked on 2026-12-11, origin/main 7f0bcbb)

A git repository `repo` whose top folder holds `attest.json` `{}` and `spec/features/demo.json` (feature demo, tier T3, status done, one rule `works`, no cases). Each command ran as `node <checkout>/cli.mjs <command>` from the folder named.

| Folder               | Command                           | Exit | Output                                                               |
| -------------------- | --------------------------------- | ---- | -------------------------------------------------------------------- |
| repo                 | `gate`                            | 1    | `UNCOVERED demo R:works`, then one UNCOVERED line for each of 7 axes |
| repo/src/deep        | `gate`                            | 0    | `no specs in spec/features`                                          |
| repo/src/deep        | `gate --json`                     | 0    | `{"ok":true,"problems":[],"specs":[]}`                               |
| repo/src/deep        | `gate --merge`                    | 1    | `NO SPECS: a merge needs at least one spec in spec/features`         |
| repo/src/deep        | `gate --root ../..`               | 1    | the same 8 UNCOVERED lines as from repo                              |
| repo/src/deep        | `next --json`                     | 0    | `{"steps":[]}`                                                       |
| repo/src/deep        | `judge --json`                    | 0    | `{"tasks":[]}`                                                       |
| repo/src/deep        | `sabotage --check`                | 0    | `checked 0 cases in 0 features`                                      |
| repo/src/deep        | `cases spec/features/demo.json`   | 1    | `INVALID spec/features/demo.json: not found`                         |
| repo/packages/web    | `gate` (own attest.json and spec) | 1    | the web spec's UNCOVERED lines, never demo's                         |
| a folder with no git | `gate`                            | 0    | `no specs in spec/features`                                          |
| a folder with no git | `collect`                         | 1    | `INVALID <folder>: not a git repository`                             |

Every command except `init` and `run` takes the working folder, or the folder `--root` names, as the project (`cli.mjs`: `realpathSync(resolve(option('--root') ?? process.cwd()))`). `init`, `attest run -- pytest` and `attest run -- swift test` already use the git top folder.
