## What changes

<!-- One or two sentences: what a person using attest will notice. -->

## Spec

<!-- Which spec and cases this touches, e.g. spec/features/gate.json R:merge-strict. New rule? Changed `sees`? -->

## Checklist

- [ ] Tests come first and name what a person sees; each one is in the `tests` of the case it proves
- [ ] `npm test` passes (jest and the gate)
- [ ] `node cli.mjs sabotage` catches every case, if I touched mapped code
- [ ] `node cli.mjs gate --merge` passes
- [ ] `node cli.mjs gate --base origin/main` prints no new `WEAKENED` line, or each one is in `spec/weakened.json` with a true reason
- [ ] Docs in `docs/` updated if behaviour or output changed
