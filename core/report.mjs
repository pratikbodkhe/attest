import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { approvalProblems, readApproval } from './approval.mjs';
import { loadAxes } from './config.mjs';
import { gate } from './gate.mjs';
import { caseText, judgeTasks, quotesOf, sameAgentLines } from './judge.mjs';
import { intentProblems, requestOf } from './intent.mjs';
import { isJestRef, lookup } from './proof.mjs';
import receipts from './receipts.cjs';
import { linkedSpec } from './ids.mjs';
import { generateIds } from './spec.mjs';
import { inside } from './util.mjs';

// attest report: one page per feature for the person who asked for it. For every case it puts
// side by side what they asked (their own words), what they were promised they would see, what
// the tests saw (pass or fail, and the evidence they recorded), and what the test judge said.
// Code builds the page from the same files the gate reads; nothing on it is written by a model
// except the judge's reasons, which are labelled as such.

const esc = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );

const STATUS = {
  'not-run': 'not run since the last change',
  missing: 'no such test ran',
  ambiguous: 'more than one test has this name',
  skipped: 'skipped',
  'no-assertion': 'passed without checking anything',
  outside: 'outside the repo',
};

function testState(ctx, ref) {
  if (!isJestRef(ref))
    return { ok: false, text: 'a file proof, not a test run' };
  if (!ctx.receipts) return { ok: false, text: 'no test run yet' };
  const found = lookup(ctx, ref);
  if (found.problem === 'skipped' && found.test?.status === 'failed')
    return { ok: false, text: 'failed', test: found.test };
  if (found.problem)
    return {
      ok: false,
      text: STATUS[found.problem] ?? found.problem,
      test: found.test,
    };
  return {
    ok: true,
    text:
      found.test.assertions === null
        ? 'passed'
        : `passed, ${found.test.assertions} check${found.test.assertions === 1 ? '' : 's'}`,
    test: found.test,
  };
}

const image = (root, rel) => {
  const full = inside(join(root, '.receipts'), rel);
  return full && existsSync(full)
    ? `data:image/png;base64,${readFileSync(full).toString('base64')}`
    : null;
};

/** The report's facts, as data: also what --json prints. */
export function reportData(ctx, spec, rel) {
  const { root } = ctx;
  ctx.receipts = receipts.loadReceipts(root);
  if (ctx.receipts) ctx.tree = receipts.treeOf(root, ctx.config.tree);
  const axes = loadAxes(ctx);
  const linked = linkedSpec(ctx, spec, rel).spec;
  const judged = new Map(judgeTasks(ctx, linked).map((t) => [t.id, t]));
  const sameAgent = sameAgentLines(root, spec.feature);
  const problems = gate(ctx, false).entries.filter(
    (e) => (e.code || e.ref) && e.feature === spec.feature,
  );
  // The gate asks nothing of a spec still being grilled, but its report never hides unquoted text.
  if (!problems.some((p) => p.code === 'UNQUOTED'))
    problems.push(
      ...intentProblems(root, spec).filter((p) => p.code === 'UNQUOTED'),
    );
  const request = requestOf(root, spec);
  const out = (spec.intent?.quotes ?? []).filter((q) => q.out);
  let approval = null;
  let changedSince;
  try {
    approval = readApproval(root, spec.feature) ?? null;
    if (approval && approvalProblems(root, spec).length) {
      changedSince = { by: approval.by, at: approval.at };
      approval = null;
    }
  } catch {}
  const cases = generateIds(spec, axes).map((id) => {
    const entry = linked.cases?.[id] ?? {};
    const tests = (entry.tests ?? []).map((ref) => {
      const state = testState(ctx, ref);
      const unproven =
        state.ok &&
        problems.some(
          (p) =>
            p.id === id && p.ref === ref && p.line.startsWith('UNVERIFIED '),
        );
      return {
        ref,
        ok: state.ok && !unproven,
        status: unproven
          ? 'passed, but not shown to fail when broken'
          : state.text,
        evidence: (state.test?.evidence ?? []).map((e) =>
          e.image ? { label: e.label, image: image(root, e.image) } : e,
        ),
      };
    });
    const verdict = judged.get(id);
    return {
      id,
      asks: caseText(spec, axes, id) ?? id,
      quotes: quotesOf(spec, id),
      sees: entry.sees ?? null,
      waiver: entry.waiver ?? null,
      tests,
      judge: verdict ? { state: verdict.state, reason: verdict.reason } : null,
      problems: problems.filter((p) => p.id === id).map((p) => p.line),
    };
  });
  return {
    feature: spec.feature,
    status: spec.status,
    sources: spec.intent?.sources ?? [],
    ...(spec.intent && {
      request: {
        quoted: request.quoted,
        total: request.total,
        unread: request.unread,
      },
    }),
    out: out.filter((q) => !q.background),
    background: out.filter((q) => q.background),
    approval: approval ? { by: approval.by, at: approval.at } : null,
    ...(changedSince && { changedSince }),
    problems: problems.filter((p) => !p.id).map((p) => p.line),
    cases,
    ...(sameAgent.length && { sameAgent }),
  };
}

