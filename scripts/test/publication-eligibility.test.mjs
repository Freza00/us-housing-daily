import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { dailyPublicationEligibility, prepareCandidates, selectItems, validateWriting, DAILY_BACKLOG_MAX_AGE_MS } from '../lib/editorial.mjs';
import { sourceLower, stageCapture, finishCapture, stageSupplement } from '../lib/collection-checkpoint.mjs';
import { runPipeline } from '../lib/pipeline.mjs';
import { sample, sandbox, fakeClient, modelDecision } from './helpers.mjs';

const lower = Date.parse('2026-10-28T21:00:00Z'), upper = lower + 86400000;
const window = { lower, upper };
const health = { id: 'a', status: 'ok', articles: 1, undated: 0, coverage: window };
const entry = (id, date, extra = {}) => ({ ...sample(id, date), source_id: 'a', source_family: 'a', ...extra });

test('a newly found old article remains raw but cannot enter this or a retried daily', () => {
  const old = entry('old', Date.parse('2026-05-14T05:01:30Z'), { first_seen_at: upper + 1000, is_research: true });
  const staged = stageCapture({ initialized_sources: ['a'], source_upper: { a: lower } }, [{ id: 'a' }], [{ items: [old], health }], window);
  assert.equal(staged.capture.items[0].id, old.id);
  assert.equal(staged.capture.items[0].late_discovery, true);
  assert.equal(staged.capture.items[0].acquisition_window, null);
  for (const items of [staged.capture.items, stageCapture(staged.checkpoint, [{ id: 'a' }], [], window, staged.capture).capture.items]) {
    const result = dailyPublicationEligibility(items, window);
    assert.equal(result.eligible.length, 0);
    assert.equal(result.excluded[0].reason, 'outside_publication_window');
  }
});

test('verified source backlog and writer-failed captures survive within seven days and expire past seven days', () => {
  const withinLower = upper - 5 * 86400000;
  const freshBacklog = entry('delayed-research-5d', withinLower + 1000);
  const staged = stageCapture({ source_upper: { a: withinLower } }, [{ id: 'a' }], [{ items: [freshBacklog], health }], window);
  assert.deepEqual(staged.capture.items[0].acquisition_window, { lower: withinLower, upper });
  assert.deepEqual(dailyPublicationEligibility(staged.checkpoint.pending.items, window).eligible.map(x => x.id), [freshBacklog.id]);
  // Still eligible on the next day (6 days old), then expired past 7 days (8 days old).
  const day6 = { lower: upper, upper: upper + 86400000 };
  assert.deepEqual(dailyPublicationEligibility(staged.checkpoint.pending.items, day6).eligible.map(x => x.id), [freshBacklog.id]);
  const day8 = { lower: upper + 2 * 86400000, upper: upper + 3 * 86400000 };
  const expired = dailyPublicationEligibility(staged.checkpoint.pending.items, day8);
  assert.equal(expired.eligible.length, 0);
  assert.equal(expired.excluded[0].reason, 'backlog_expired');

  // A 30-day-old dead source floor is clamped to 7 days so pagination can certify coverage and advance source_upper.
  const staleFloor = upper - 30 * 86400000;
  const clamped = sourceLower({ source_floor: { a: staleFloor } }, 'a', lower, { maxLookbackMs: DAILY_BACKLOG_MAX_AGE_MS, upper });
  assert.equal(clamped, upper - DAILY_BACKLOG_MAX_AGE_MS);
  const advanced = stageCapture(
    { source_floor: { a: staleFloor } },
    [{ id: 'a' }],
    [{ items: [freshBacklog], health: { ...health, coverage: { lower: clamped, upper } } }],
    window
  );
  assert.equal(advanced.checkpoint.source_upper.a, upper);
});

