# Glossary

| Term | Meaning |
|---|---|
| **Case** | One thing that a spec must prove, with an id such as `R:tax`. attest makes the list of cases from the spec. |
| **EARS** | Easy Approach to Requirements Syntax: `WHEN <event> THE <system> SHALL <response>`. [The patterns](how-it-works.md#write-the-rules-in-ears). |
| **Gate** | The check that uses specs and receipts to give pass or fail. |
| **Hostile case** | A case from a list of questions that features often get wrong, for example data that did not load. Its id starts with `X:`. |
| **Intent** | The request, saved as files in `intent/<feature>/`. |
| **Judge** | An AI agent that reads each test and the request, and gives an opinion: does the test check the promise? |
| **Layer** | The level that a test reaches, for example `screen` or `database`. |
| **Person** | The human who decides what to build, approves the spec, accepts a weakening and merges. |
| **Receipt** | A record that the test run writes for each test: the result, the number of checks and the code version. |
| **Sabotage** | A planned break in the code. The named test must fail on it. |
| **Sees** | What the person sees when a case works, in plain words. Tests and the judge use it as the promise. |
| **Spec** | A JSON file that lists what a feature must do: rules, facts, dependencies and writes. |
| **Tier** | `T1` to `T4`. The tier sets the depth of the checks for a spec. |
| **Vendored copy** | The copy of attest in `tools/attest/`. `doctor` compares it with its tag. |
| **Weakening** | A change that makes a check easier to pass. `gate --base` finds it. |
