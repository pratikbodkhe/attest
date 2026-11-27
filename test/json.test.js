const { RECORDER } = require('./support/repo');
const { ALL_IDS, baseSpec, gateRepo, provenBy } = require('./support/gateRepo');

const TITLE = 'last week shows';
const UNIT = `home.test.ts > ${TITLE}`;

describe('the gate as one JSON object for agents', () => {
  let repo;

  beforeEach(() => {
    repo = gateRepo();
    repo.put('home.test.ts', `test('${TITLE}', () => {});\n`, [
      { title: TITLE },
    ]);
    repo.put('lib/streaks.ts', 'export function streaksVisible() {}\n');
  });

  afterEach(() => repo.cleanup());

  const waived = () => {
    const cases = provenBy(ALL_IDS, [UNIT]);
    cases['X:two-writers'] = {
      waiver: { selector: 'lib/streaks.ts#streaksVisible', why: 'read only' },
    };
    return cases;
  };

  it('reports a passing repo with each spec counted, and exits 0 as the lines do', () => {
    repo.writeSpec(baseSpec({ status: 'building', cases: waived() }));
    repo.writeSpec(baseSpec({ feature: 'b' }), 'b.json');
    expect({ lines: repo.run('gate'), json: repo.json('gate') }).toEqual({
      lines: {
        status: 0,
        lines: [
          'b: grilling, 11 cases, 11 without a test',
          'daily-recap: 10 cases covered, 1 waived',
        ],
      },
      json: {
        status: 0,
        body: {
          ok: true,
          problems: [],
          specs: [
            {
              feature: 'b',
              status: 'grilling',
              cases: 11,
              proven: 0,
              waived: 0,
            },
            {
              feature: 'daily-recap',
              status: 'building',
              cases: 11,
              proven: 10,
              waived: 1,
            },
          ],
        },
      },
    });
  });

  it('reports every problem with its code, case and exact line, and exits 1 as the lines do', () => {
    const cases = waived();
    delete cases['R:R1'];
    cases['F:dailyRecap@home:loaded'].tests = [`gone.test.ts > ${TITLE}`];
    repo.writeSpec(baseSpec({ status: 'building', cases }));
    repo.writeSpec(baseSpec({ feature: 'broken', tier: 'T9' }), 'broken.json');
    repo.put(
      'test/sneaky.test.js',
      `test('x', () => {\n  globalThis.${RECORDER}('screen');\n});\n`,
    );
    const invalid =
      'INVALID spec/features/broken.json: tier must be T1, T2, T3 or T4';
    const uncovered = 'UNCOVERED daily-recap R:R1';
    const notRun = `NOT RUN daily-recap F:dailyRecap@home:loaded gone.test.ts > ${TITLE}: run npm test`;
    const forged = 'FORGED RECEIPT test/sneaky.test.js';
    expect({ lines: repo.run('gate'), json: repo.json('gate') }).toEqual({
      lines: { status: 1, lines: [invalid, uncovered, notRun, forged] },
      json: {
        status: 1,
        body: {
          ok: false,
          problems: [
            {
              code: 'INVALID',
              feature: null,
              id: null,
              ref: null,
              line: invalid,
            },
            {
              code: 'UNCOVERED',
              feature: 'daily-recap',
              id: 'R:R1',
              ref: null,
              line: uncovered,
            },
            {
              code: 'NOT RUN',
              feature: 'daily-recap',
              id: 'F:dailyRecap@home:loaded',
              ref: `gone.test.ts > ${TITLE}`,
              line: notRun,
            },
            {
              code: 'FORGED RECEIPT',
              feature: null,
              id: null,
              ref: null,
              line: forged,
            },
          ],
          specs: [
            {
              feature: 'daily-recap',
              status: 'building',
              cases: 11,
              proven: 8,
              waived: 1,
            },
          ],
        },
      },
    });
  });
});