test('backlog prioritization favors current-window stories and ranks 7-day backlog by importance', () => {
  const freshItem = entry('fresh-routine', lower + 3600000, { source_id: 's1', source_family: 's1', source_weight: 5, title: 'Local housing listings steady this week' });
  const hiBacklog = entry('backlog-research', lower - 2 * 86400000, { source_id: 's2', source_family: 's2', source_weight: 9, is_research: true, late_discovery: true, title: 'National institutional multifamily cap rate survey' });
  const loBacklog = entry('backlog-routine', lower - 2 * 86400000, { source_id: 's3', source_family: 's3', source_weight: 4, late_discovery: true, title: 'Minor neighborhood open house note' });
  const candWindow = { lower: lower - 3 * 86400000, upper };
  const prepared = prepareCandidates([loBacklog, hiBacklog, freshItem], candWindow, [], 3, { currentWindowLower: lower });
  assert.deepEqual(prepared.candidates.map(x => x.id), ['fresh-routine', 'backlog-research', 'backlog-routine']);

  // In selectItems: importance wins (4-star backlog beats 3-star fresh/backlog), and fresh beats backlog at equal importance.
  const selItems = [
    { ...entry('fresh-4', lower + 1000, { source_id: 'f1', source_family: 'f1' }), score: 10 },
    { ...entry('late-4', lower - 2 * 86400000, { source_id: 'f2', source_family: 'f2', late_discovery: true }), score: 20 },
    { ...entry('fresh-3', lower + 2000, { source_id: 'f3', source_family: 'f3' }), score: 10 },
    { ...entry('late-3', lower - 2 * 86400000, { source_id: 'f4', source_family: 'f4', late_discovery: true }), score: 20 },
    { ...entry('late-5', lower - 3 * 86400000, { source_id: 'f5', source_family: 'f5', late_discovery: true }), score: 15 }
  ];
  const dec = (id, importance) => ({ id, keep: true, importance, section: 'national', tags: ['housing', 'national'], duplicate_of: null, reason: 'ok' });
  const selected = selectItems(selItems, [
    dec('fresh-4', 4), dec('late-4', 4), dec('fresh-3', 3), dec('late-3', 3), dec('late-5', 5)
  ], { limit: 4, windowLower: lower, windowUpper: upper });
  assert.deepEqual(selected.items.map(x => x.id), ['late-5', 'fresh-4', 'late-4', 'fresh-3']);
});

test('post-cutoff raw becomes eligible next day and remains recoverable after that writer fails', () => {
  const future = entry('post-cutoff', upper + 1000);
  const first = stageCapture({}, [{ id: 'a' }], [{ items: [future], health }], window);
  assert.equal(dailyPublicationEligibility(first.checkpoint.pending.items, window).eligible.length, 0);
  const nextWindow = { lower: upper, upper: upper + 86400000 };
  const next = stageCapture(finishCapture(first.checkpoint, upper), [{ id: 'a' }], [], nextWindow);
  assert.equal(dailyPublicationEligibility(next.capture.items, nextWindow).eligible.length, 1);
  assert.equal(dailyPublicationEligibility(next.checkpoint.pending.items, { lower: nextWindow.upper, upper: nextWindow.upper + 86400000 }).eligible.length, 1);
});

test('weekly and monthly audits cannot authorize old pending material previously denied daily eligibility', () => {
  const old = entry('denied-old', lower - 3 * 86400000);
  const initial = stageCapture({ initialized_sources: ['a'], source_upper: { a: lower } }, [{ id: 'a' }], [{ items: [old], health }], window).checkpoint;
  assert.equal(initial.pending.items[0].acquisition_window, null);
  for (const days of [7, 31]) {
    const audit = stageSupplement(initial, [{ id: 'a' }], [], { lower: lower - days * 86400000, upper });
    assert.equal(audit.pending.items[0].acquisition_window, null);
    assert.equal(dailyPublicationEligibility(audit.pending.items, window).eligible.length, 0);
    assert.deepEqual(audit.source_upper, initial.source_upper);
  }
});

test('legacy raw snapshots attest backlog but expanded pending envelopes and update flags do not', () => {
  const old = entry('legacy', lower - 3600000);
  const late = entry('late', lower - 90 * 86400000, { late_discovery: true });
  const snapshots = [{ window: { lower: lower - 86400000, upper: lower }, items: [old, late] }];
  const result = dailyPublicationEligibility([old, late], window, snapshots);
  assert.deepEqual(result.eligible.map(x => x.id), [old.id]);
  assert.equal(dailyPublicationEligibility([old], window).eligible.length, 0);
  const changed = { ...result.eligible[0], changed_without_new_date: true };
  assert.equal(dailyPublicationEligibility([changed], window).excluded[0].reason, 'unverified_update');
  assert.equal(dailyPublicationEligibility([{ ...late, acquisition_window: null }], window, [{ window: { lower: 0, upper }, items: [late] }]).eligible.length, 0);
});

test('old material cannot consume candidate slots and insufficient evidence cannot reach the model', () => {
  const recent = entry('recent', lower + 1000), old = entry('old', lower - 90 * 86400000, { source_weight: 100 });
  const weak = entry('headline-only', lower + 2000, { evidence_status: 'insufficient' });
  const qualified = dailyPublicationEligibility([old, recent, weak], window);
  assert.deepEqual(prepareCandidates(qualified.eligible, window, [], 1).candidates.map(x => x.id), [recent.id]);
  assert.equal(qualified.excluded.find(x => x.id === weak.id).reason, 'insufficient_evidence');
});

