import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest } from '../lib/issue-contract.mjs';
import { buildWeeklyHealth, formatWeeklyHealth, parseWeeklyHealthArgs, readActionLog } from '../weekly-health.mjs';

const host = 'https://news.example.com';
const now = Date.parse('2026-12-07T00:00:00+08:00');
const tmp = fileURLToPath(new URL('../../.tmp', import.meta.url));
const time = (date, hour) => Date.parse(`${date}T${hour}:00:00+08:00`);

async function fixtureRoot(t) {
  await fs.mkdir(tmp, { recursive: true });
  const root = await fs.mkdtemp(path.join(tmp, 'weekly-health-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function write(root, filename, value) {
  const file = path.join(root, filename);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
}

function ticker(kind, date, generated, more = {}) {
  return { kind, date: kind === 'daily' ? date : undefined,
    period_start: kind === 'weekly' ? date : undefined, period_label: kind === 'monthly' ? date : undefined,
    generated_at: generated, edition: { revision: 1 }, items: [], ...more };
}

function makeReceipt(issue, checked_at) {
  const { kind } = issue;
  const period = issue.date ?? issue.period_start ?? issue.period_label;
  const directory = kind === 'daily' ? '/data' : `/data/${kind}`;
  return { ok: true, host, identity: { kind, period_key: period, revision: issue.edition.revision },
    payload_sha256: digest(issue), checked_at, files: [`${directory}/${period}.json`, `${directory}/latest.json`,
      `${directory}/dates.json`, ...(kind === 'daily' ? ['/'] : [])].map(route => ({ route, ok: true })) };
}

function actionLog(receipt, go = true) {
  const line = (step, value) => `build\t${step}\t2026-11-30T22:41:43.000Z ${value}`;
  return [line('Calendar and complete-issue guard', JSON.stringify({ kind: 'daily', go, timezone: 'Asia/Shanghai' })),
    ...(receipt ? JSON.stringify(receipt, null, 2).split('\n').map(value => line('Publish candidate and verify production', value)) : [])].join('\n');
}

test('uses the prior complete Beijing week and includes only due weekly and monthly editions', async t => {
  const root = await fixtureRoot(t);
  const report = await buildWeeklyHealth({ root, now, host });
  assert.equal(report.from, '2026-11-30');
  assert.equal(report.to, '2026-12-06');
  assert.equal(report.counts.expected, 7);
  assert.equal(report.counts.local_missing, 7);
  assert.equal(report.counts.unconfirmed, 7);
  assert.equal(report.counts.missing_archive, 0);
  assert.equal(report.actions, null);
  const weekly = report.issues.find(issue => issue.kind === 'weekly');
  assert.equal(weekly.period, '2026-11-23');
  assert.equal(weekly.deadline, time('2026-11-30', '15'));
  const monthly = report.issues.find(issue => issue.kind === 'monthly');
  assert.equal(monthly.period, '2026-11');
  assert.equal(monthly.deadline, time('2026-12-01', '16'));
  assert.match(formatWeeklyHealth(report), /线上未确认 7 期/);
  for (const value of ['2026-02-30', 'invalid', '2026-12-1']) {
    assert.throws(() => parseWeeklyHealthArgs(['--week', value]), /YYYY-MM-DD/);
  }
});

test('uses exact verification receipts and separates online absence, late generation and successful skipped runs', async t => {
  const root = await fixtureRoot(t);
  const first = ticker('daily', '2026-11-30', time('2026-11-30', '06'), {
    items: [{ id: 'article', late_discovery: true, source_name: 'Production Source' }]
  });
  const late = ticker('daily', '2026-12-01', time('2026-12-01', '12'));
  const absent = ticker('daily', '2026-12-02', time('2026-12-02', '06'));
  const archived = ticker('daily', '2026-12-03', time('2026-12-03', '06'));
  const archiveOnly = ticker('daily', '2026-12-04', time('2026-12-04', '06'));
  await write(root, 'data/2026-11-30.json', { ...first, items: [{ id: 'article', late_discovery: true, source_name: 'Local Source' }] });
  await write(root, 'data/2026-12-02.json', absent);
  await write(root, 'state/delivery-receipts/daily-2026-11-30-r1.json', makeReceipt(first, time('2026-11-30', '07')));
  // A same-revision receipt with a different digest must not prove this issue's delivery.
  await write(root, 'state/delivery-receipts/daily-2026-12-04-r1.json', makeReceipt({ ...archiveOnly, items: [{ id: 'wrong' }] }, time('2026-12-04', '07')));
  const responses = new Map([
    ['/data/dates.json', ['2026-11-30', '2026-12-01', '2026-12-03']],
    ['/data/2026-11-30.json', first], ['/data/2026-12-01.json', late],
    ['/data/2026-12-03.json', archived], ['/data/2026-12-04.json', archiveOnly]
  ]);
  const fakeRun = (id, date, conclusion) => ({ databaseId: id, attempt: 1, status: 'completed', conclusion,
    createdAt: `${date}T00:00:00Z`, startedAt: `${date}T00:00:00Z`, updatedAt: `${date}T00:20:00Z` });
  const archivedReceipt = makeReceipt(archived, time('2026-12-03', '08'));
  const gh = async args => {
    if (args[1] === 'list') return JSON.stringify(args.includes('daily.yml') ? [fakeRun(1, '2026-12-01', 'success'), fakeRun(2, '2026-12-03', 'success'), fakeRun(3, '2026-12-02', 'failure')] : []);
    if (args[2] === '1') return actionLog(null, false);
    if (args[2] === '2') return actionLog(archivedReceipt);
    throw new Error('Log absent');
  };
  const calls = new Map();
  const fetchImpl = async url => {
    const route = new URL(url).pathname;
    const attempt = (calls.get(route) ?? 0) + 1;
    calls.set(route, attempt);
    if (route === '/data/2026-12-04.json' && attempt === 1) return new Response(null, { status: 503 });
    const response = responses.get(route);
    return response ? Response.json(response) : new Response(null, { status: 404 });
  };
  const report = await buildWeeklyHealth({ root, now, week: '2026-12-04', online: true, gh, host, fetchImpl });
  const pick = date => report.issues.find(row => row.kind === 'daily' && row.period === date);
  assert.equal(pick('2026-11-30').delivery, 'on_time_verified');
  assert.equal(pick('2026-11-30').verified_via, 'local_receipt');
  assert.equal(pick('2026-12-01').delivery, 'late_verified');
  assert.equal(pick('2026-12-01').generated_at, time('2026-12-01', '12'));
  assert.equal(pick('2026-12-02').delivery, 'missing_archive');
  assert.equal(pick('2026-12-02').local_archive, 'found');
  assert.equal(pick('2026-12-03').verified_via, 'actions_receipt');
  assert.equal(pick('2026-12-03').online_verified_at, archivedReceipt.checked_at);
  assert.equal(pick('2026-12-04').production_archive, 'archive_only');
  assert.equal(pick('2026-12-04').delivery, 'unconfirmed');
  assert.equal(calls.get('/data/2026-12-04.json'), 2);
  assert.equal(calls.get('/data/2026-12-02.json'), 1);
  assert.equal(report.counts.on_time_verified, 2);
  assert.equal(report.actions.daily.failed, 1);
  assert.equal(report.actions.daily.skipped_generation_observed, 1);
  assert.equal(report.actions.daily.logged, 2);
  assert.deepEqual(report.late_discovery.warnings, [{
    date: '2026-11-30', count: 1, total: 1, ratio: 1, sources: [{ name: 'Production Source', count: 1 }], diagnostics_from: 'production_archive'
  }]);
  assert.deepEqual(readActionLog(actionLog(archivedReceipt)), { skipped: false, receipt: archivedReceipt, identity: null, model: [] });
  const unlabeled = actionLog(archivedReceipt, false).replaceAll(/Calendar and complete-issue guard|Publish candidate and verify production/g, 'UNKNOWN STEP');
  assert.deepEqual(readActionLog(unlabeled), { skipped: true, receipt: archivedReceipt, identity: null, model: [] });
  assert.deepEqual(readActionLog('successful run with no verification'), { skipped: null, receipt: null, identity: null, model: [] });
});

test('aggregates partial hard data, model usage, source streaks, lead rate fallback and revisions', async t => {
  const root = await fixtureRoot(t);
  const makeSources = () => [{ id: 'source-one', name: 'Source One', required: true, status: 'error', error: 'HTTP 403' }];
  const baseMetrics = {
    sections: [{ id: 'national', label: '全国住宅市场', quota: 1 }],
    _diagnostics: { source_health: makeSources(), review: { status: 'pass', fallback_reason: 'legacy fallback' },
      rate_fallback_audit: { admitted: [{ id: 'rate', origin: 'archive' }] },
      llm: [{ route: 'primary', failed: true, error: 'timeout' }, { route: 'backup', usage: { prompt_tokens: 10, completion_tokens: 5 } },
        { route: 'primary', cache_hit: true, usage: { total_tokens: 999 } }] }
  };
  await write(root, 'data/2026-11-30.json', ticker('daily', '2026-11-30', time('2026-11-30', '06'), {
    ...baseMetrics, items: [{ id: 'rate', source_name: 'PMMS', section: 'national' }], hard_data: [{ actual: '0' }],
    data_pending: [{ actual: null }], data_quality: { status: 'partial', errors: 2 }
  }));
  await write(root, 'data/2026-12-01.json', ticker('daily', '2026-12-01', time('2026-12-01', '06'), baseMetrics));
  await write(root, 'data/2026-12-03.json', ticker('daily', '2026-12-03', time('2026-12-03', '06'), { ...baseMetrics, hard_data: [] }));
  await write(root, 'data/weekly/2026-11-23.json', ticker('weekly', '2026-11-23', time('2026-12-01', '10'), {
    edition: { revision: 2 }, recovered_from_revision: 1,
    _diagnostics: { review: { status: 'skipped' }, coverage_gaps: [{ lower: 200, upper: 300 }] }
  }));
  const report = await buildWeeklyHealth({ root, now, host });
  assert.equal(report.review.fallback, 3);
  assert.equal(report.review.skipped, 1);
  assert.equal(report.rate_fallback_issues, 1);
  assert.equal(report.model.primary.calls, 3);
  assert.equal(report.model.primary.cache_hits, 3);
  assert.equal(report.model.primary.failure_types.timeout, 3);
  assert.equal(report.model.primary.usage_unknown, 3);
  assert.equal(report.model.backup.total_tokens, 45);
  assert.equal(report.sources[0].streak, 2);
  assert.equal(report.sources[0].codes.http_403, 3);
  assert.equal(report.sections[0].empty_issues, 2);
  assert.equal(report.market.not_integrated, 1);
  assert.equal(report.market.missing_fields, 1);
  assert.equal(report.market.partial, 1);
  assert.equal(report.market.pending, 1);
  assert.equal(report.market.source_errors, 2);
  const weekly = report.issues.find(row => row.kind === 'weekly');
  assert.equal(weekly.metrics.revision, 2);
  assert.equal(weekly.metrics.snapshot_gaps.length, 1);
  assert.match(formatWeeklyHealth(report), /修订 2，快照缺口 1 段/);
});

test('joins failed-run, prior-revision and published request evidence without leaking log text or double-counting', async t => {
  const root = await fixtureRoot(t);
  const ids = [1, 2, 3, 4, 5].map(n => `12345678-1234-4234-8234-00000000000${n}`);
  const request = (request_id, started_at, row) => ({ request_id, started_at, ...row });
  const shared = request(ids[0], '2026-11-30T00:00:00Z', { route: 'primary', usage: { total_tokens: 120 } });
  const old = request(ids[1], '2026-11-30T00:02:00Z', { route: 'backup', usage: { input_tokens: 15, output_tokens: 5 } });
  const failure = request(ids[2], '2026-12-02T00:01:00Z', { route: 'primary', failed: true, result_kind: 'transport', error: 'timeout API_TOKEN=secret-provider-information', endpoint: 'secret endpoint', usage: null });
  const priorWeek = request(ids[3], '2026-11-29T14:59:00Z', { route: 'primary', usage: { total_tokens: 999 } });
  const later = request(ids[4], '2026-12-02T00:20:00Z', { route: 'backup', usage: { total_tokens: 30 } });
  const issue = (date, requests, revision = 1) => ticker('daily', date, time(date, '06'), { edition: { revision }, _diagnostics: { llm: requests } });
  await write(root, 'data/2026-11-30.json', issue('2026-11-30', [shared, old, priorWeek]));
  await write(root, 'data/2026-12-01.json', issue('2026-12-01', [shared]));
  const output = (step, value) => `build\t${step}\t2026-12-02T00:20:00.000Z ${value}`;
  const identity = JSON.stringify({ checkpointed: true, identity: { kind: 'daily', period_key: '2026-12-02' } }, null, 2)
    .split('\n').map(line => output('Prepare candidates', line));
  const logLine = row => output('UNKNOWN STEP', `LLM ${JSON.stringify({ event: 'request_finished', ...row })}`);
  const runs = [
    { databaseId: 11, date: '2026-11-30', conclusion: 'success' },
    { databaseId: 12, date: '2026-12-02', conclusion: 'failure' },
    { databaseId: 13, date: '2026-12-03', conclusion: 'failure' }
  ].map(({ databaseId, date, conclusion }) => ({ databaseId, conclusion, status: 'completed', attempt: 1,
    createdAt: `${date}T00:00:00Z`, startedAt: `${date}T00:00:00Z`, updatedAt: `${date}T00:40:00Z` }));
  const gh = async args => {
    if (args[1] === 'list') return JSON.stringify(args.includes('daily.yml') ? runs : []);
    if (args[2] === '11') return logLine({ ...shared, usage: null });
    if (args[2] === '12') return [...identity, logLine(failure), logLine(failure), logLine(later), logLine(priorWeek),
      logLine({ ...later, request_id: 'fake API secret' }), output('UNKNOWN STEP', `LLM ${JSON.stringify({ ...later, event: 'request_started' })}`)].join('\n');
    throw new Error('logs expired');
  };
  const fetchImpl = async url => {
    const route = new URL(url).pathname;
    if (route === '/data/2026-11-30.json') return Response.json(issue('2026-11-30', [shared], 2));
    if (route === '/data/dates.json') return Response.json(['2026-11-30']);
    return new Response(null, { status: 404 });
  };
  const report = await buildWeeklyHealth({ root, now, host, online: true, fetchImpl, gh });
  assert.equal(report.model.primary.calls, 2);
  assert.equal(report.model.primary.total_tokens, 120);
  assert.equal(report.model.primary.usage_unknown, 1);
  assert.equal(report.model.primary.failure_types.timeout, 1);
  assert.equal(report.model.backup.calls, 2);
  assert.equal(report.model.backup.total_tokens, 50);
  assert.equal(report.model_coverage.logs, 'partial');
  assert.equal(report.model_coverage.supported_by_archives, 2);
  assert.equal(report.model_coverage.supported_by_actions, 3);
  assert.equal(report.model_coverage.deduplicated_across_sources, 1);
  assert.equal(report.model_coverage.issues['daily/2026-12-02'], 2);
  assert.equal(report.model_coverage.issues['daily/2026-11-30'], 2);
  assert.equal(report.model_coverage.billing, 'unavailable');
  assert.doesNotMatch(JSON.stringify(report), /secret|12345678-1234/);
  assert.doesNotMatch(JSON.stringify(readActionLog(logLine(failure))), /secret|endpoint|API_TOKEN/);
  assert.match(formatWeeklyHealth(report), /日志部分可读.*费用无法核算/);
});

test('reports daily late-discovery shares and peak sources independently of archived rate fallback', async t => {
  const root = await fixtureRoot(t);
  const writeDaily = (date, items, extra = {}) => write(root, `data/${date}.json`,
    ticker('daily', date, time(date, '06'), { editorial_schema: 2, items, ...extra }));
  await writeDaily('2026-11-30', [
    { id: 'old-rate', late_discovery: true, source_name: 'PMMS', rate_fallback_origin: 'archive' },
    { id: 'research-1', late_discovery: true, source_name: 'Source A' },
    { id: 'research-2', late_discovery: true, source_name: 'Source A' },
    { id: 'article', source_name: 'Source B' }
  ], { _diagnostics: { rate_fallback_audit: { admitted: [{ id: 'old-rate', origin: 'archive' }] } } });
  await writeDaily('2026-12-01', [
    { id: 'audit-rate', late_discovery: true, source_name: 'PMMS' },
    { id: 'research-3', late_discovery: true, source_name: 'Source B' }
  ], { _diagnostics: { rate_fallback_audit: { admitted: [
    { id: 'audit-rate', origin: 'archive' }, { id: 'research-3', origin: 'normalized' }
  ] } } });
  await writeDaily('2026-12-02', [{ id: 'regular-article' }]);
  await writeDaily('2026-12-03', [{ id: 'legacy-article' }], { editorial_schema: undefined });
  const report = await buildWeeklyHealth({ root, now, host });
  assert.deepEqual(report.late_discovery.daily.map(({ count, total }) => [count, total]), [[2, 4], [1, 2], [0, 1], [null, 1], [null, null]]);
  assert.deepEqual(report.late_discovery.peak, { date: '2026-11-30', count: 2, total: 4, sources: [{ name: 'Source A', count: 2 }] });
  assert.deepEqual(report.late_discovery.warnings, [
    { date: '2026-11-30', count: 2, total: 4, ratio: 0.5, sources: [{ name: 'Source A', count: 2 }], diagnostics_from: 'local_archive' },
    { date: '2026-12-01', count: 1, total: 2, ratio: 0.5, sources: [{ name: 'Source B', count: 1 }], diagnostics_from: 'local_archive' }
  ]);
  assert.equal(report.rate_fallback_issues, 2);
  assert.match(formatWeeklyHealth(report), /11-30 2\/4.*12-01 1\/2.*补采最多 2026-11-30（2\/4），主要来自 Source A 2 条/);
});

test('warns on every daily issue at or above 15 percent of published cards', async t => {
  const root = await fixtureRoot(t);
  const editions = [
    ['2026-11-30', 20, 2], ['2026-12-01', 20, 3], ['2026-12-02', 20, 4],
    ['2026-12-03', 6, 1], ['2026-12-04', 7, 1]
  ];
  for (const [date, total, backfill] of editions) {
    const items = Array.from({ length: total }, (_, i) => ({
      id: `article-${i}`, late_discovery: i < backfill,
      ...(i < 2 ? { source_name: 'Source A' } : { source_id: 'source-b' })
    }));
    await write(root, `data/${date}.json`, ticker('daily', date, time(date, '06'), { items }));
  }
  await write(root, 'data/weekly/2026-11-23.json', ticker('weekly', '2026-11-23', time('2026-11-30', '06'), {
    items: [{ id: 'article', late_discovery: true }]
  }));
  const report = await buildWeeklyHealth({ root, now, host });
  assert.equal(report.late_discovery.warning_threshold, 0.15);
  assert.deepEqual(report.late_discovery.warnings, [
    { date: '2026-12-01', count: 3, total: 20, ratio: 0.15, diagnostics_from: 'local_archive',
      sources: [{ name: 'Source A', count: 2 }, { name: 'source-b', count: 1 }] },
    { date: '2026-12-02', count: 4, total: 20, ratio: 0.2, diagnostics_from: 'local_archive',
      sources: [{ name: 'Source A', count: 2 }, { name: 'source-b', count: 2 }] },
    { date: '2026-12-03', count: 1, total: 6, ratio: 1 / 6, diagnostics_from: 'local_archive',
      sources: [{ name: 'Source A', count: 1 }] }
  ]);
  const warning = formatWeeklyHealth(report).split('\n\n').find(paragraph => paragraph.startsWith('日报补采占比预警'));
  assert.equal(warning, [
    '日报补采占比预警（阈值 15%）',
    '2026-12-01 3/20（15%），主要来自 Source A 2 条、source-b 1 条，依据本地归档，线上刊出未确认。',
    '2026-12-02 4/20（20%），主要来自 Source A 2 条、source-b 2 条，依据本地归档，线上刊出未确认。',
    '2026-12-03 1/6（16.67%），主要来自 Source A 1 条，依据本地归档，线上刊出未确认。'
  ].join('\n'));
});

test('avoids warnings for empty, unmarked or malformed archives', async t => {
  const root = await fixtureRoot(t);
  const writeDaily = (date, items, editorial_schema) => write(root, `data/${date}.json`,
    ticker('daily', date, time(date, '06'), { editorial_schema, items }));
  await writeDaily('2026-11-30', [], 2);
  await writeDaily('2026-12-01', undefined, 2);
  await writeDaily('2026-12-02', [{ id: 'legacy', late_discovery: 'true' }]);
  await writeDaily('2026-12-03', [
    { id: 'duplicated', late_discovery: true }, { id: 'duplicated', late_discovery: true }
  ], 2);
  await writeDaily('2026-12-04', [{ id: 'old-rate', late_discovery: true, rate_fallback_origin: 'archive' }], 2);
  const report = await buildWeeklyHealth({ root, now, host });
  assert.deepEqual(report.late_discovery.daily.map(({ count, total }) => [count, total]), [[0, 0], [null, null], [null, 1], [null, 2], [0, 1]]);
  assert.deepEqual(report.late_discovery.warnings, []);
  assert.doesNotMatch(formatWeeklyHealth(report), /日报补采占比预警|NaN/);
});

test('omits confirmed missing editions and attributes unconfirmed warnings to local archives', async t => {
  const root = await fixtureRoot(t);
  const items = [{ id: 'article', late_discovery: true, source_id: 'archived-source' }];
  for (const date of ['2026-11-30', '2026-12-01']) {
    await write(root, `data/${date}.json`, ticker('daily', date, time(date, '06'), { items }));
  }
  const fetchImpl = async url => {
    const route = new URL(url).pathname;
    if (route === '/data/dates.json') return Response.json([]);
    return new Response(null, { status: route === '/data/2026-12-01.json' ? 503 : 404 });
  };
  const report = await buildWeeklyHealth({ root, now, host, online: true, fetchImpl, gh: async () => '[]' });
  assert.equal(report.issues.find(issue => issue.period === '2026-11-30').production_archive, 'missing');
  assert.deepEqual(report.late_discovery.warnings, [{
    date: '2026-12-01', count: 1, total: 1, ratio: 1, sources: [{ name: 'archived-source', count: 1 }], diagnostics_from: 'local_archive'
  }]);
  const formatted = formatWeeklyHealth(report);
  const warning = formatted.split('\n\n').find(paragraph => paragraph.startsWith('日报补采占比预警'));
  assert.match(formatted, /11-30 1\/1（本地归档，线上缺期）、12-01 1\/1（本地归档）/);
  assert.match(warning, /2026-12-01 1\/1（100%），主要来自 archived-source 1 条，依据本地归档，线上刊出未确认/);
  assert.doesNotMatch(warning, /2026-11-30/);
});
