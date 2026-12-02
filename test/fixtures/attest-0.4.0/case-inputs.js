// caseInputs and sha1Of from core/sabotage.mjs of attest v0.4.0 (a7d6af5), unchanged but for require:
// what that release recorded as a verdict's inputs, which hold no file set for a Swift proof.
const { createHash } = require('crypto');
const { readFileSync } = require('fs');
const { join } = require('path');

const sha1Of = (root, rel) => {
  try {
    return createHash('sha1')
      .update(readFileSync(join(root, rel)))
      .digest('hex');
  } catch {
    return null;
  }
};

function caseInputs(root, c) {
  const {
    feature,
    name,
    file,
    find,
    replace,
    near,
    test,
    testName,
    cmd,
    expect,
    runAll,
  } = c;
  return createHash('sha1')
    .update(
      JSON.stringify({
        case: {
          feature,
          name,
          file,
          find,
          replace,
          near,
          test,
          testName,
          cmd,
          expect,
          runAll,
        },
        code: file ? sha1Of(root, file) : null,
        test: test ? sha1Of(root, test) : null,
      }),
    )
    .digest('hex');
}

module.exports = { caseInputs };