test('live pipeline retains stale raw and sends only current evidence to editor', async t => {
  const root = await sandbox(t);
  await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: [{ id: 'a' }] }));
  await fs.writeFile(path.join(root, 'state/collection-checkpoint.json'), JSON.stringify({ source_upper: { a: lower }, initialized_sources: ['a'] }));
  const old = entry('stale', lower - 168 * 86400000), recent = entry('recent', lower + 1000);
  const collector = { cache: {}, collect: async () => [{ items: [old, recent], health }], enrich: async items => items };
  const env = { PUBLISH_NOW: '2026-10-30T00:30:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
  const output = await runPipeline('daily', { root, env, collector, client: fakeClient() });
  assert.deepEqual(output.items.map(x => x.id), [recent.id]);
  assert.equal(output._diagnostics.publication_exclusions.find(x => x.id === old.id).reason, 'outside_publication_window');
  const raw = JSON.parse(await fs.readFile(path.join(root, 'state/snapshots/2026-10-30.json')));
  assert.ok(raw.items.some(x => x.id === old.id));
  assert.deepEqual(output.window.lower, lower);
});

function recoveredResearchClient() {
  const client = fakeClient();
  const answer = client.call;
  client.call = (system, user, options) => {
    if (options.label !== 'editor') return answer(system, user, options);
    const rows = JSON.parse(user);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.new_fact_required, true);
    const ref = row.new_fact_options.find(option => option.text.includes('housing sales rose 5%'));
    assert.ok(ref, 'The original research finding should be an eligible increment');
    return options.validate({ decisions: [modelDecision(row.id, {
      new_fact_evidence_id: ref.id, new_fact_zh: '研究显示销售增长 5%'
    })] });
  };
  return client;
}

test('a daily writer failure can resume its qualified backlog on the next workday', async t => {
  const root = await sandbox(t);
  await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: [{ id: 'a' }] }));
  await fs.writeFile(path.join(root, 'state/collection-checkpoint.json'), JSON.stringify({ source_upper: { a: lower }, initialized_sources: ['a'] }));
  const recent = entry('saved-friday', lower + 1000), old = entry('stale', lower - 168 * 86400000);
  const collector = { cache: {}, collect: async () => [{ items: [recent, old], health }], enrich: async items => items };
  const env = { PUBLISH_NOW: '2026-10-30T00:30:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
  await assert.rejects(runPipeline('daily', { root, env, collector, client: fakeClient({ failWriter: true }) }), /Writer failed/);
  const output = await runPipeline('daily', { root, env: { ...env, PUBLISH_NOW: '2026-11-02T00:30:00Z' }, collector: { ...collector, collect: async () => [] }, client: recoveredResearchClient() });
  assert.deepEqual(output.items.map(x => x.id), [recent.id]);
  assert.ok(output.items[0].late_discovery);
  assert.match(output.items[0].daily_fact.evidence, /housing sales rose 5%/);
  assert.equal(output._diagnostics.publication_exclusions.find(x => x.id === old.id).reason, 'outside_publication_window');
});

test('legacy checkpoint resumes only backlog attested by a raw dated snapshot', async t => {
  const root = await sandbox(t), old = entry('legacy-valid', lower - 3600000), stale = entry('legacy-stale', lower - 168 * 86400000);
  await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: [{ id: 'a' }] }));
  const capture = { provenance: 'live', window: { lower: lower - 86400000, upper: lower }, items: [old, stale], source_health: [] };
  await fs.mkdir(path.join(root, 'state/snapshots'));
  await fs.writeFile(path.join(root, 'state/snapshots/2026-10-29.json'), JSON.stringify(capture));
  await fs.writeFile(path.join(root, 'state/collection-checkpoint.json'), JSON.stringify({ daily_upper: lower, pending: { ...capture, cutoff_upper: lower, window: { lower: stale.published_at, upper: lower } } }));
  const env = { PUBLISH_NOW: '2026-10-30T00:30:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
  const collector = { cache: {}, collect: async () => [], enrich: async items => items };
  const output = await runPipeline('daily', { root, env, collector, client: recoveredResearchClient() });
  assert.deepEqual(output.items.map(x => x.id), [old.id]);
  assert.deepEqual(output.items[0].acquisition_window, capture.window);
  assert.match(output.items[0].summary_zh, /销售增长 5%/);
});

const source = evidence => ({ ...sample('date', Date.parse('2026-10-29T12:00:00Z')), title: 'Housing market update', description: evidence });
const writing = (it, text) => ({ items: [{ id: it.id, title_zh: '住宅市场更新', summary_zh: text, impact: 'neutral', evidence_quote: it.description }], executive_summary: { sentences: [{ text, item_ids: [it.id] }] } });