const verdictText = {
  match: 'the test checks what you were promised',
  partial: 'the test checks only part of it',
  mismatch: 'the test does not check it',
  missing: 'not judged yet',
  stale: 'the test or promise changed since it was judged',
};

export function reportHtml(data) {
  const proven = data.cases.filter(
    (c) =>
      c.waiver ||
      (c.tests.length && c.tests.every((t) => t.ok) && !c.problems.length),
  ).length;
  const matched = data.cases.filter((c) => c.judge?.state === 'match').length;
  const judgedCount = data.cases.filter((c) => c.judge).length;
  const gateOk =
    !data.problems.length && data.cases.every((c) => !c.problems.length);
  // Tests passing is not enough for the person: a judged test that misses part of its promise
  // (or was never judged) means it is not yet shown to check what they were promised.
  const doubts = data.cases.filter(
    (c) => c.judge && c.judge.state !== 'match',
  ).length;
  const unread = data.request?.unread ?? [];
  const headline = !gateOk
    ? { text: 'Not proven yet', cls: 'bad' }
    : doubts
      ? {
          text: `Tests pass; the judge has doubts about ${doubts}`,
          cls: 'warn',
        }
      : unread.length
        ? { text: 'Proven, except files attest cannot read', cls: 'warn' }
        : { text: 'Proven', cls: 'ok' };
  const list = (title, quotes) =>
    quotes.length
      ? `<div class="row"><h4>${title}</h4><ul>${quotes.map((q) => `<li><em>${esc(q.text)}</em>: ${esc(q.out)}</li>`).join('')}</ul></div>`
      : '';
  const card = (c) => {
    const passed =
      c.waiver ||
      (c.tests.length && c.tests.every((t) => t.ok) && !c.problems.length);
    return `<article class="case ${passed ? 'pass' : 'fail'}">
  <header><span class="mark">${passed ? '✓' : '✗'}</span><code>${esc(c.id)}</code><span class="asks">${esc(c.asks)}</span></header>
  ${c.quotes.length ? `<div class="row"><h4>You asked</h4>${c.quotes.map((q) => `<blockquote>${esc(q)}</blockquote>`).join('')}</div>` : ''}
  <div class="row"><h4>You were promised</h4><p>${c.sees ? esc(c.sees) : '<em>nothing written</em>'}</p></div>
  <div class="row"><h4>What the tests saw</h4>${
    c.waiver
      ? `<p>Waived: ${esc(c.waiver.why ?? '')}</p>`
      : c.tests.length
        ? c.tests
            .map(
              (t) =>
                `<div class="test ${t.ok ? 'ok' : 'bad'}"><div class="ref"><span>${t.ok ? '✓' : '✗'}</span> ${esc(t.ref.split(' > ').slice(1).join(' › ') || t.ref)} <small>${esc(t.status)}</small></div>${
                  t.evidence.length
                    ? `<dl>${t.evidence
                        .map((e) =>
                          e.image
                            ? `<dt>${esc(e.label)}</dt><dd><img alt="${esc(e.label)}" src="${e.image}"></dd>`
                            : `<dt>${esc(e.label)}</dt><dd><code>${esc(e.text)}</code></dd>`,
                        )
                        .join('')}</dl>`
                    : ''
                }</div>`,
            )
            .join('')
        : '<p><em>no test yet</em></p>'
  }</div>
  ${c.judge ? `<div class="row"><h4>Test judge</h4><p class="judge ${esc(c.judge.state)}"><strong>${esc(c.judge.state)}</strong>: ${esc(verdictText[c.judge.state] ?? '')}${c.judge.reason ? `<br><span class="reason">${esc(c.judge.reason)}</span>` : ''}</p></div>` : ''}
  ${c.problems.length ? `<div class="row"><h4>Gate</h4>${c.problems.map((p) => `<p class="problem">${esc(p)}</p>`).join('')}</div>` : ''}
</article>`;
  };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(data.feature)} proof</title>
