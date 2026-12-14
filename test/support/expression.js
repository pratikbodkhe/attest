const contains = (haystack, needle) =>
  Array.isArray(haystack)
    ? haystack.includes(needle)
    : String(haystack).includes(String(needle));

const evaluate = (
  expression,
  { github = {}, needs = {}, cancelled = false },
) => {
  const body = String(expression ?? '')
    .replace(/^\s*\$\{\{/, '')
    .replace(/\}\}\s*$/, '')
    .trim();
  const run = Function(
    'github',
    'needs',
    'cancelled',
    'contains',
    'fromJSON',
    'startsWith',
    'endsWith',
    `return (${body});`,
  );
  return run(
    github,
    needs,
    () => cancelled,
    contains,
    JSON.parse,
    (value, prefix) => String(value).startsWith(prefix),
    (value, suffix) => String(value).endsWith(suffix),
  );
};

module.exports = { evaluate };