test('English abbreviated calendar months translate to Chinese date months', () => {
  const aliases = ['Jan.', 'Feb', 'Mar.', 'Apr', 'May', 'Jun.', 'Jul', 'Aug.', 'Sep', 'Sept.', 'Oct.', 'Nov.', 'Dec'];
  for (const alias of aliases) {
    const month = alias.startsWith('Sept') ? 9 : aliases.indexOf(alias) < 9 ? aliases.indexOf(alias) + 1 : aliases.indexOf(alias);
    for (const date of [`${alias} 24, 2026`, `24 ${alias} 2026`, `${alias} 2026`]) {
      const it = source(`The housing update for ${date} reports inventory rose 8.0%, with continued constraints on affordability.`);
      assert.equal(validateWriting(writing(it, `2026 年 ${month} 月住宅在售库存增长 8.0%。`), [it]).items.length, 1, date);
    }
  }
});

test('translated calendar months do not license unrelated numeric claims', () => {
  const it = source('The Oct. 24, 2026 housing update reports inventory rose 8.0%, with affordability remaining constrained.');
  assert.throws(() => validateWriting(writing(it, '10 月在售库存增长 10%。'), [it]), /number absent.*10/);
  assert.throws(() => validateWriting(writing(it, '11 月在售库存增长 8.0%。'), [it]), /number absent.*11/);
  const modal = source('Housing sales may weaken as affordability remains constrained and inventory rises across the country.');
  assert.throws(() => validateWriting(writing(modal, '5 月住宅销售可能转弱。'), [modal]), /number absent.*5/);
  const september = source('PCE Inflation Accelerated in September. The PCE Price Index increased 3.6% in September from a year ago.');
  assert.equal(validateWriting(writing(september, '9 月 PCE 价格指数同比上涨 3.6%。'), [september]).items.length, 1);
  assert.throws(() => validateWriting(writing(september, '9 月 PCE 价格指数同比上涨 9%。'), [september]), /number absent.*9/);
  for (const evidence of ['March Capital acquired residential properties across several national markets.', 'The acquisition of May Capital includes residential properties across several national markets.']) {
    const company = source(evidence), month = evidence.includes('March') ? 3 : 5;
    assert.throws(() => validateWriting(writing(company, `${month} 月，公司收购住宅资产。`), [company]), /number absent/);
  }
});

test('a translated month does not interfere with a grounded negative percentage', () => {
  const it = source('Housing sales changed -5% in May, while affordability remained a constraint.');
  assert.equal(validateWriting(writing(it, '5 月，住宅销售下降 5%。'), [it]).items.length, 1);
  assert.throws(() => validateWriting(writing(it, '5 月，住宅销售增长 5%。'), [it]), /number absent/);
});

test('explicit scheduled-event and commit-on month phrases permit only calendar translations', () => {
  for (const evidence of [
    'A December increase remains on the table as economic data continue to be evaluated.',
    'The analyst declined to commit on December until seeing more economic data.',
    'The December meeting will review housing demand and the outlook for inflation.'
  ]) {
    const it = source(evidence);
    assert.equal(validateWriting(writing(it, '12 月利率前景仍待观察。'), [it]).items.length, 1);
    assert.throws(() => validateWriting(writing(it, '12 月，住宅销售增长 12%。'), [it]), /number absent.*12/);
    assert.throws(() => validateWriting(writing(it, '住宅研究覆盖 12 个月。'), [it]), /number absent.*12/);
  }
});

test('new month contexts do not authorize company names or references to people', () => {
  for (const [month, evidence] of [
    [4, 'April leads the housing research team at a regional investment company.'],
    [6, 'The board commented on June after the interview with the research team.'],
    [6, 'The committee will commit on June Capital after completing diligence.'],
    [12, 'The acquisition of December Capital includes several residential assets.'],
    [12, 'A December Capital transaction expanded the residential portfolio.']
  ]) assert.throws(() => validateWriting(writing(source(evidence), `${month} 月住宅投资出现变化。`), [source(evidence)]), /number absent/);
});

test('annual reporting keeps its original period wording without licensing a literal twelve', () => {
  const it = source('The annual housing report for September 2026 covers permitting in the year-ending September.');
  assert.throws(() => validateWriting(writing(it, '截至 9 月的 12 个月住宅许可量受到关注。'), [it]), /number absent.*12/);
  assert.equal(validateWriting(writing(it, '截至 9 月的一年期住宅许可量受到关注。'), [it]).items.length, 1);
});

test('writer still rejects a calculated difference absent from source evidence', () => {
  const it = source('As of October 29, 2026 the 30-year mortgage rate averaged 7.24%, down from 7.32% last week.');
  assert.throws(() => validateWriting(writing(it, '10 月 29 日，30 年期按揭利率下降 8 个基点至 7.24%。'), [it]), /number absent.*8/);
  assert.equal(validateWriting(writing(it, '10 月 29 日，30 年期按揭利率从 7.32% 降至 7.24%。'), [it]).items.length, 1);
});