<style>
:root{--bg:#fbfaf7;--fg:#1f2328;--muted:#5d6670;--card:#fff;--line:#e3e0d8;--ok:#1a7f37;--bad:#c4321a;--warn:#9a6700;--quote:#f3f0e8}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#15171a;--fg:#e8e6e1;--muted:#a1a7ad;--card:#1e2125;--line:#33373c;--ok:#4ac26b;--bad:#ff7b6b;--warn:#d4a72c;--quote:#262a2f;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#15171a;--fg:#e8e6e1;--muted:#a1a7ad;--card:#1e2125;--line:#33373c;--ok:#4ac26b;--bad:#ff7b6b;--warn:#d4a72c;--quote:#262a2f;color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding-block:24px 64px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
h1{font-size:1.6rem;margin:0 0 4px}h4{margin:0 0 4px;font-size:.78rem;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
.summary{display:flex;flex-wrap:wrap;gap:12px;margin:16px 0 24px}.stat{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:150px}
.stat b{display:block;font-size:1.3rem}.verdict{font-weight:600}.verdict.ok{color:var(--ok)}.verdict.bad{color:var(--bad)}.verdict.warn{color:var(--warn)}
.case{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--ok);border-radius:10px;padding:14px 16px;margin:0 0 14px}
.case.fail{border-left-color:var(--bad)}.case header{display:flex;flex-wrap:wrap;gap:8px;align-items:baseline;margin-bottom:8px}
.mark{font-weight:700}.pass .mark{color:var(--ok)}.fail .mark{color:var(--bad)}.asks{flex:1 1 300px}
.row{margin:10px 0}blockquote{margin:4px 0;padding:6px 10px;background:var(--quote);border-radius:6px;font-style:italic}
.test{border-top:1px dashed var(--line);padding:6px 0}.test .ref span{font-weight:700}.test.ok .ref span{color:var(--ok)}.test.bad .ref span{color:var(--bad)}
small{color:var(--muted)}dl{margin:6px 0 0;display:grid;grid-template-columns:minmax(90px,auto) 1fr;gap:4px 10px}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
img{max-width:100%;border:1px solid var(--line);border-radius:6px}code{font-size:.9em}
.judge.match strong{color:var(--ok)}.judge.partial strong,.judge.stale strong,.judge.missing strong{color:var(--warn)}.judge.mismatch strong{color:var(--bad)}
.reason{color:var(--muted)}.problem{color:var(--bad);font-family:ui-monospace,monospace;font-size:.85em;margin:2px 0}
ul{margin:4px 0 0;padding-left:18px}
</style></head><body><main>
<h1>${esc(data.feature)}</h1>
<p>Spec ${esc(data.status)}${data.approval ? `, approved by ${esc(data.approval.by)} on ${esc(data.approval.at.slice(0, 10))}` : data.changedSince ? `, <strong>changed since ${esc(data.changedSince.by)} approved it on ${esc(data.changedSince.at.slice(0, 10))}</strong>` : ', <strong>not approved</strong>'}${data.sources.length ? ` · asked for in ${data.sources.map((s) => `<code>${esc(s)}</code>`).join(', ')}` : ''}</p>
<div class="summary">
<div class="stat"><span>Verdict</span><b class="verdict ${headline.cls}">${esc(headline.text)}</b></div>
<div class="stat"><span>Cases proven</span><b>${proven} of ${data.cases.length}</b></div>
<div class="stat"><span>Judge: test checks the promise</span><b>${matched} of ${judgedCount}</b></div>
${data.request?.total ? `<div class="stat"><span>Request quoted</span><b>${data.request.quoted} of ${data.request.total} sentences</b></div>\n` : ''}</div>
${unread.length ? `<p>attest cannot read ${unread.map((s) => `<code>${esc(s)}</code>`).join(', ')}. Compare ${unread.length > 1 ? 'them' : 'it'} with the spec yourself.</p>\n` : ''}${data.problems.length ? `<div class="row"><h4>Gate</h4>${data.problems.map((p) => `<p class="problem">${esc(p)}</p>`).join('')}</div>` : ''}${data.sameAgent ? `<div class="row"><h4>Done without a fresh agent</h4>${data.sameAgent.map((l) => `<p>${esc(l)}</p>`).join('')}</div>` : ''}
${data.cases.map(card).join('\n')}
${[list('Left out on purpose', data.out), list('Not part of the request', data.background)].filter(Boolean).join('\n')}
<p><small>Built by attest from the spec, the test receipts and the judge's verdicts. Pass or fail is decided by code; only the judge's reasons are written by a model.</small></p>
</main></body></html>
`;
}

export function writeReport(ctx, spec, out, rel) {
  const data = reportData(ctx, spec, rel);
  const file =
    out ?? join(ctx.root, '.receipts', 'report', `${spec.feature}.html`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, reportHtml(data));
  return { data, file };
}
