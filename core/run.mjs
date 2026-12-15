import { refuse } from './adapter.mjs';
import { isGradle, runGradle } from './junit.mjs';
import { pytestForm, runPytest, unsupported } from './pytest.mjs';
import { runSwift } from './swift.mjs';

const swiftWord = (args) =>
  ['xcrun', 'xcodebuild'].includes(args[0]) ||
  args.some((a) => a.split('/').pop() === 'swift');

/** attest run -- <command>: swift test, pytest, python -m pytest or Gradle. */
export async function run(args) {
  if (args[0] === 'swift' && args[1] === 'test') return runSwift(args);
  if (isGradle(args)) return runGradle(args);
  const form = pytestForm(args);
  if (form) return runPytest(form);
  return refuse(
    swiftWord(args) ? 'attest run supports swift test only' : unsupported(args),
  );
}
